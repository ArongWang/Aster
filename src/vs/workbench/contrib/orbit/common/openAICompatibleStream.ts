/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import type { LLMUsage } from './sendLLMMessageTypes.js'

/**
 * OpenAI-compatible gateways normally emit deltas, but some proxies and
 * self-hosted servers emit the complete accumulated value instead. Keep the
 * transport contract delta-based while accepting both forms.
 */
export type OpenAICompatibleStreamAccumulator = {
	value: string;
	sawCumulativeFrame: boolean;
}

export const createOpenAICompatibleStreamAccumulator = (): OpenAICompatibleStreamAccumulator => ({
	value: '',
	sawCumulativeFrame: false,
})

export const textFromOpenAICompatibleContent = (value: unknown): string => {
	if (typeof value === 'string') return value
	if (!Array.isArray(value)) return ''

	return value.map(part => {
		if (typeof part === 'string') return part
		if (!part || typeof part !== 'object') return ''
		const text = (part as { text?: unknown }).text
		return typeof text === 'string' ? text : ''
	}).join('')
}

/** Append one provider frame and return the normalized full value. */
export const appendOpenAICompatibleStreamFrame = (
	state: OpenAICompatibleStreamAccumulator,
	frame: unknown,
): string => {
	const incoming = textFromOpenAICompatibleContent(frame)
	if (!incoming) return state.value

	if (state.sawCumulativeFrame) {
		// Cumulative frames can be repeated or arrive slightly out of order. Do not
		// append a value that is already represented by the accumulated response.
		if (incoming.startsWith(state.value)) {
			state.value = incoming
		} else if (!state.value.startsWith(incoming)) {
			state.value += incoming
		}
		return state.value
	}

	// The first longer prefix match is the reliable signal that this provider is
	// sending cumulative frames. We deliberately do not drop equal standalone
	// deltas here: a model may legitimately emit the same token twice.
	if (state.value && incoming.length > state.value.length && incoming.startsWith(state.value)) {
		state.sawCumulativeFrame = true
		state.value = incoming
	} else {
		state.value += incoming
	}
	return state.value
}

/** Merge tool-name fragments without duplicating names repeated by a gateway. */
export const mergeOpenAICompatibleToolName = (current: string, incoming: string): string => {
	if (!incoming) return current
	if (!current) return incoming
	if (incoming === current || current.startsWith(incoming)) return current
	if (incoming.startsWith(current)) return incoming
	return current + incoming
}

// ------------ /chat/completions BlockAssembler ------------

export type OpenAICompatibleToolCallDelta = {
	index?: number
	id?: string
	/** Repeats on every delta for some providers (GLM/zhipu); never a "new call" signal. */
	type?: string
	function?: { name?: string; arguments?: string } | null
}

export type OpenAICompatibleDelta = {
	/** Present on the first delta of a stream; never rendered. */
	role?: string
	content?: unknown
	reasoning?: unknown
	reasoning_content?: unknown
	tool_calls?: OpenAICompatibleToolCallDelta[] | null
}

export type OpenAICompatibleUsage = {
	prompt_tokens?: number
	completion_tokens?: number
	total_tokens?: number
	prompt_tokens_details?: { cached_tokens?: number } | null
	/** DeepSeek exposes these alongside the OpenAI-compatible prompt_tokens_details field. */
	prompt_cache_hit_tokens?: number
	prompt_cache_miss_tokens?: number
}

export type OpenAICompatibleChatChunk = {
	id?: string
	usage?: OpenAICompatibleUsage | null
	choices?: Array<{
		index?: number
		delta?: OpenAICompatibleDelta | null
		/** Only ever read for non-streaming responses; never appended during a stream. */
		message?: { content?: unknown } | null
		finish_reason?: string | null
	}> | null
}

export type OpenAICompatibleStreamToolCall = {
	name: string
	id: string
	arguments: string
}

export type OpenAICompatibleBlockKind = 'text' | 'reasoning' | 'toolcall'

/**
 * One partial block of the current reply. `text` only ever grows by incremental
 * content (or by the not-yet-seen suffix of a cumulative frame), and `closed`
 * latches on the first close so stragglers can never reopen it.
 */
export type OpenAICompatibleBlock = {
	key: string
	kind: OpenAICompatibleBlockKind
	/** choice index for text/reasoning, `tool_calls[].index` for tool calls */
	index: number
	/** provider item id, when the gateway exposes one */
	itemId?: string
	/** text/reasoning body, or the raw argument string for a tool call */
	text: string
	closed: boolean
	/** true once this block accepted at least one delta (anti "done re-sends full text") */
	emittedDelta: boolean
	/** flipped when the gateway turns out to stream cumulative frames for this block */
	sawCumulativeFrame: boolean
	/** tool calls only: id / name / the entry exported through `state.toolCalls` */
	id?: string
	name?: string
	entry?: OpenAICompatibleStreamToolCall
}

/**
 * Per-response assembler state. Mirrors the dsh `BlockAssembler`: blocks keyed by
 * index, a committed-text baseline, response/message id tracking, per-block
 * delta markers and a terminal `finished` flag.
 */
export type OpenAICompatibleChatStreamState = {
	/** `id` of the completion currently being consumed. */
	responseId: string | undefined
	/** last seen chunk `id`, kept for reconnect diagnostics. */
	messageId: string | undefined
	blocks: Map<string, OpenAICompatibleBlock>
	blockOrder: string[]
	/** body text of blocks that are already closed (cumulative self-heal baseline). */
	committedText: string
	/** aggregated body text (open + closed blocks, in arrival order). */
	text: string
	/** reasoning text, kept out of `text` on purpose. */
	reasoning: string
	/** per-block "did this block emit a delta" markers (Codex #8066 guard). */
	emittedDeltaByItem: Map<string, boolean>
	/** exported tool calls in arrival order (arguments are raw strings). */
	toolCalls: OpenAICompatibleStreamToolCall[]
	/** Set as soon as a non-empty `finish_reason` arrives; later content is ignored. */
	finished: boolean
	usage: LLMUsage | undefined
	/** Diagnostics: how many times the completion id changed mid-stream. */
	restarts: number
	/** Diagnostics: the body was produced by a cumulative-frame gateway. */
	sawCumulativeTextFrame: boolean
	sawCumulativeReasoningFrame: boolean
}

export type OpenAICompatibleChatStreamUpdate = {
	textChanged: boolean
	reasoningChanged: boolean
	toolCallsChanged: boolean
	finished: boolean
	restarted: boolean
}

export const createOpenAICompatibleChatStreamState = (): OpenAICompatibleChatStreamState => ({
	responseId: undefined,
	messageId: undefined,
	blocks: new Map(),
	blockOrder: [],
	committedText: '',
	text: '',
	reasoning: '',
	emittedDeltaByItem: new Map(),
	toolCalls: [],
	finished: false,
	usage: undefined,
	restarts: 0,
	sawCumulativeTextFrame: false,
	sawCumulativeReasoningFrame: false,
})

export const openAICompatibleUsageToLLMUsage = (usage: OpenAICompatibleUsage | null | undefined): LLMUsage | undefined => {
	if (!usage) return undefined
	return {
		promptTokens: usage.prompt_tokens,
		completionTokens: usage.completion_tokens,
		totalTokens: usage.total_tokens,
		cacheReadTokens: usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens,
	}
}

const ensureBlock = (
	state: OpenAICompatibleChatStreamState,
	key: string,
	kind: OpenAICompatibleBlockKind,
	index: number,
	itemId?: string,
): OpenAICompatibleBlock => {
	let block = state.blocks.get(key)
	if (!block) {
		block = { key, kind, index, itemId, text: '', closed: false, emittedDelta: false, sawCumulativeFrame: false }
		state.blocks.set(key, block)
		state.blockOrder.push(key)
	}
	return block
}

/**
 * Append `incoming` to a block and return the text that actually grew, so the
 * aggregated body stays append-only while every block is normalized on its own
 * (a cumulative snapshot replaces the block and only the new suffix is added).
 */
const appendToBlock = (block: OpenAICompatibleBlock, incoming: string): string => {
	if (block.closed || !incoming) return ''
	const before = block.text
	const accumulator: OpenAICompatibleStreamAccumulator = {
		value: block.text,
		sawCumulativeFrame: block.sawCumulativeFrame,
	}
	appendOpenAICompatibleStreamFrame(accumulator, incoming)
	block.text = accumulator.value
	block.sawCumulativeFrame = accumulator.sawCumulativeFrame
	if (block.text === before) return ''
	if (block.text.startsWith(before)) return block.text.slice(before.length)
	// The frame replaced the whole value; nothing new to append to the aggregate.
	return ''
}

const closeBlock = (state: OpenAICompatibleChatStreamState, block: OpenAICompatibleBlock) => {
	if (block.closed) return
	block.closed = true
	if (block.kind === 'text') {
		state.committedText += block.text
	}
}

const closeAllBlocks = (state: OpenAICompatibleChatStreamState) => {
	for (const key of state.blockOrder) {
		const block = state.blocks.get(key)
		if (block) closeBlock(state, block)
	}
}

/**
 * Block for one `tool_calls[].index`. A call that already streamed arguments is
 * only replaced when the gateway restarts the same slot with a different id.
 */
const toolBlockOf = (
	state: OpenAICompatibleChatStreamState,
	index: number,
	toolId?: string,
): OpenAICompatibleBlock => {
	const baseKey = `tool:${index}`
	const existing = state.blocks.get(baseKey)
	const isRestart = !!existing && !!toolId && !!existing.id && existing.id !== toolId
	if (existing && !isRestart) return existing
	if (isRestart) {
		// First close wins: a restarted slot keeps both calls rather than merging them.
		closeBlock(state, existing)
	}

	const key = isRestart ? `${baseKey}:${state.toolCalls.length}` : baseKey
	const block = ensureBlock(state, key, 'toolcall', index, toolId)
	if (toolId) block.id = toolId
	const entry: OpenAICompatibleStreamToolCall = { name: block.name ?? '', id: block.id ?? '', arguments: '' }
	block.entry = entry
	state.toolCalls.push(entry)
	return block
}

/**
 * Consume one `/chat/completions` stream chunk with standard OpenAI-compatible
 * semantics plus block-level idempotency:
 *
 * - `choices` empty (usage-only / heartbeat frame): only usage is captured.
 * - `delta.content` appends to the text block of that choice index; a closed
 *   block drops stragglers (first close wins).
 * - cumulative frames ("this frame is everything so far") self-heal per block.
 * - `reasoning_content` / `reasoning` (or the provider-specific field) go to a
 *   separate reasoning block and never into the body text.
 * - `tool_calls` accumulate raw argument strings per `index`; closed calls drop
 *   late deltas and are only parsed by the caller once the stream ends.
 * - a non-empty `finish_reason` closes every block, commits the text baseline and
 *   makes the response terminal: nothing after it is appended, and
 *   `choices[0].message.content` is never read for a streamed response.
 */
export const applyOpenAICompatibleChatChunk = (
	state: OpenAICompatibleChatStreamState,
	chunk: OpenAICompatibleChatChunk | null | undefined,
	options?: { reasoningFieldNames?: readonly (string | undefined)[], toolCallIdFactory?: () => string },
): OpenAICompatibleChatStreamUpdate => {
	const update: OpenAICompatibleChatStreamUpdate = {
		textChanged: false,
		reasoningChanged: false,
		toolCallsChanged: false,
		finished: false,
		restarted: false,
	}
	if (!chunk) return update

	// usage can arrive alone, on a chunk whose `choices` array is empty
	if (chunk.usage) {
		state.usage = openAICompatibleUsageToLLMUsage(chunk.usage)
	}

	// Track the completion id. We intentionally do not wipe accumulated text when
	// the id changes mid-stream: some relays synthesize a fresh id per frame, and
	// resetting would erase a valid response. Duplicated content from a restarted
	// completion is normalized by the cumulative-frame guard instead.
	if (typeof chunk.id === 'string' && chunk.id) {
		if (state.responseId === undefined) {
			state.responseId = chunk.id
		} else if (state.responseId !== chunk.id) {
			state.responseId = chunk.id
			state.restarts++
			update.restarted = true
		}
		state.messageId = chunk.id
	}

	// The response is already complete — ignore any trailing content frame.
	if (state.finished) return update

	const choice = chunk.choices?.[0]
	if (!choice) return update

	const choiceIndex = typeof choice.index === 'number' ? choice.index : 0
	const delta = choice.delta
	if (delta) {
		const incomingText = textFromOpenAICompatibleContent(delta.content)
		if (incomingText) {
			const block = ensureBlock(state, `text:${choiceIndex}`, 'text', choiceIndex)
			if (!block.closed) {
				const added = appendToBlock(block, incomingText)
				block.emittedDelta = true
				state.emittedDeltaByItem.set(block.key, true)
				if (added) {
					state.text += added
					update.textChanged = true
				}
				if (block.sawCumulativeFrame) state.sawCumulativeTextFrame = true
			}
		}

		const reasoningFieldNames: (string | undefined)[] = [
			...(options?.reasoningFieldNames ?? []),
			'reasoning_content',
			'reasoning',
		]
		for (const fieldName of reasoningFieldNames) {
			if (!fieldName) continue
			const rawReasoning = (delta as Record<string, unknown>)[fieldName]
			if (typeof rawReasoning !== 'string' || !rawReasoning) continue
			const block = ensureBlock(state, `reasoning:${choiceIndex}`, 'reasoning', choiceIndex)
			if (block.closed) break
			const added = appendToBlock(block, rawReasoning)
			block.emittedDelta = true
			state.emittedDeltaByItem.set(block.key, true)
			if (added) {
				state.reasoning += added
				update.reasoningChanged = true
			}
			if (block.sawCumulativeFrame) state.sawCumulativeReasoningFrame = true
			break
		}

		for (const toolDelta of delta.tool_calls ?? []) {
			const block = toolBlockOf(state, toolDelta.index ?? 0, toolDelta.id || undefined)
			if (block.closed) {
				// Late delta for a call that already closed — drop it (first close wins).
				continue
			}
			let changed = false
			const incomingName = toolDelta.function?.name ?? ''
			if (incomingName) {
				const merged = mergeOpenAICompatibleToolName(block.name ?? '', incomingName)
				if (merged !== (block.name ?? '')) {
					block.name = merged
					changed = true
				}
			}
			if (!block.id) {
				const generated = options?.toolCallIdFactory ? options.toolCallIdFactory() : ''
				if (generated) {
					block.id = generated
					changed = true
				}
			}
			if (toolDelta.function?.arguments) {
				block.text += toolDelta.function.arguments
				block.emittedDelta = true
				state.emittedDeltaByItem.set(block.key, true)
				changed = true
			}
			if (changed && block.entry) {
				block.entry.name = block.name ?? ''
				block.entry.id = block.id ?? ''
				block.entry.arguments = block.text
				update.toolCallsChanged = true
			}
		}
	}

	if (choice.finish_reason) {
		closeAllBlocks(state)
		state.finished = true
		update.finished = true
	}

	return update
}
