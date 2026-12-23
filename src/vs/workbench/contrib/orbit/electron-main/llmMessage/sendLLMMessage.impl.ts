/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// disable foreign import complaints
/* eslint-disable */
import Anthropic from '@anthropic-ai/sdk';
import OpenAI, { ClientOptions } from 'openai';
/* eslint-enable */

import { AnthropicLLMChatMessage, FetchProviderModelsMainParams, FetchProviderModelsResultPayload, LLMUsage, RawToolParamsObj, LLMChatMessage, LLMFIMMessage, OnError, OnFinalMessage, OnText, OpenAILLMChatMessage, RawToolCallObj, ToolPolicy } from '../../common/sendLLMMessageTypes.js';
import { ChatMode, displayInfoOfProviderName, ModelSelectionOptions, OverridesOfModel, ProviderName, SettingsOfProvider } from '../../common/orbitSettingsTypes.js';
import { getSendableReasoningInfo, getModelCapabilities, getProviderCapabilities, getReservedOutputTokenSpace } from '../../common/modelCapabilities.js';
import { extractReasoningWrapper, extractXMLToolsWrapper } from './extractGrammar.js';
import { normalizeToolParams, parsePartialToolParams } from './parsePartialToolParams.js';
import { availableTools, InternalToolInfo } from '../../common/prompt/prompts.js';
import { schemaOfToolInfo } from './toolSchema.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { fetchWithEndpointPolicy, remoteHttpEndpointPolicyError } from '../../common/networkSecurity.js';
import { applyOpenAICompatibleChatChunk, createOpenAICompatibleChatStreamState, OpenAICompatibleChatChunk } from '../../common/openAICompatibleStream.js';
import { applyOpenAIResponsesEvent, createOpenAIResponsesStreamState } from '../../common/openAIResponsesStream.js';
import { openAIResponsesCacheComparisonPayload, openAIResponsesToolPayloadOf, routeOpenAIResponsesSystemPrompts, shouldPutOpenAIResponsesInstructionsInInput } from '../../common/openAIResponsesRequest.js';
import { anthropicBaseUrl, applySub2ApiModelMetadata, fetchModelListPayload, fixedBaseUrlOfProvider, fixedModelListUrlOfProvider, parseModelListPayload } from '../../common/modelDiscovery.js';


// --- streaming safety helpers ---

// If a stream stalls (connection dropped, provider hang) with no data for this long,
// abort it and surface a clear error instead of leaving the UI spinning forever. Models
// doing extended internal reasoning can legitimately emit no stream chunk for well over
// 90s, so callers with reasoning enabled should pass the longer REASONING variant instead.
const STREAM_IDLE_TIMEOUT_MS = 90_000
const STREAM_IDLE_TIMEOUT_MS_REASONING = 300_000
const STREAM_IDLE_TIMEOUT_MESSAGE = 'Stream timed out — no data received for 90s'
const STREAM_IDLE_TIMEOUT_MESSAGE_REASONING = 'Stream timed out — no data received for 300s'

/**
 * Guards the two terminal callbacks so that at most one of onFinalMessage/onError
 * ever fires. Fixes two spurious-event races:
 *   (a) a throw inside the onFinalMessage wrapper landing in a `.catch(onError)` and
 *       firing an error AFTER the final message was already delivered, and
 *   (b) an idle-timeout abort firing onError and then the aborted stream's own reject
 *       firing a second onError.
 */
const makeTerminalGuards = (onFinalMessage: OnFinalMessage, onError: OnError) => {
	let settled = false
	const guardedOnFinalMessage: OnFinalMessage = (p) => { if (settled) return; settled = true; onFinalMessage(p) }
	const guardedOnError: OnError = (p) => { if (settled) return; settled = true; onError(p) }
	return { onFinalMessage: guardedOnFinalMessage, onError: guardedOnError, isSettled: () => settled }
}

/**
 * Idle-timeout watchdog for a streaming loop. Call reset() when the stream starts and
 * on every chunk received; call stop() once the stream completes or errors. If no
 * chunk arrives within `timeoutMs` (default STREAM_IDLE_TIMEOUT_MS), onIdle() fires
 * exactly once. Pass STREAM_IDLE_TIMEOUT_MS_REASONING when the request has reasoning
 * enabled, since those models can go quiet between chunks far longer than 90s.
 */
const createStreamIdleTimeout = (onIdle: () => void, timeoutMs: number = STREAM_IDLE_TIMEOUT_MS) => {
	let timer: ReturnType<typeof setTimeout> | undefined
	let stopped = false
	const stop = () => { stopped = true; if (timer) { clearTimeout(timer); timer = undefined } }
	const reset = () => {
		if (stopped) return
		if (timer) clearTimeout(timer)
		timer = setTimeout(() => { if (!stopped) { stopped = true; onIdle() } }, timeoutMs)
	}
	return { reset, stop }
}




type InternalCommonMessageParams = {
	onText: OnText;
	onFinalMessage: OnFinalMessage;
	onError: OnError;
	providerName: ProviderName;
	settingsOfProvider: SettingsOfProvider;
	modelSelectionOptions: ModelSelectionOptions | undefined;
	overridesOfModel: OverridesOfModel | undefined;
	modelName: string;
	_setAborter: (aborter: () => void) => void;
}

type SendChatParams_Internal = InternalCommonMessageParams & {
	messages: LLMChatMessage[];
	separateSystemMessage: string | undefined;
	chatMode: ChatMode | null;
	mcpTools: InternalToolInfo[] | undefined;
	toolPolicy?: ToolPolicy;
	responsesCacheComparisonId?: string;
}

export type { SendChatParams_Internal }
type SendFIMParams_Internal = InternalCommonMessageParams & { messages: LLMFIMMessage; separateSystemMessage: string | undefined; }


const invalidApiKeyMessage = (providerName: ProviderName) => `Invalid ${displayInfoOfProviderName(providerName).title} API key.`

const assertProviderEndpoint = (endpoint: string, providerName: ProviderName): string => {
	const policyError = remoteHttpEndpointPolicyError(endpoint, `${displayInfoOfProviderName(providerName).title} endpoint`)
	if (policyError) throw new Error(policyError)
	return endpoint
}

const guardedProviderFetch = (providerName: ProviderName): NonNullable<ClientOptions['fetch']> => ((input: any, init: any) => {
	const policyInput = typeof input === 'string' || input instanceof URL || input instanceof Request
		? input
		: typeof input?.url === 'string' ? input.url : String(input)
	return fetchWithEndpointPolicy(policyInput, init, `${displayInfoOfProviderName(providerName).title} endpoint`)
}) as unknown as NonNullable<ClientOptions['fetch']>

// ------------ OPENAI-COMPATIBLE (HELPERS) ------------



const parseHeadersJSON = (s: string | undefined): Record<string, string | null | undefined> | undefined => {
	if (!s) return undefined
	try {
		return JSON.parse(s)
	} catch (e) {
		throw new Error(`Error parsing OpenAI-Compatible headers: ${s} is not a valid JSON.`)
	}
}

const newOpenAICompatibleSDK = async ({ settingsOfProvider, providerName, includeInPayload }: { settingsOfProvider: SettingsOfProvider, providerName: ProviderName, includeInPayload?: { [s: string]: any } }) => {
	const commonPayloadOpts: ClientOptions = {
		dangerouslyAllowBrowser: true,
		...includeInPayload,
		fetch: guardedProviderFetch(providerName),
	}
	if (providerName === 'deepseek') {
		return new OpenAI({ baseURL: fixedBaseUrlOfProvider('deepseek'), apiKey: settingsOfProvider.deepseek.apiKey, ...commonPayloadOpts })
	}
	else if (providerName === 'openAICompatible') {
		const thisConfig = settingsOfProvider.openAICompatible
		const headers = parseHeadersJSON(thisConfig.headersJSON)
		return new OpenAI({ baseURL: assertProviderEndpoint(thisConfig.endpoint, providerName), apiKey: thisConfig.apiKey, defaultHeaders: headers, ...commonPayloadOpts })
	}
	else if (providerName === 'ccswitch') {
		return new OpenAI({ baseURL: fixedBaseUrlOfProvider('ccswitch'), apiKey: settingsOfProvider.ccswitch.apiKey, ...commonPayloadOpts })
	}

	throw new Error(`Aster providerName was invalid: ${providerName}.`)
}

/**
 * Base URL for providers that speak the Responses API (`POST {base}/responses`).
 * CCSwitch is pinned to its gateway; OpenAI-Compatible uses the user's baseURL.
 */
const responsesBaseUrlOfProvider = (providerName: ProviderName, settingsOfProvider: SettingsOfProvider): string | undefined => {
	const fixed = fixedBaseUrlOfProvider(providerName)
	if (fixed) return fixed
	if (providerName === 'openAICompatible') {
		const endpoint = settingsOfProvider.openAICompatible.endpoint
		return endpoint ? assertProviderEndpoint(endpoint, providerName) : undefined
	}
	return undefined
}

const _sendOpenAICompatibleFIM = async ({ messages: { prefix, suffix, stopTokens }, onFinalMessage, onError, settingsOfProvider, modelName: modelName_, _setAborter, providerName, overridesOfModel }: SendFIMParams_Internal) => {

	const {
		modelName,
		supportsFIM,
		additionalOpenAIPayload,
	} = getModelCapabilities(providerName, modelName_, overridesOfModel)

	if (!supportsFIM) {
		if (modelName === modelName_)
			onError({ message: `Model ${modelName} does not support FIM.`, fullError: null })
		else
			onError({ message: `Model ${modelName_} (${modelName}) does not support FIM.`, fullError: null })
		return
	}

	const openai = await newOpenAICompatibleSDK({ providerName, settingsOfProvider, includeInPayload: additionalOpenAIPayload })
	const controller = new AbortController()
	_setAborter(() => controller.abort())
	openai.completions
		.create({
			model: modelName,
			prompt: prefix,
			suffix: suffix,
			stop: stopTokens,
			max_tokens: 300,
		}, { signal: controller.signal })
		.then(async response => {
			const fullText = response.choices[0]?.text ?? ''
			onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null });
		})
		.catch(error => {
			if (error instanceof OpenAI.APIError && error.status === 401) { onError({ message: invalidApiKeyMessage(providerName), fullError: error }); }
			else { onError({ message: error + '', fullError: error }); }
		})
}


const toOpenAICompatibleTool = (toolInfo: InternalToolInfo) => {
	const { name, description } = toolInfo

	return {
		type: 'function',
		function: {
			name: name,
			// strict: true, // strict mode - https://platform.openai.com/docs/guides/function-calling?api-mode=chat
			description: description,
			parameters: schemaOfToolInfo(toolInfo),
		}
	} satisfies OpenAI.Chat.Completions.ChatCompletionTool
}

const openAITools = (chatMode: ChatMode | null, mcpTools: InternalToolInfo[] | undefined, toolPolicy?: ToolPolicy) => {
	const allowedTools = availableTools(chatMode, mcpTools, toolPolicy)
	if (!allowedTools || Object.keys(allowedTools).length === 0) return null

	const openAITools: OpenAI.Chat.Completions.ChatCompletionTool[] = []
	for (const t in allowedTools ?? {}) {
		openAITools.push(toOpenAICompatibleTool(allowedTools[t]))
	}
	return openAITools
}

type OpenAiCodexTool = {
	type: 'function';
	name: string;
	description?: string;
	parameters: Record<string, unknown>;
}

const openAiCodexTools = (chatMode: ChatMode | null, mcpTools: InternalToolInfo[] | undefined, toolPolicy?: ToolPolicy): OpenAiCodexTool[] | null => {
	const allowedTools = availableTools(chatMode, mcpTools, toolPolicy)
	if (!allowedTools || Object.keys(allowedTools).length === 0) return null

	const codexTools: OpenAiCodexTool[] = []
	for (const t in allowedTools ?? {}) {
		const tool = allowedTools[t]
		if (!tool?.name) continue
		codexTools.push({
			type: 'function',
			name: tool.name,
			description: tool.description,
			parameters: schemaOfToolInfo(tool),
		})
	}
	return codexTools
}


// convert LLM tool call to our tool format
// convert LLM tool call to our tool format
const rawToolCallObjOfParamsStr = (name: string, toolParamsStr: string, id: string, mcpToolNames?: Iterable<string>): RawToolCallObj | null => {
	if (!name) {
		return null;
	}
	const { rawParams, doneParams, isDone } = parsePartialToolParams(toolParamsStr, name, mcpToolNames);
	return { id, name, rawParams, doneParams, isDone };
}



// ------------ OPENAI-COMPATIBLE (RESPONSES API) ------------

/**
 * OpenAI-compatible providers via the Responses API (`POST {endpoint}/responses`).
 *
 * Same wire protocol the official OpenAI client and Codex use, so it reuses the
 * Codex input/tool builders and the idempotent `openAIResponsesStream` assembler.
 * Unlike the Codex path there is no OAuth: auth is the user's API key against the
 * endpoint they configured, and no Codex-private fields (`include`) are sent,
 * since generic gateways reject unknown parameters.
 */
const sendOpenAICompatibleResponses = async ({ messages, onText, onFinalMessage, onError, settingsOfProvider, modelSelectionOptions, responsesCacheComparisonId, modelName: modelName_, _setAborter, providerName, chatMode, separateSystemMessage, overridesOfModel, mcpTools, toolPolicy }: SendChatParams_Internal) => {
	const mcpToolNames = mcpTools?.map(t => t.name)
	const {
		modelName,
		specialToolFormat,
	} = getModelCapabilities(providerName, modelName_, overridesOfModel)

	const reasoningInfo = getSendableReasoningInfo('Chat', providerName, modelName_, modelSelectionOptions, overridesOfModel)
	const tools = openAiCodexTools(chatMode, mcpTools, toolPolicy)
	const toolPayload = openAIResponsesToolPayloadOf(tools, specialToolFormat === 'openai-style')
	const toolNameSet = new Set<string>(tools?.map(tool => tool.name) ?? [])
	const baseUrl = responsesBaseUrlOfProvider(providerName, settingsOfProvider)
	if (!baseUrl) {
		onError({ message: `${displayInfoOfProviderName(providerName).title}: set a base URL (e.g. https://your-gateway/v1) in Settings first.`, fullError: null })
		return
	}
	const endpoint = baseUrl.replace(/\/+$/, '')

	const { input, instructions } = buildOpenAiCodexInput(
		messages,
		separateSystemMessage,
		true,
		shouldPutOpenAIResponsesInstructionsInInput(endpoint, modelName_),
	)
	const customHeaders = providerName === 'openAICompatible'
		? parseHeadersJSON(settingsOfProvider.openAICompatible.headersJSON) ?? {}
		: {}
	const apiKey = providerName === 'openAICompatible'
		? settingsOfProvider.openAICompatible.apiKey
		: settingsOfProvider.ccswitch.apiKey

	const payload: Record<string, unknown> = {
		model: modelName,
		input,
		stream: true,
		...toolPayload,
		...openAIResponsesCacheComparisonPayload(responsesCacheComparisonId, !!responsesCacheComparisonId),
	}
	if (instructions) payload.instructions = instructions

	if (reasoningInfo?.isReasoningEnabled) {
		if (reasoningInfo.type === 'effort_slider_value') {
			payload.reasoning = { effort: reasoningInfo.reasoningEffort, summary: 'auto' }
		}
		if (reasoningInfo.type === 'budget_slider_value') {
			payload.reasoning = { max_tokens: reasoningInfo.reasoningBudget, summary: 'auto' }
		}
	}

	const controller = new AbortController()
	_setAborter(() => controller.abort())

	const providerTitle = displayInfoOfProviderName(providerName).title
	let response: Response
	try {
		response = await fetchWithEndpointPolicy(`${endpoint}/responses`, {
			method: 'POST',
			headers: {
				...Object.fromEntries(Object.entries(customHeaders).filter((e): e is [string, string] => typeof e[1] === 'string')),
				Authorization: `Bearer ${apiKey}`,
				'Content-Type': 'application/json',
				Accept: 'text/event-stream',
			},
			body: JSON.stringify(payload),
			signal: controller.signal,
		}, `${providerTitle} endpoint`)
	} catch (fetchError) {
		if (fetchError instanceof Error && fetchError.name === 'AbortError') return
		onError({ message: `Network error: unable to reach ${endpoint}. ${fetchError instanceof Error ? fetchError.message : String(fetchError)}`, fullError: fetchError instanceof Error ? fetchError : null })
		return
	}

	if (response.status === 401) {
		onError({ message: invalidApiKeyMessage(providerName), fullError: null })
		return
	}
	if (!response.ok) {
		const errorText = await response.text().catch(() => '')
		onError({ message: `${providerTitle} request failed (${response.status}). ${errorText}`.trim(), fullError: null })
		return
	}

	const reader = response.body?.getReader()
	if (!reader) {
		onError({ message: `${providerTitle} response stream unavailable.`, fullError: null })
		return
	}

	const decoder = new TextDecoder()
	let buffer = ''
	// Same idempotent assembler as the Codex path: per-item blocks, delta-only text,
	// done/completed backfill only for items that never streamed, terminal finish.
	const responsesState = createOpenAIResponsesStreamState()

	const normalizeToolName = (name?: string) => {
		if (!name) return undefined
		const trimmed = name.trim()
		if (!trimmed) return undefined
		if (toolNameSet.has(trimmed)) return trimmed
		const normalized = trimmed.replace(/\s+/g, '_').replace(/-+/g, '_')
		if (toolNameSet.has(normalized)) return normalized
		return trimmed
	}

	const toolCallsOfResponse = () => responsesState.toolCalls
		.map(tool => rawToolCallObjOfParamsStr(normalizeToolName(tool.name) ?? '', tool.args, tool.id, mcpToolNames))
		.filter((toolCall): toolCall is RawToolCallObj => toolCall !== null)

	const emitUpdate = () => {
		const toolCalls = toolCallsOfResponse()
		onText({
			fullText: responsesState.text,
			fullReasoning: responsesState.reasoning,
			toolCall: toolCalls[0],
			toolCalls: toolCalls.length ? toolCalls : undefined,
		})
	}

	const handleEvent = (event: any) => {
		const update = applyOpenAIResponsesEvent(responsesState, event)
		if (update.textChanged || update.reasoningChanged || update.toolCallsChanged) {
			emitUpdate()
		}
	}

	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			buffer += decoder.decode(value, { stream: true })
			const lines = buffer.split(/\r?\n/)
			buffer = lines.pop() ?? ''
			for (const line of lines) {
				const trimmed = line.trim()
				if (!trimmed.startsWith('data:')) continue
				const data = trimmed.slice(5).trim()
				if (!data || data === '[DONE]') continue
				let event: any
				try { event = JSON.parse(data) } catch { continue }
				handleEvent(event)
			}
		}
	} catch (error) {
		if (error instanceof Error && error.name === 'AbortError') return
		onError({ message: error instanceof Error ? error.message : String(error), fullError: error instanceof Error ? error : null })
		return
	}

	const toolCalls = toolCallsOfResponse()
	const streamError = responsesState.errorMessage
	const hasPartialResponse = !!responsesState.text || !!responsesState.reasoning || toolCalls.length > 0
	if (streamError && !hasPartialResponse) {
		onError({ message: streamError, fullError: null })
		return
	}
	if (!hasPartialResponse) {
		onError({ message: 'Aster: Response from model was empty.', fullError: null })
		return
	}

	// One final message per response; a truncated stream gets a notice appended to the
	// assembled text (never to the streamed frames).
	const finalText = streamError
		? `${responsesState.text}\n\n> **Partial response:** ${streamError}`
		: responsesState.text
	onFinalMessage({
		fullText: finalText,
		fullReasoning: responsesState.reasoning,
		anthropicReasoning: null,
		usage: responsesState.usage,
		toolCall: toolCalls[0],
		toolCalls: toolCalls.length ? toolCalls : undefined,
	})
}

// ------------ OPENAI-COMPATIBLE ------------


const _sendOpenAICompatibleChat = async ({ messages, onText, onFinalMessage, onError, settingsOfProvider, modelSelectionOptions, modelName: modelName_, _setAborter, providerName, chatMode, separateSystemMessage, overridesOfModel, mcpTools, toolPolicy }: SendChatParams_Internal) => {
	// So a real MCP tool named e.g. `read_file` isn't misrouted through builtin-Read param normalization.
	const mcpToolNames = mcpTools?.map(t => t.name)
	const {
		modelName,
		specialToolFormat,
		reasoningCapabilities,
		additionalOpenAIPayload,
		supportsImages,
	} = getModelCapabilities(providerName, modelName_, overridesOfModel)

	const { providerReasoningIOSettings } = getProviderCapabilities(providerName)

	// reasoning
	const { canIOReasoning, openSourceThinkTags } = reasoningCapabilities || {}
	const reasoningInfo = getSendableReasoningInfo('Chat', providerName, modelName_, modelSelectionOptions, overridesOfModel) // user's modelName_ here

	const includeInPayload = {
		...providerReasoningIOSettings?.input?.includeInPayload?.(reasoningInfo),
		...additionalOpenAIPayload
	}

	// tools
	const potentialTools = openAITools(chatMode, mcpTools, toolPolicy)
	const nativeToolsObj = potentialTools && specialToolFormat === 'openai-style' ?
		{ tools: potentialTools } as const
		: {}

	// instance
	const openai: OpenAI = await newOpenAICompatibleSDK({ providerName, settingsOfProvider, includeInPayload })
	// Strip image blocks only when the model is known not to accept images. Unknown
	// capability fails open: the gateway/model decides, and its error surfaces to the user.
	const cleanedMessages = supportsImages === false ? messages.map(msg => {
		if (msg.role !== 'user' || typeof (msg as any).content === 'string') return msg
		const content = (msg as any).content as Array<{ type: string }>
		const removedImageCount = content.filter((p: { type: string }) => p.type === 'image_url' || p.type === 'image').length
		const nonImageContent = content.filter((p: { type: string }) => p.type !== 'image_url' && p.type !== 'image')
		// Leave a breadcrumb instead of silently vanishing the image(s), so the model doesn't act on
		// a message whose visual content disappeared without explanation.
		if (removedImageCount > 0) {
			const note = `[${removedImageCount} image${removedImageCount === 1 ? '' : 's'} omitted: this model does not support image input]`
			nonImageContent.push({ type: 'text', text: note } as { type: string })
		}
		if (nonImageContent.length === 0) return { role: 'user', content: '' }
		if (nonImageContent.length === 1 && nonImageContent[0].type === 'text') {
			return { role: 'user', content: (nonImageContent[0] as { type: 'text'; text: string }).text }
		}
		return { role: 'user', content: nonImageContent }
	}) : messages

	// Ask for usage on the final stream chunk. Gated to providers known to accept the
	// option — arbitrary OpenAI-compatible gateways may reject unknown params.
	const providersSupportingUsageStream = new Set<ProviderName>(['deepseek'])
	const streamOptionsObj = providersSupportingUsageStream.has(providerName)
		? { stream_options: { include_usage: true } } as const
		: {}

	const options: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
		model: modelName,
		messages: cleanedMessages as any,
		stream: true,
		...streamOptionsObj,
		...nativeToolsObj,
		...additionalOpenAIPayload
		// max_completion_tokens: maxTokens,
	}

	// open source models - manually parse think tokens
	const { needsManualParse: needsManualReasoningParse, nameOfFieldInDelta: nameOfReasoningFieldInDelta } = providerReasoningIOSettings?.output ?? {}
	const manuallyParseReasoning = needsManualReasoningParse && canIOReasoning && openSourceThinkTags
	if (manuallyParseReasoning) {
		const { newOnText, newOnFinalMessage } = extractReasoningWrapper(onText, onFinalMessage, openSourceThinkTags)
		onText = newOnText
		onFinalMessage = newOnFinalMessage
	}

	// manually parse out tool results if XML
	if (!specialToolFormat) {
		const { newOnText, newOnFinalMessage } = extractXMLToolsWrapper(onText, onFinalMessage, chatMode, mcpTools, toolPolicy)
		onText = newOnText
		onFinalMessage = newOnFinalMessage
	}

	// ensure at most one terminal callback fires (no error after final message / after timeout)
	{
		const guards = makeTerminalGuards(onFinalMessage, onError)
		onFinalMessage = guards.onFinalMessage
		onError = guards.onError
	}

	// Standard OpenAI-compatible stream accumulator. Only `choices[0].delta` is
	// consumed: `delta.content` is the increment, `finish_reason` ends the
	// response, and a trailing full `choices[0].message.content` is never
	// appended (that double-counted the body for gateways that also emit a final
	// message frame). Cumulative-byte gateways are flattened inside the
	// accumulator instead of being "fixed" with post-hoc string trimming.
	const streamState = createOpenAICompatibleChatStreamState()
	const reasoningFieldNames = nameOfReasoningFieldInDelta ? [nameOfReasoningFieldInDelta] : []

	openai.chat.completions
		.create(options)
		.then(async response => {
			_setAborter(() => response.controller.abort())
			// abort a stalled stream instead of hanging forever — extended-thinking models can
			// legitimately go quiet between chunks far longer than the default idle window.
			const idle = createStreamIdleTimeout(() => {
				try { response.controller.abort() } catch { /* ignore */ }
				onError({ message: reasoningInfo?.isReasoningEnabled ? STREAM_IDLE_TIMEOUT_MESSAGE_REASONING : STREAM_IDLE_TIMEOUT_MESSAGE, fullError: null })
			}, reasoningInfo?.isReasoningEnabled ? STREAM_IDLE_TIMEOUT_MS_REASONING : STREAM_IDLE_TIMEOUT_MS)
			idle.reset()
			try {
			// when receive text
			for await (const chunk of response) {
				idle.reset()
				// One standard chunk: delta-only content, per-index tool_calls, a
				// separate reasoning channel, usage, and finish_reason.
				const update = applyOpenAICompatibleChatChunk(
					streamState,
					chunk as OpenAICompatibleChatChunk,
					{ reasoningFieldNames },
				)
				if (!update.textChanged && !update.reasoningChanged && !update.toolCallsChanged) {
					// usage-only / heartbeat / finish frame — nothing to render
					continue
				}

				// For streaming, show first tool (if any) for backward compatibility
				const firstTool = streamState.toolCalls[0]
				const streamingToolCall = firstTool && firstTool.name ?
					(rawToolCallObjOfParamsStr(firstTool.name, firstTool.arguments, firstTool.id, mcpToolNames) ?? { name: firstTool.name, rawParams: {}, isDone: false, doneParams: [], id: firstTool.id }) : undefined

				// Pass ALL streaming tools (preserving order and history)
				const streamingToolCalls = streamState.toolCalls
					.map(t => rawToolCallObjOfParamsStr(t.name, t.arguments, t.id, mcpToolNames) ?? { name: t.name, rawParams: {}, isDone: false, doneParams: [], id: t.id })

				// call onText
				onText({
					fullText: streamState.text,
					fullReasoning: streamState.reasoning,
					toolCall: streamingToolCall,
					toolCalls: streamingToolCalls.length > 0 ? streamingToolCalls : undefined,
				})

			}
			} finally {
				idle.stop()
			}
			// on final - extract ALL completed tools from the same accumulator
			const allToolCalls = streamState.toolCalls
				.map(toolData => rawToolCallObjOfParamsStr(toolData.name, toolData.arguments, toolData.id, mcpToolNames))
				.filter((tc): tc is RawToolCallObj => tc !== null)

			const toolCall = allToolCalls[0] // First tool for backward compatibility
			const toolCalls = allToolCalls.length > 0 ? allToolCalls : undefined

			const toolCallObj: { toolCall?: RawToolCallObj; toolCalls?: RawToolCallObj[] } = {}
			if (toolCall) toolCallObj.toolCall = toolCall
			if (toolCalls) toolCallObj.toolCalls = toolCalls

			if (!streamState.text && !streamState.reasoning && allToolCalls.length === 0) {
				onError({ message: 'Aster: Response from model was empty.', fullError: null })
			}
			else {
				onFinalMessage({ fullText: streamState.text, fullReasoning: streamState.reasoning, anthropicReasoning: null, usage: streamState.usage, ...toolCallObj });
			}
		})
		// when error/fail - this catches errors of both .create() and .then(for await)
		.catch(error => {
			if (error instanceof OpenAI.APIError && error.status === 401) { onError({ message: invalidApiKeyMessage(providerName), fullError: error }); }
			else {
				const errMsg = error?.message ?? ''
				if (typeof errMsg === 'string' && (
					errMsg.includes('does not support image') ||
					errMsg.includes('clipboard') ||
					(errMsg.includes('image') && errMsg.includes('support'))
				)) {
					onError({
						message: `This model (${modelName}) does not support image input. Please use a vision-capable model.`,
						fullError: error
					});
					return;
				}
				onError({ message: error + '', fullError: error });
			}
		})
}



type OpenAiCodexInputContent = {
	type: 'input_text' | 'output_text';
	text: string;
} | {
	type: 'input_image';
	image_url: { url: string };
}

type OpenAiCodexInputItem = {
	role: 'user' | 'assistant' | 'system' | 'developer';
	content: OpenAiCodexInputContent[];
} | {
	type: 'function_call';
	name: string;
	arguments: string;
	call_id: string;
} | {
	type: 'function_call_output';
	call_id: string;
	output: string;
}

const toOpenAiCodexInputContent = (role: LLMChatMessage['role'], content: OpenAILLMChatMessage['content']): OpenAiCodexInputContent[] => {
	if (typeof content === 'string') {
		const type = role === 'assistant' ? 'output_text' : 'input_text'
		return content ? [{ type, text: content }] : []
	}
	if (!Array.isArray(content)) return []

	const items: OpenAiCodexInputContent[] = []
	for (const part of content) {
		if (typeof part === 'object' && part && 'text' in part && typeof part.text === 'string') {
			if (part.text) {
				const type = role === 'assistant' ? 'output_text' : 'input_text'
				items.push({ type, text: part.text })
			}
			continue
		}
		if (typeof part === 'object' && part && part.type === 'image_url' && part.image_url?.url) {
			items.push({ type: 'input_image', image_url: { url: part.image_url.url } })
		}
	}
	return items
}

const buildOpenAiCodexInput = (
	messages: LLMChatMessage[],
	separateSystemMessage: string | undefined,
	includeToolCalls: boolean,
	systemPromptInInput = false,
) => {
	const instructions: string[] = []
	const input: OpenAiCodexInputItem[] = []
	const developerInputPrompts: string[] = []
	const addSystemPrompt = (text: string) => {
		if (!text.trim()) return
		if (systemPromptInInput) developerInputPrompts.push(text)
		else instructions.push(text)
	}
	addSystemPrompt(separateSystemMessage ?? '')
	const emittedToolCallIds = new Set<string>()
	const pendingToolOutputs: Array<{ callId: string; output: string }> = []

	const flushPendingOutputs = (allowedIds: Set<string>) => {
		if (pendingToolOutputs.length === 0) return
		const remaining: Array<{ callId: string; output: string }> = []
		for (const pending of pendingToolOutputs) {
			if (allowedIds.has(pending.callId)) {
				input.push({
					type: 'function_call_output',
					call_id: pending.callId,
					output: pending.output,
				})
			} else {
				remaining.push(pending)
			}
		}
		pendingToolOutputs.length = 0
		pendingToolOutputs.push(...remaining)
	}

	for (const message of messages as OpenAILLMChatMessage[]) {
		if (message.role === 'system' || message.role === 'developer') {
			const contentItems = toOpenAiCodexInputContent(message.role, message.content)
			const text = contentItems.map(item => item.type === 'input_text' ? item.text : '').join('\n').trim()
			if (text) addSystemPrompt(text)
			continue
		}

		if (message.role === 'tool') {
			if (!includeToolCalls) continue
			const output = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '')
			if (message.tool_call_id && emittedToolCallIds.has(message.tool_call_id)) {
				input.push({
					type: 'function_call_output',
					call_id: message.tool_call_id,
					output,
				})
			} else if (message.tool_call_id) {
				pendingToolOutputs.push({ callId: message.tool_call_id, output })
			}
			continue
		}

		if (message.role === 'assistant' && message.tool_calls?.length) {
			if (!includeToolCalls) continue
			const newlyEmitted = new Set<string>()
			for (const toolCall of message.tool_calls) {
				if (!toolCall.function?.name) continue
				const callId = toolCall.id ?? generateUuid()
				emittedToolCallIds.add(callId)
				newlyEmitted.add(callId)
				input.push({
					type: 'function_call',
					name: toolCall.function.name,
					arguments: toolCall.function.arguments ?? '',
					call_id: callId,
				})
			}
			flushPendingOutputs(newlyEmitted)
		}

		const contentItems = toOpenAiCodexInputContent(message.role, message.content)
		if (contentItems.length > 0) {
			input.push({
				role: message.role,
				content: contentItems,
			})
		}
	}

	const routedDeveloperPrompt = routeOpenAIResponsesSystemPrompts(developerInputPrompts, systemPromptInInput)
	if (routedDeveloperPrompt.developerInputMessage) input.unshift(routedDeveloperPrompt.developerInputMessage)
	if (routedDeveloperPrompt.instructions) instructions.push(routedDeveloperPrompt.instructions)

	return {
		input,
		instructions: instructions.length > 0 ? instructions.join('\n\n') : undefined,
	}
}


function newAnthropicClient(settings: SettingsOfProvider['anthropic']) {
	const baseURL = anthropicBaseUrl(assertProviderEndpoint(settings.endpoint, 'anthropic'))
	if (!baseURL) throw new Error('Enter an Anthropic base URL without a query or fragment.')
	if (!settings.apiKey.trim()) throw new Error('Enter an Anthropic API key first.')
	return new Anthropic({ baseURL, apiKey: settings.apiKey.trim(), authToken: null, fetch: guardedProviderFetch('anthropic') })
}

const anthropicUsageToLLMUsage = (u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null } | null | undefined): LLMUsage | undefined => {
	if (!u) return undefined
	const promptTokens = u.input_tokens
	const completionTokens = u.output_tokens
	return {
		promptTokens,
		completionTokens,
		totalTokens: (promptTokens ?? 0) + (completionTokens ?? 0) || undefined,
		cacheReadTokens: u.cache_read_input_tokens ?? undefined,
		cacheWriteTokens: u.cache_creation_input_tokens ?? undefined,
	}
}

const rawToolCallObjOfAnthropicParams = (toolBlock: Anthropic.Messages.ToolUseBlock, mcpToolNames?: Iterable<string>): RawToolCallObj | null => {
	const { id, name, input } = toolBlock

	if (input === null) return null
	if (typeof input !== 'object') return null

	const rawParams: RawToolParamsObj = normalizeToolParams(input as Record<string, unknown>, name, mcpToolNames)
	return { id, name, rawParams, doneParams: Object.keys(rawParams), isDone: true }
}

// ------------ ANTHROPIC (HELPERS) ------------
const toAnthropicTool = (toolInfo: InternalToolInfo) => {
	const { name, description } = toolInfo
	return {
		name: name,
		description: description,
		input_schema: schemaOfToolInfo(toolInfo) as Anthropic.Messages.Tool['input_schema'],
	} satisfies Anthropic.Messages.Tool
}

const anthropicTools = (chatMode: ChatMode | null, mcpTools: InternalToolInfo[] | undefined, toolPolicy?: ToolPolicy) => {
	const allowedTools = availableTools(chatMode, mcpTools, toolPolicy)
	if (!allowedTools || Object.keys(allowedTools).length === 0) return null

	const anthropicTools: Anthropic.Messages.ToolUnion[] = []
	for (const t in allowedTools ?? {}) {
		anthropicTools.push(toAnthropicTool(allowedTools[t]))
	}
	return anthropicTools
}



// ------------ ANTHROPIC ------------
const sendAnthropicChat = async ({ messages, providerName, onText, onFinalMessage, onError, settingsOfProvider, modelSelectionOptions, overridesOfModel, modelName: modelName_, _setAborter, separateSystemMessage, chatMode, mcpTools, toolPolicy }: SendChatParams_Internal) => {
	// So a real MCP tool named e.g. `read_file` isn't misrouted through builtin-Read param normalization.
	const mcpToolNames = mcpTools?.map(t => t.name)
	const {
		modelName,
		specialToolFormat,
	} = getModelCapabilities(providerName, modelName_, overridesOfModel)

	const anthropic = newAnthropicClient(settingsOfProvider.anthropic)
	const { providerReasoningIOSettings } = getProviderCapabilities(providerName)

	// reasoning
	const reasoningInfo = getSendableReasoningInfo('Chat', providerName, modelName_, modelSelectionOptions, overridesOfModel) // user's modelName_ here
	const includeInPayload = providerReasoningIOSettings?.input?.includeInPayload?.(reasoningInfo) || {}

	// anthropic-specific - max tokens
	const maxTokens = getReservedOutputTokenSpace(providerName, modelName_, { isReasoningEnabled: !!reasoningInfo?.isReasoningEnabled, overridesOfModel })

	// tools — put a prompt-caching breakpoint on the LAST tool so the entire tools
	// prefix (which is stable across turns) is cached. https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching
	const potentialTools = anthropicTools(chatMode, mcpTools, toolPolicy)
	const cachedTools = potentialTools && potentialTools.length > 0
		? potentialTools.map((tool, i) =>
			i === potentialTools.length - 1
				? ({ ...tool, cache_control: { type: 'ephemeral' } } as Anthropic.Messages.ToolUnion)
				: tool)
		: potentialTools
	const nativeToolsObj = cachedTools && specialToolFormat === 'anthropic-style' ?
		{ tools: cachedTools, tool_choice: { type: 'auto' } } as const
		: {}


	// prompt caching — send the system prompt as a cached block, and place cache
	// breakpoints on the tail of the conversation (the final message plus the previous
	// user message, so the cache survives one extra turn of history growth). Together
	// with the tools breakpoint this stays within Anthropic's max of 4 breakpoints.
	const cacheControl = { type: 'ephemeral' as const }
	const systemParam = separateSystemMessage
		? [{ type: 'text' as const, text: separateSystemMessage, cache_control: cacheControl }]
		: undefined

	const anthropicMessages = messages as AnthropicLLMChatMessage[]
	const addCacheControlToLastBlock = (msg: AnthropicLLMChatMessage): AnthropicLLMChatMessage => {
		const content = msg.content
		// the Aster block types don't declare cache_control, but the Anthropic SDK accepts it —
		// hence the `as unknown as` casts (runtime prop is serialized verbatim)
		if (typeof content === 'string') {
			if (!content) return msg
			return { ...msg, content: [{ type: 'text', text: content, cache_control: cacheControl }] } as unknown as AnthropicLLMChatMessage
		}
		if (Array.isArray(content) && content.length > 0) {
			const newContent = content.map((block, i) => i === content.length - 1 ? { ...block, cache_control: cacheControl } : block)
			return { ...msg, content: newContent } as unknown as AnthropicLLMChatMessage
		}
		return msg
	}
	const lastMsgIdx = anthropicMessages.length - 1
	const prevUserIdx = anthropicMessages
		.map((m, i) => (m.role === 'user' && i !== lastMsgIdx ? i : -1))
		.filter(i => i >= 0)
		.pop() ?? -1
	const cacheIdxs = new Set<number>([lastMsgIdx, prevUserIdx].filter(i => i >= 0))
	const cachedMessages = anthropicMessages.map((m, i) => cacheIdxs.has(i) ? addCacheControlToLastBlock(m) : m)

	const stream = anthropic.messages.stream({
		system: systemParam,
		messages: cachedMessages,
		model: modelName,
		max_tokens: maxTokens ?? 4_096, // anthropic requires this
		...includeInPayload,
		...nativeToolsObj,

	})

	// manually parse out tool results if XML
	if (!specialToolFormat) {
		const { newOnText, newOnFinalMessage } = extractXMLToolsWrapper(onText, onFinalMessage, chatMode, mcpTools, toolPolicy)
		onText = newOnText
		onFinalMessage = newOnFinalMessage
	}

	// ensure at most one terminal callback fires (no error after final message / after timeout)
	{
		const guards = makeTerminalGuards(onFinalMessage, onError)
		onFinalMessage = guards.onFinalMessage
		onError = guards.onError
	}

	// abort a stalled stream instead of hanging forever — extended-thinking models can
	// legitimately go quiet between chunks far longer than the default idle window.
	const idle = createStreamIdleTimeout(() => {
		try { stream.controller.abort() } catch { /* ignore */ }
		onError({ message: reasoningInfo?.isReasoningEnabled ? STREAM_IDLE_TIMEOUT_MESSAGE_REASONING : STREAM_IDLE_TIMEOUT_MESSAGE, fullError: null })
	}, reasoningInfo?.isReasoningEnabled ? STREAM_IDLE_TIMEOUT_MS_REASONING : STREAM_IDLE_TIMEOUT_MS)
	idle.reset()

	// when receive text
	let fullText = ''
	let fullReasoning = ''

	// Track ALL tool calls
	const allToolCalls: { name: string; paramsStr: string; id: string }[] = []

	const runOnText = () => {
		const streamingToolCalls = allToolCalls.map(t => rawToolCallObjOfParamsStr(t.name, t.paramsStr, t.id, mcpToolNames) ?? {
			name: t.name,
			rawParams: {},
			isDone: false,
			doneParams: [],
			id: t.id
		})

		const firstTool = allToolCalls[0]
		const toolCall = firstTool ? (rawToolCallObjOfParamsStr(firstTool.name, firstTool.paramsStr, firstTool.id, mcpToolNames) ?? { name: firstTool.name, rawParams: {}, isDone: false, doneParams: [], id: firstTool.id }) : undefined

		onText({
			fullText,
			fullReasoning,
			toolCall,
			toolCalls: streamingToolCalls.length > 0 ? streamingToolCalls : undefined,
		})
	}
	stream.on('streamEvent', e => {
		idle.reset()
		// start block
		if (e.type === 'content_block_start') {
			if (e.content_block.type === 'text') {
				if (fullText) fullText += '\n\n' // starting a 2nd text block
				fullText += e.content_block.text
				runOnText()
			}
			else if (e.content_block.type === 'thinking') {
				if (fullReasoning) fullReasoning += '\n\n' // starting a 2nd reasoning block
				fullReasoning += e.content_block.thinking
				runOnText()
			}
			else if (e.content_block.type === 'redacted_thinking') {
				if (fullReasoning) fullReasoning += '\n\n' // starting a 2nd reasoning block
				fullReasoning += '[redacted_thinking]'
				runOnText()
			}
			else if (e.content_block.type === 'tool_use') {
				// Start a NEW tool call
				allToolCalls.push({
					name: e.content_block.name,
					paramsStr: '',
					id: e.content_block.id
				})
				runOnText()
			}
		}

		// delta
		else if (e.type === 'content_block_delta') {
			if (e.delta.type === 'text_delta') {
				fullText += e.delta.text
				runOnText()
			}
			else if (e.delta.type === 'thinking_delta') {
				fullReasoning += e.delta.thinking
				runOnText()
			}
			else if (e.delta.type === 'input_json_delta') { // tool use
				// Append to the LAST tool call
				const lastTool = allToolCalls[allToolCalls.length - 1]
				if (lastTool) {
					lastTool.paramsStr += e.delta.partial_json ?? ''
				}
				runOnText()
			}
		}
	})

	// on done - (or when error/fail) - this is called AFTER last streamEvent
	stream.on('finalMessage', (response) => {
		idle.stop()
		const anthropicReasoning = response.content.filter(c => c.type === 'thinking' || c.type === 'redacted_thinking')
		const tools = response.content.filter(c => c.type === 'tool_use')

		// Use the authoritative tools from the final response
		const finalToolCalls = tools.map(tool => rawToolCallObjOfAnthropicParams(tool, mcpToolNames)).filter((tc): tc is RawToolCallObj => tc !== null)

		const toolCall = finalToolCalls[0] // First tool for backward compatibility
		const toolCalls = finalToolCalls.length > 0 ? finalToolCalls : undefined

		const toolCallObj: { toolCall?: RawToolCallObj; toolCalls?: RawToolCallObj[] } = {}
		if (toolCall) toolCallObj.toolCall = toolCall
		if (toolCalls) toolCallObj.toolCalls = toolCalls

		onFinalMessage({ fullText, fullReasoning, anthropicReasoning, usage: anthropicUsageToLLMUsage(response.usage), ...toolCallObj })
	})
	// on error
	stream.on('error', (error) => {
		idle.stop()
		if (error instanceof Anthropic.APIError && error.status === 401) { onError({ message: invalidApiKeyMessage(providerName), fullError: error }) }
		else { onError({ message: error + '', fullError: error }) }
	})
	stream.on('abort', () => idle.stop())
	_setAborter(() => stream.controller.abort())
}

// ------------ MODEL DISCOVERY ------------

/**
 * Fetch a provider's model list in the main process (credentials never reach the renderer
 * beyond the settings UI's own state) and expose it as a one-shot request.
 */
export const fetchProviderModels = async ({ providerName, settingsOfProvider }: FetchProviderModelsMainParams): Promise<FetchProviderModelsResultPayload> => {
	if (providerName === 'anthropic') {
		const client = newAnthropicClient(settingsOfProvider.anthropic)
		const models: Anthropic.ModelInfo[] = []
		const cursors = new Set<string>()
		let after_id: string | undefined
		for (;;) {
			const page = await client.models.list({ after_id }, { timeout: 20_000, maxRetries: 0 })
			models.push(...page.data)
			if (!page.has_more) break
			if (!page.last_id || cursors.has(page.last_id)) throw new Error('Invalid pagination cursor in the Anthropic model list.')
			after_id = page.last_id
			cursors.add(after_id)
		}
		return { models: applySub2ApiModelMetadata(parseModelListPayload(models)), url: `${client.baseURL}/v1/models` }
	}

	let apiKey: string
	let baseUrl: string | undefined
	let headers: Record<string, string> | undefined

	if (providerName === 'deepseek') {
		apiKey = settingsOfProvider.deepseek.apiKey
		baseUrl = fixedBaseUrlOfProvider('deepseek')
	}
	else if (providerName === 'ccswitch') {
		apiKey = settingsOfProvider.ccswitch.apiKey
		baseUrl = fixedBaseUrlOfProvider('ccswitch')
	}
	else {
		const thisConfig = settingsOfProvider.openAICompatible
		apiKey = thisConfig.apiKey
		baseUrl = thisConfig.endpoint ? assertProviderEndpoint(thisConfig.endpoint, providerName) : undefined
		const parsed = parseHeadersJSON(thisConfig.headersJSON)
		headers = parsed
			? Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
			: undefined
	}

	if (!apiKey.trim()) throw new Error('Enter an API key first.')
	if (!baseUrl) throw new Error('Enter a base URL first.')

	const { payload, url } = await fetchModelListPayload(baseUrl, apiKey, {
		headers,
		modelsUrl: fixedModelListUrlOfProvider(providerName),
		fetchImpl: (input, init) => fetchWithEndpointPolicy(input, init, `${displayInfoOfProviderName(providerName).title} endpoint`),
	})

	return { models: applySub2ApiModelMetadata(parseModelListPayload(payload)), url }
}


// ------------ SEND / FIM / LIST PER PROVIDER ------------

type CallFnOfProvider = {
	[providerName in ProviderName]: {
		sendChat: (params: SendChatParams_Internal) => Promise<void>;
		sendFIM: ((params: SendFIMParams_Internal) => void) | null;
	}
}

export const sendLLMMessageToProviderImplementation = {
	anthropic: {
		sendChat: sendAnthropicChat,
		sendFIM: null,
	},
	deepseek: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: null,
	},
	openAICompatible: {
		// Responses API (POST {baseURL}/responses) — the protocol CCSwitch and modern gateways expose.
		sendChat: (params) => sendOpenAICompatibleResponses(params),
		sendFIM: (params) => _sendOpenAICompatibleFIM(params),
	},
	ccswitch: {
		sendChat: (params) => sendOpenAICompatibleResponses(params),
		sendFIM: null,
	},
} satisfies CallFnOfProvider
