/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { hash } from '../../../../base/common/hash.js'

const isOfficialOpenAIResponsesEndpoint = (endpoint: string): boolean => {
	try {
		const url = new URL(endpoint)
		return url.protocol === 'https:' && url.hostname === 'api.openai.com'
	} catch {
		return false
	}
}

/** GPT-6.2+ Responses caching places top-level instructions after the cacheable input prefix. */
export const shouldPutOpenAIResponsesInstructionsInInput = (endpoint: string, modelName: string): boolean => {
	if (!isOfficialOpenAIResponsesEndpoint(endpoint)) return false
	const match = /(?:^|[^a-z0-9])gpt-(\d+)(?:\.(\d+))?/i.exec(modelName)
	if (!match) return false
	const major = Number(match[1])
	const minor = Number(match[2] ?? 0)
	return major > 6 || (major === 6 && minor >= 2)
}

export type OpenAIResponsesSystemPromptRoute = {
	instructions?: string
	developerInputMessage?: {
		role: 'developer'
		content: Array<{ type: 'input_text'; text: string }>
	}
}

export const routeOpenAIResponsesSystemPrompt = (
	text: string,
	systemPromptInInput: boolean,
): OpenAIResponsesSystemPromptRoute => {
	if (!text) return {}
	if (systemPromptInInput) {
		return { developerInputMessage: { role: 'developer', content: [{ type: 'input_text', text }] } }
	}
	return { instructions: text }
}

/** Keep every instruction in one stable developer prefix instead of interleaving it with chat history. */
export const routeOpenAIResponsesSystemPrompts = (
	texts: string[],
	systemPromptInInput: boolean,
): OpenAIResponsesSystemPromptRoute => {
	const text = texts.map(value => value.trim()).filter(Boolean).join('\n\n')
	return routeOpenAIResponsesSystemPrompt(text, systemPromptInInput)
}

/** Keep tool calling automatic and allow the model to return independent function calls together. */
export const openAIResponsesToolPayloadOf = <T>(
	tools: T[] | null | undefined,
	useOpenAIStyleTools: boolean,
): { tools: T[]; tool_choice: 'auto' } | Record<string, never> => {
	if (!useOpenAIStyleTools || !tools?.length) return {}
	return { tools, tool_choice: 'auto' }
}

/** Persist only a compact scope key, never a configured endpoint which may contain credentials. */
export const openAIResponsesCacheScope = (providerName: string, modelName: string, reasoning: unknown): string =>
	hash([providerName, modelName, reasoning]).toString(16)

/** Diagnostics are only verified on the official OpenAI Responses endpoint. */
export const openAIResponsesCacheDiagnosticsSupported = (providerName: string, endpoint: string, modelName: string): boolean => {
	if (providerName !== 'openAICompatible') return false
	if (!isOfficialOpenAIResponsesEndpoint(endpoint)) return false
	const match = /(?:^|[^a-z0-9])gpt-(\d+)(?:\.(\d+))?/i.exec(modelName)
	if (!match) return false
	const major = Number(match[1])
	const minor = Number(match[2] ?? 0)
	return major > 5 || (major === 5 && minor >= 6)
}

export const openAIResponsesCacheComparisonPayload = (responseId: string | undefined, enabled: boolean) =>
	enabled && responseId ? { prompt_cache_options: { comparison_response_id: responseId } } : {}
