/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import type { LLMUsage } from './sendLLMMessageTypes.js'
import { appendOpenAICompatibleStreamFrame, mergeOpenAICompatibleToolName } from './openAICompatibleStream.js'

/**
 * Idempotent assembler for OpenAI Responses-API streams (`/responses`, used by the
 * Codex / xAI SuperGrok providers).
 *
 * Same contract as the reference assembler in DeepSeek Harness (dsh
 * `assembler.ts` / `translate.ts`):
 *
 * 1. Partial blocks are keyed by `item_id` (falling back to the event index), and
 *    `block.value` only ever receives incremental text.
 * 2. Every block has a `closed` flag. `*.done` / `finish_reason` closes it, and a
 *    closed block ignores straggler deltas — first close wins.
 * 3. Completion is terminal: once finished, no further content is accepted, no
 *    `message.content` is read and no second final message is produced.
 * 4. Full-text backfill (the `output_item.done` / `response.completed` copy of the
 *    whole item) is only allowed for an item that never streamed a single delta.
 *    There is deliberately no global "did we stream anything at all" boolean.
 * 5. A repeated `response.created` for the same response id — or a new id — is a
 *    reconnect replay: state is reset instead of being appended to.
 * 6. Reasoning lives in its own block set and never enters the body text.
 * 7. Tool-call arguments accumulate as raw strings per call and are only parsed by
 *    the caller once the stream ends; late deltas for a closed call are dropped.
 *
 * Gateways that send the accumulated full text on every frame instead of a delta
 * are flattened by `appendOpenAICompatibleStreamFrame` (a transport quirk, not a
 * hack that post-processes the final message).
 */

type StreamBlock = {
	value: string
	sawCumulativeFrame: boolean
	/** true once at least one delta for this block was accepted */
	sawDelta: boolean
	closed: boolean
}

export type OpenAIResponsesToolCall = {
	id: string
	name: string
	args: string
}

export type OpenAIResponsesStreamState = {
	/** `response.id` currently being consumed. */
	responseId: string | undefined
	/** `response.created` ids already applied; a repeat is a replay. */
	createdIds: Set<string>
	/** Aggregated assistant body text (text blocks only, in arrival order). */
	text: string
	/** Aggregated reasoning text, never mixed into `text`. */
	reasoning: string
	toolCalls: OpenAIResponsesToolCall[]
	toolCallsByKey: Map<string, OpenAIResponsesToolCall>
	textBlocks: Map<string, StreamBlock>
	reasoningBlocks: Map<string, StreamBlock>
	closedToolKeys: Set<string>
	lastToolKey: string | undefined
	/** Terminal flag: set by completion / failure; later content events are ignored. */
	finished: boolean
	/** Stream error message reported by the gateway, if any. */
	errorMessage: string | undefined
	usage: LLMUsage | undefined
	/** Diagnostics: how many reconnects/replays were folded into a reset. */
	restarts: number
}

export type OpenAIResponsesStreamUpdate = {
	textChanged: boolean
	reasoningChanged: boolean
	toolCallsChanged: boolean
	finished: boolean
	restarted: boolean
}

export const createOpenAIResponsesStreamState = (): OpenAIResponsesStreamState => ({
	responseId: undefined,
	createdIds: new Set(),
	text: '',
	reasoning: '',
	toolCalls: [],
	toolCallsByKey: new Map(),
	textBlocks: new Map(),
	reasoningBlocks: new Map(),
	closedToolKeys: new Set(),
	lastToolKey: undefined,
	finished: false,
	errorMessage: undefined,
	usage: undefined,
	restarts: 0,
})

const resetContent = (state: OpenAIResponsesStreamState) => {
	state.text = ''
	state.reasoning = ''
	state.toolCalls.length = 0
	state.toolCallsByKey.clear()
	state.textBlocks.clear()
	state.reasoningBlocks.clear()
	state.closedToolKeys.clear()
	state.lastToolKey = undefined
	state.finished = false
	state.errorMessage = undefined
}

const ensureBlock = (blocks: Map<string, StreamBlock>, key: string): StreamBlock => {
	let block = blocks.get(key)
	if (!block) {
		block = { value: '', sawCumulativeFrame: false, sawDelta: false, closed: false }
		blocks.set(key, block)
	}
	return block
}

/**
 * Append `incoming` to a block and return the text that actually grew, so the
 * aggregated body stays append-only (cheap) while each block is normalized
 * independently.
 */
const appendToBlock = (block: StreamBlock, incoming: string): string => {
	if (block.closed || !incoming) return ''
	const before = block.value
	appendOpenAICompatibleStreamFrame(block, incoming)
	const after = block.value
	if (after === before) return ''
	if (after.startsWith(before)) return after.slice(before.length)
	// The normalizer replaced the value (cumulative frame): the replacement is the
	// new truth, so nothing needs to be appended to the aggregate.
	return ''
}

const closeBlocks = (blocks: Map<string, StreamBlock>) => {
	for (const block of blocks.values()) block.closed = true
}

const closeAllBlocks = (state: OpenAIResponsesStreamState) => {
	closeBlocks(state.textBlocks)
	closeBlocks(state.reasoningBlocks)
	for (const key of state.toolCallsByKey.keys()) state.closedToolKeys.add(key)
}

const blockKeyOf = (event: any, fallback: string): string => {
	const key = event?.item_id ?? event?.item?.id ?? event?.id
	if (typeof key === 'string' && key) return key
	const index = event?.output_index ?? event?.content_index ?? event?.index
	if (typeof index === 'number') return `${fallback}:${index}`
	return fallback
}

const toolCallOf = (state: OpenAIResponsesStreamState, key: string): OpenAIResponsesToolCall => {
	let tool = state.toolCallsByKey.get(key)
	if (!tool) {
		tool = { id: key, name: '', args: '' }
		state.toolCallsByKey.set(key, tool)
		state.toolCalls.push(tool)
	}
	state.lastToolKey = key
	return tool
}

const toolKeyOf = (state: OpenAIResponsesStreamState, event: any): string => {
	const raw = event?.call_id ?? event?.tool_call_id ?? event?.item_id ?? event?.item?.call_id ?? event?.item?.id ?? event?.id
	if (typeof raw === 'string' && raw) return raw
	if (state.lastToolKey) return state.lastToolKey
	return 'call:0'
}

const textPartsOf = (item: any): string[] => {
	const parts: string[] = []
	const content = item?.content
	if (Array.isArray(content)) {
		for (const part of content) {
			if (typeof part === 'string') {
				parts.push(part)
				continue
			}
			if (typeof part?.text === 'string') parts.push(part.text)
		}
	}
	if (typeof item?.text === 'string') parts.push(item.text)
	return parts
}

const reasoningPartsOf = (item: any): string[] => {
	const parts: string[] = []
	if (Array.isArray(item?.summary)) {
		for (const part of item.summary) {
			if (typeof part?.text === 'string') parts.push(part.text)
		}
	}
	if (Array.isArray(item?.content)) {
		for (const part of item.content) {
			if (typeof part?.text === 'string') parts.push(part.text)
		}
	}
	if (typeof item?.text === 'string') parts.push(item.text)
	return parts
}

/**
 * Backfill an item's full text, but only when that item never streamed a delta
 * (`sawDelta === false`). Always closes the block: first close wins.
 */
const backfillBlock = (block: StreamBlock, fullText: string[]): string => {
	if (block.closed) return ''
	if (block.sawDelta) {
		// Item already streamed deltas — the "done" copy is a duplicate, drop it.
		block.closed = true
		return ''
	}
	let added = ''
	for (const part of fullText) {
		added += appendToBlock(block, part)
	}
	block.closed = true
	return added
}

/**
 * Apply one Responses-API stream event to `state`.
 *
 * Pure and synchronous so the whole consumer can be unit tested with hand-written
 * malformed streams (overlapping items, post-finish full text, duplicated replay).
 */
export const applyOpenAIResponsesEvent = (
	state: OpenAIResponsesStreamState,
	event: any,
): OpenAIResponsesStreamUpdate => {
	const update: OpenAIResponsesStreamUpdate = {
		textChanged: false,
		reasoningChanged: false,
		toolCallsChanged: false,
		finished: false,
		restarted: false,
	}
	if (!event || typeof event !== 'object') return update

	const responseId = typeof event.response?.id === 'string' ? event.response.id : undefined

	switch (event.type) {
		case 'response.created': {
			// A repeated `created` for the same id (or a different id mid-stream) is a
			// reconnect replay: reset the assembled content instead of appending.
			const isReplay = !!responseId && (state.createdIds.has(responseId) || (!!state.responseId && state.responseId !== responseId))
			if (isReplay) {
				resetContent(state)
				state.restarts++
				update.restarted = true
			}
			if (responseId) {
				state.createdIds.add(responseId)
				state.responseId = responseId
			}
			return update
		}
		case 'response.in_progress': {
			// Never resets — normal streams emit `created` then `in_progress`.
			if (responseId && !state.responseId) state.responseId = responseId
			return update
		}
		case 'response.output_item.added': {
			if (state.finished) return update
			const item = event.item
			const key = blockKeyOf(event, '0')
			if (item?.type === 'message') {
				ensureBlock(state.textBlocks, key)
			} else if (item?.type === 'reasoning') {
				ensureBlock(state.reasoningBlocks, key)
			} else if (item?.type === 'function_call' || item?.type === 'tool_call') {
				const callKey = String(item.call_id ?? item.id ?? toolKeyOf(state, event))
				const tool = toolCallOf(state, callKey)
				if (typeof item.name === 'string' && item.name) {
					tool.name = mergeOpenAICompatibleToolName(tool.name, item.name)
					update.toolCallsChanged = true
				}
				if (typeof item.arguments === 'string' && item.arguments) {
					// Normally empty on `added`; only seed the accumulator if it is not a
					// duplicate of what delta chunks already produced.
					if (!tool.args) {
						tool.args = item.arguments
						update.toolCallsChanged = true
					}
				}
			}
			return update
		}
		case 'response.output_item.done': {
			if (state.finished) return update
			const item = event.item
			const key = blockKeyOf(event, '0')
			if (item?.type === 'message' || item?.type === 'text') {
				const block = ensureBlock(state.textBlocks, key)
				const added = backfillBlock(block, textPartsOf(item))
				if (added) {
					state.text += added
					update.textChanged = true
				}
				return update
			}
			if (item?.type === 'reasoning') {
				const block = ensureBlock(state.reasoningBlocks, key)
				const added = backfillBlock(block, reasoningPartsOf(item))
				if (added) {
					state.reasoning += added
					update.reasoningChanged = true
				}
				return update
			}
			if (item?.type === 'function_call' || item?.type === 'tool_call') {
				const callKey = String(item.call_id ?? item.id ?? toolKeyOf(state, event))
				const wasClosed = state.closedToolKeys.has(callKey)
				if (wasClosed) return update
				const tool = toolCallOf(state, callKey)
				if (typeof item.name === 'string' && item.name) {
					const merged = mergeOpenAICompatibleToolName(tool.name, item.name)
					if (merged !== tool.name) {
						tool.name = merged
						update.toolCallsChanged = true
					}
				}
				// `done` carries the complete arguments: it is authoritative and replaces
				// the accumulated deltas (they describe the same call).
				if (typeof item.arguments === 'string' && item.arguments && item.arguments !== tool.args) {
					tool.args = item.arguments
					update.toolCallsChanged = true
				}
				state.closedToolKeys.add(callKey)
				return update
			}
			return update
		}
		case 'response.output_text.delta':
		case 'response.text.delta':
		case 'response.refusal.delta': {
			if (state.finished) return update
			const block = ensureBlock(state.textBlocks, blockKeyOf(event, '0'))
			if (block.closed) return update // straggler after close
			const delta = typeof event.delta === 'string' ? event.delta : ''
			if (!delta) return update
			block.sawDelta = true
			const added = appendToBlock(block, delta)
			if (added) {
				state.text += added
				update.textChanged = true
			}
			return update
		}
		case 'response.output_text.done':
		case 'response.text.done':
		case 'response.refusal.done': {
			if (state.finished) return update
			const block = ensureBlock(state.textBlocks, blockKeyOf(event, '0'))
			const fullText = typeof event.text === 'string' ? [event.text] : []
			const added = backfillBlock(block, fullText)
			if (added) {
				state.text += added
				update.textChanged = true
			}
			return update
		}
		case 'response.content_part.done': {
			if (state.finished) return update
			const part = event.part
			const block = ensureBlock(state.textBlocks, blockKeyOf(event, '0'))
			const fullText = typeof part?.text === 'string' ? [part.text] : []
			const added = backfillBlock(block, fullText)
			if (added) {
				state.text += added
				update.textChanged = true
			}
			return update
		}
		case 'response.reasoning.delta':
		case 'response.reasoning_text.delta':
		case 'response.reasoning_summary.delta':
		case 'response.reasoning_summary_text.delta': {
			if (state.finished) return update
			const block = ensureBlock(state.reasoningBlocks, blockKeyOf(event, 'reasoning'))
			if (block.closed) return update
			const delta = typeof event.delta === 'string' ? event.delta : ''
			if (!delta) return update
			block.sawDelta = true
			const added = appendToBlock(block, delta)
			if (added) {
				state.reasoning += added
				update.reasoningChanged = true
			}
			return update
		}
		case 'response.reasoning.done':
		case 'response.reasoning_text.done':
		case 'response.reasoning_summary_text.done': {
			if (state.finished) return update
			const block = ensureBlock(state.reasoningBlocks, blockKeyOf(event, 'reasoning'))
			const fullText = typeof event.text === 'string' ? [event.text] : []
			const added = backfillBlock(block, fullText)
			if (added) {
				state.reasoning += added
				update.reasoningChanged = true
			}
			return update
		}
		case 'response.function_call_arguments.delta':
		case 'response.tool_call_arguments.delta': {
			if (state.finished) return update
			const key = toolKeyOf(state, event)
			if (state.closedToolKeys.has(key)) return update // latched: first close wins
			const tool = toolCallOf(state, key)
			const name = event.name ?? event.item?.name
			if (typeof name === 'string' && name) {
				const merged = mergeOpenAICompatibleToolName(tool.name, name)
				if (merged !== tool.name) {
					tool.name = merged
					update.toolCallsChanged = true
				}
			}
			const delta = typeof event.delta === 'string' ? event.delta : ''
			if (!delta) return update
			tool.args += delta
			update.toolCallsChanged = true
			return update
		}
		case 'response.function_call_arguments.done':
		case 'response.tool_call_arguments.done': {
			if (state.finished) return update
			const key = toolKeyOf(state, event)
			if (state.closedToolKeys.has(key)) return update
			const tool = toolCallOf(state, key)
			const name = event.name ?? event.item?.name
			if (typeof name === 'string' && name) {
				const merged = mergeOpenAICompatibleToolName(tool.name, name)
				if (merged !== tool.name) {
					tool.name = merged
					update.toolCallsChanged = true
				}
			}
			if (typeof event.arguments === 'string' && event.arguments !== tool.args) {
				tool.args = event.arguments
				update.toolCallsChanged = true
			}
			state.closedToolKeys.add(key)
			return update
		}
		case 'response.completed':
		case 'response.done': {
			const usage = event.response?.usage
			const cacheDiagnostics = event.response?.prompt_cache_diagnostics
			if ((usage || event.response?.id || cacheDiagnostics) && !state.usage) {
				state.usage = {
					promptTokens: usage?.input_tokens,
					completionTokens: usage?.output_tokens,
					totalTokens: usage?.total_tokens,
					cacheReadTokens: usage?.input_tokens_details?.cached_tokens,
					...(typeof event.response?.id === 'string' ? { responseId: event.response.id } : {}),
					...(cacheDiagnostics ? { cacheDiagnostics: {
						type: cacheDiagnostics.type,
						reason: cacheDiagnostics.reason,
						comparisonReusableTokens: cacheDiagnostics.comparison_reusable_tokens,
						cacheMissedTokens: cacheDiagnostics.cache_missed_tokens,
					} } : {}),
				}
			}
			if (!state.finished && Array.isArray(event.response?.output)) {
				// Per-item backfill: only items that never streamed a delta contribute
				// their full text, so the final payload cannot duplicate streamed text.
				event.response.output.forEach((item: any, index: number) => {
					const key = typeof item?.id === 'string' && item.id ? item.id : `${item?.type === 'reasoning' ? 'reasoning' : '0'}:${index}`
					if (item?.type === 'message' || item?.type === 'text') {
						const block = ensureBlock(state.textBlocks, key)
						const added = backfillBlock(block, textPartsOf(item))
						if (added) {
							state.text += added
							update.textChanged = true
						}
					} else if (item?.type === 'reasoning') {
						const block = ensureBlock(state.reasoningBlocks, key)
						const added = backfillBlock(block, reasoningPartsOf(item))
						if (added) {
							state.reasoning += added
							update.reasoningChanged = true
						}
					} else if (item?.type === 'function_call' || item?.type === 'tool_call') {
						const callKey = String(item.call_id ?? item.id ?? key)
						if (state.closedToolKeys.has(callKey)) return
						const tool = toolCallOf(state, callKey)
						if (typeof item.name === 'string' && item.name) {
							tool.name = mergeOpenAICompatibleToolName(tool.name, item.name) || tool.name
						}
						if (typeof item.arguments === 'string' && item.arguments && item.arguments !== tool.args) {
							tool.args = item.arguments
							update.toolCallsChanged = true
						}
						state.closedToolKeys.add(callKey)
					}
				})
			}
			// Terminal: close everything so stragglers are dropped, and never emit a
			// second final message for the same response.
			closeAllBlocks(state)
			state.finished = true
			update.finished = true
			return update
		}
		case 'response.failed':
		case 'error':
		case 'response.incomplete': {
			if (event.type === 'response.incomplete') {
				const reason = event.response?.incomplete_details?.reason
				state.errorMessage = reason ? `Response was incomplete: ${reason}` : 'Response was incomplete.'
			} else {
				state.errorMessage = event.response?.error?.message ?? event.error?.message ?? event.message ?? 'Response failed.'
			}
			closeAllBlocks(state)
			state.finished = true
			update.finished = true
			return update
		}
		default:
			return update
	}
}
