/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert'
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js'
import {
	applyOpenAIResponsesEvent,
	createOpenAIResponsesStreamState,
	OpenAIResponsesStreamState,
} from '../../common/openAIResponsesStream.js'

const runEvents = (events: any[], state: OpenAIResponsesStreamState = createOpenAIResponsesStreamState()): OpenAIResponsesStreamState => {
	for (const event of events) {
		applyOpenAIResponsesEvent(state, event)
	}
	return state
}

const messageItem = (id: string, text: string) => ({
	id,
	type: 'message',
	content: [{ type: 'output_text', text }],
})

suite('OpenAI Responses stream assembler', () => {
	ensureNoDisposablesAreLeakedInTestSuite()

	test('assembles plain deltas once, in order', () => {
		const state = runEvents([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.output_item.added', item_id: 'item_1', output_index: 0, item: { id: 'item_1', type: 'message' } },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: '我是 Codex，' },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: '一个基于 GPT-6 的 AI 编程助手。' },
			{ type: 'response.output_text.done', item_id: 'item_1', text: '我是 Codex，一个基于 GPT-6 的 AI 编程助手。' },
			{ type: 'response.completed', response: { id: 'resp_1', usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 } } },
		])
		assert.strictEqual(state.text, '我是 Codex，一个基于 GPT-6 的 AI 编程助手。')
		assert.strictEqual(state.finished, true)
		assert.deepStrictEqual(state.usage, { promptTokens: 3, completionTokens: 4, totalTokens: 7, cacheReadTokens: undefined, responseId: 'resp_1' })
	})

	test('preserves provider-reported Responses cached input usage', () => {
		const state = runEvents([{
			type: 'response.completed',
			response: {
				id: 'resp_cache',
				usage: { input_tokens: 4096, output_tokens: 64, total_tokens: 4160, input_tokens_details: { cached_tokens: 3072 } },
				output: [messageItem('item_cache', 'done')],
			},
		}])
		assert.deepStrictEqual(state.usage, { promptTokens: 4096, completionTokens: 64, totalTokens: 4160, cacheReadTokens: 3072, responseId: 'resp_cache' })
	})

	test('retains Responses cache-comparison diagnostics when returned', () => {
		const state = runEvents([{
			type: 'response.completed',
			response: {
				id: 'resp_diag',
				usage: { input_tokens: 4096, output_tokens: 64, total_tokens: 4160 },
				prompt_cache_diagnostics: {
					type: 'miss',
					reason: 'input_changed',
					comparison_reusable_tokens: 1024,
					cache_missed_tokens: 3072,
				},
				output: [messageItem('item_diag', 'done')],
			},
		}])
		assert.deepStrictEqual(state.usage?.cacheDiagnostics, {
			type: 'miss', reason: 'input_changed', comparisonReusableTokens: 1024, cacheMissedTokens: 3072,
		})
	})

	// Regression for "我是 Codex…我是 Codex…" whole-sentence repetition: the final
	// payload repeats the item text after it was already streamed as deltas.
	test('does not re-append the item text from response.completed', () => {
		const fullText = '我是 Codex，一个基于 GPT-6 的 AI 编程助手。'
		const state = runEvents([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.output_item.added', item_id: 'item_1', item: { id: 'item_1', type: 'message' } },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: fullText },
			{
				type: 'response.completed',
				response: { id: 'resp_1', output: [messageItem('item_1', fullText), messageItem('item_1', fullText)] },
			},
		])
		assert.strictEqual(state.text, fullText)
		assert.strictEqual(state.finished, true)
	})

	test('backfills an item that never streamed a delta exactly once', () => {
		const fullText = 'only in the done event'
		const state = runEvents([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.output_item.added', item_id: 'item_1', item: { id: 'item_1', type: 'message' } },
			{ type: 'response.output_item.done', item: { id: 'item_1', type: 'message', content: [{ type: 'output_text', text: fullText }] } },
			// duplicated done + duplicated completed payload must both be ignored
			{ type: 'response.output_item.done', item: { id: 'item_1', type: 'message', content: [{ type: 'output_text', text: fullText }] } },
			{ type: 'response.completed', response: { id: 'resp_1', output: [messageItem('item_1', fullText)] } },
		])
		assert.strictEqual(state.text, fullText)
	})

	test('ignores every content event after the response finished', () => {
		const state = runEvents([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: 'answer' },
			{ type: 'response.completed', response: { id: 'resp_1', output: [] } },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: 'answer again' },
			{ type: 'response.output_item.done', item: { id: 'item_2', type: 'message', content: [{ type: 'output_text', text: 'late' }] } },
			{ type: 'response.completed', response: { id: 'resp_1', output: [messageItem('item_2', 'late')] } },
		])
		assert.strictEqual(state.text, 'answer')
		assert.strictEqual(state.finished, true)
	})

	test('keeps interleaved items in arrival order without duplicating either one', () => {
		const state = runEvents([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.output_text.delta', item_id: 'item_a', delta: 'A1' },
			{ type: 'response.output_text.delta', item_id: 'item_b', delta: 'B1' },
			{ type: 'response.output_text.delta', item_id: 'item_a', delta: 'A2' },
			{ type: 'response.output_text.delta', item_id: 'item_b', delta: 'B2' },
			{ type: 'response.output_item.done', item: messageItem('item_a', 'A1A2') },
			{ type: 'response.output_item.done', item: messageItem('item_b', 'B1B2') },
			{
				type: 'response.completed',
				response: { id: 'resp_1', output: [messageItem('item_a', 'A1A2'), messageItem('item_b', 'B1B2')] },
			},
		])
		// Deltas are appended in arrival order; the `done` / completed copies add nothing.
		assert.strictEqual(state.text, 'A1B1A2B2')
	})

	// Regression for the reported "我是我是 Cod我是 Codex…" repetition: a gateway that
	// sends the accumulated text on every frame instead of a delta.
	test('flattens cumulative output_text frames', () => {
		const frames = [
			'我是',
			'我是 Codex',
			'我是 Codex，一个',
			'我是 Codex，一个基于 GPT-6 的 AI 编程助手，通过 API 在当前编辑器中与你协作。',
			'我是 Codex，一个基于 GPT-6 的 AI 编程助手，通过 API 在当前编辑器中与你协作。',
		]
		const state = runEvents(frames.map(delta => ({ type: 'response.output_text.delta', item_id: 'item_1', delta })))
		assert.strictEqual(state.text, frames[frames.length - 1])
	})

	test('treats a repeated response.created as a reconnect replay and resets', () => {
		const state = runEvents([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: '我是 Codex，一个' },
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: '我是 Codex，一个基于 GPT-6 的 AI 编程助手。' },
		])
		assert.strictEqual(state.restarts, 1)
		assert.strictEqual(state.text, '我是 Codex，一个基于 GPT-6 的 AI 编程助手。')
	})

	test('does not reset on the normal created → in_progress sequence', () => {
		const state = runEvents([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.in_progress', response: { id: 'resp_1' } },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: 'hello' },
		])
		assert.strictEqual(state.restarts, 0)
		assert.strictEqual(state.text, 'hello')
	})

	test('keeps reasoning in its own channel', () => {
		const state = runEvents([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.reasoning_summary_text.delta', item_id: 'rs_1', delta: 'thinking…' },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: 'answer' },
			{ type: 'response.output_item.done', item: { id: 'rs_1', type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking…' }] } },
		])
		assert.strictEqual(state.text, 'answer')
		assert.strictEqual(state.reasoning, 'thinking…')
	})

	test('accumulates tool arguments per call and latches on close', () => {
		const state = runEvents([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.output_item.added', item: { id: 'fc_1', type: 'function_call', name: 'Read', arguments: '' } },
			{ type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"path"' },
			{ type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: ':"/a"}' },
			{ type: 'response.function_call_arguments.done', item_id: 'fc_1', arguments: '{"path":"/a"}' },
			// late straggler after close is dropped
			{ type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"path":"/a"}{"path":"/b"}' },
		])
		assert.strictEqual(state.toolCalls.length, 1)
		assert.strictEqual(state.toolCalls[0].name, 'Read')
		assert.strictEqual(state.toolCalls[0].args, '{"path":"/a"}')
	})

	test('drops text deltas that arrive after the item was closed', () => {
		const state = runEvents([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: 'answer' },
			{ type: 'response.output_text.done', item_id: 'item_1', text: 'answer' },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: 'answer' },
		])
		assert.strictEqual(state.text, 'answer')
	})

	test('records stream errors as terminal without losing assembled text', () => {
		const state = runEvents([
			{ type: 'response.created', response: { id: 'resp_1' } },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: 'partial answer' },
			{ type: 'response.failed', response: { error: { message: 'boom' } } },
			{ type: 'response.output_text.delta', item_id: 'item_1', delta: 'ignored' },
		])
		assert.strictEqual(state.text, 'partial answer')
		assert.strictEqual(state.errorMessage, 'boom')
		assert.strictEqual(state.finished, true)
	})
})
