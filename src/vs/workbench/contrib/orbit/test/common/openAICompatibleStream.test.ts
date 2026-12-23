/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert'
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js'
import {
	appendOpenAICompatibleStreamFrame,
	applyOpenAICompatibleChatChunk,
	createOpenAICompatibleChatStreamState,
	createOpenAICompatibleStreamAccumulator,
	mergeOpenAICompatibleToolName,
	textFromOpenAICompatibleContent,
} from '../../common/openAICompatibleStream.js'

suite('OpenAI-compatible stream normalization', () => {
	ensureNoDisposablesAreLeakedInTestSuite()

	test('preserves repeated standalone deltas', () => {
		const state = createOpenAICompatibleStreamAccumulator()
		appendOpenAICompatibleStreamFrame(state, 'ha')
		appendOpenAICompatibleStreamFrame(state, 'ha')
		assert.strictEqual(state.value, 'haha')
		assert.strictEqual(state.sawCumulativeFrame, false)
	})

	test('normalizes cumulative frames without repeating the prefix', () => {
		const state = createOpenAICompatibleStreamAccumulator()
		appendOpenAICompatibleStreamFrame(state, 'I do')
		appendOpenAICompatibleStreamFrame(state, 'I do not currently')
		appendOpenAICompatibleStreamFrame(state, 'I do not currently have access')
		appendOpenAICompatibleStreamFrame(state, 'I do not currently have access')
		assert.strictEqual(state.value, 'I do not currently have access')
		assert.strictEqual(state.sawCumulativeFrame, true)
	})

	test('accepts OpenAI content-part arrays', () => {
		assert.strictEqual(textFromOpenAICompatibleContent([
			{ type: 'text', text: 'hello' },
			{ type: 'text', text: ' world' },
		]), 'hello world')
	})

	test('does not duplicate repeated tool names', () => {
		assert.strictEqual(mergeOpenAICompatibleToolName('', 'Read'), 'Read')
		assert.strictEqual(mergeOpenAICompatibleToolName('Read', 'Read'), 'Read')
		assert.strictEqual(mergeOpenAICompatibleToolName('Rea', 'Read'), 'Read')
	})
})

suite('OpenAI-compatible chat chunk consumption', () => {
	ensureNoDisposablesAreLeakedInTestSuite()

	test('appends plain deltas once, in order', () => {
		const state = createOpenAICompatibleChatStreamState()
		for (const piece of ['我是 ', 'OpenAI ', '的 AI 助手']) {
			applyOpenAICompatibleChatChunk(state, { choices: [{ delta: { content: piece } }] })
		}
		assert.strictEqual(state.text, '我是 OpenAI 的 AI 助手')
		assert.strictEqual(state.sawCumulativeTextFrame, false)
	})

	// Regression for "我是我是 Open我是 OpenAI 的 AI我作为 OpenAI 的 AI 助手…":
	// a gateway that streams the complete accumulated text on every frame must
	// not make our client repeat each growing prefix.
	test('flattens cumulative full-text frames instead of repeating prefixes', () => {
		const state = createOpenAICompatibleChatStreamState()
		const frames = [
			'我是 OpenAI 的 AI 助手',
			'我是 OpenAI 的 AI 助手，通过 API 提供服务。',
			'我是 OpenAI 的 AI 助手，通过 API 提供服务。当前环境没有提供可验证的具体模型名称。',
			'我是 OpenAI 的 AI 助手，通过 API 提供服务。当前环境没有提供可验证的具体模型名称。',
		]
		for (const frame of frames) {
			applyOpenAICompatibleChatChunk(state, { choices: [{ delta: { content: frame } }] })
		}
		assert.strictEqual(state.text, frames[frames.length - 1])
		assert.strictEqual(state.sawCumulativeTextFrame, true)
	})

	test('ignores content that arrives after finish_reason', () => {
		const state = createOpenAICompatibleChatStreamState()
		applyOpenAICompatibleChatChunk(state, { choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] })
		assert.strictEqual(state.text, 'answer')
		assert.strictEqual(state.finished, true)

		// A trailing frame repeating the body — or a stray full message frame —
		// must not be appended a second time.
		const update = applyOpenAICompatibleChatChunk(state, {
			choices: [{ delta: { content: 'answer' }, message: { content: 'answer' }, finish_reason: null }],
		})
		assert.strictEqual(state.text, 'answer')
		assert.strictEqual(update.textChanged, false)
	})

	test('never reads choices[0].message.content during a stream', () => {
		const state = createOpenAICompatibleChatStreamState()
		applyOpenAICompatibleChatChunk(state, {
			choices: [{ delta: { content: 'partial' } }],
		})
		applyOpenAICompatibleChatChunk(state, {
			choices: [{ message: { content: 'partial and more' } }],
		})
		assert.strictEqual(state.text, 'partial')
	})

	test('captures usage and skips usage-only / empty-choice frames', () => {
		const state = createOpenAICompatibleChatStreamState()
		const update = applyOpenAICompatibleChatChunk(state, {
			choices: [],
			usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, prompt_tokens_details: { cached_tokens: 2 } },
		})
		assert.strictEqual(update.textChanged, false)
		assert.deepStrictEqual(state.usage, { promptTokens: 10, completionTokens: 4, totalTokens: 14, cacheReadTokens: 2 })
		assert.strictEqual(state.text, '')

		// a chunk without any choice (heartbeat) changes nothing
		const heartbeat = applyOpenAICompatibleChatChunk(state, { choices: [] })
		assert.deepStrictEqual(heartbeat, {
			textChanged: false,
			reasoningChanged: false,
			toolCallsChanged: false,
			finished: false,
			restarted: false,
		})
	})

	test('reads DeepSeek cache usage from the documented hit-token field as a fallback', () => {
		const state = createOpenAICompatibleChatStreamState()
		applyOpenAICompatibleChatChunk(state, {
			choices: [],
			usage: {
				prompt_tokens: 32,
				completion_tokens: 4,
				total_tokens: 36,
				prompt_cache_hit_tokens: 24,
				prompt_cache_miss_tokens: 8,
			},
		})
		assert.strictEqual(state.usage?.cacheReadTokens, 24)

		const nestedUsage = createOpenAICompatibleChatStreamState()
		applyOpenAICompatibleChatChunk(nestedUsage, {
			choices: [],
			usage: {
				prompt_tokens: 32,
				completion_tokens: 4,
				total_tokens: 36,
				prompt_tokens_details: { cached_tokens: 24 },
				prompt_cache_hit_tokens: 24,
				prompt_cache_miss_tokens: 8,
			},
		})
		assert.strictEqual(nestedUsage.usage?.cacheReadTokens, 24)
	})

	test('keeps reasoning out of the body text', () => {
		const state = createOpenAICompatibleChatStreamState()
		applyOpenAICompatibleChatChunk(state, { choices: [{ delta: { reasoning_content: 'thinking…' } }] })
		applyOpenAICompatibleChatChunk(state, { choices: [{ delta: { content: 'answer' } }] })
		applyOpenAICompatibleChatChunk(state, { choices: [{ delta: { reasoning: ' more' } }] })
		assert.strictEqual(state.text, 'answer')
		assert.strictEqual(state.reasoning, 'thinking… more')
	})

	test('uses the provider-specific reasoning field name', () => {
		const state = createOpenAICompatibleChatStreamState()
		applyOpenAICompatibleChatChunk(
			state,
			{ choices: [{ delta: { thinking_content: 'plan' } as Record<string, unknown> }] },
			{ reasoningFieldNames: ['thinking_content'] },
		)
		assert.strictEqual(state.text, '')
		assert.strictEqual(state.reasoning, 'plan')
	})

	test('accumulates tool_calls per index as raw argument strings', () => {
		const state = createOpenAICompatibleChatStreamState()
		applyOpenAICompatibleChatChunk(state, {
			choices: [{
				delta: {
					tool_calls: [
						{ index: 0, id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"pa' } },
						{ index: 1, id: 'call_2', type: 'function', function: { name: 'Grep', arguments: '{"pa' } },
					],
				},
			}],
		})
		applyOpenAICompatibleChatChunk(state, {
			choices: [{
				delta: {
					tool_calls: [
						{ index: 0, id: 'call_1', type: 'function', function: { arguments: 'th":"/a"}' } },
						{ index: 1, id: 'call_2', type: 'function', function: { arguments: 'ttern":"x"}' } },
					],
				},
			}],
		})
		assert.strictEqual(state.toolCalls.length, 2)
		assert.deepStrictEqual(state.toolCalls[0], { name: 'Read', id: 'call_1', arguments: '{"path":"/a"}' })
		assert.deepStrictEqual(state.toolCalls[1], { name: 'Grep', id: 'call_2', arguments: '{"pattern":"x"}' })
	})

	test('tracks the completion id without wiping text on a mid-stream change', () => {
		const state = createOpenAICompatibleChatStreamState()
		applyOpenAICompatibleChatChunk(state, { id: 'chatcmpl-a', choices: [{ delta: { content: 'hello ' } }] })
		const update = applyOpenAICompatibleChatChunk(state, { id: 'chatcmpl-b', choices: [{ delta: { content: 'world' } }] })
		assert.strictEqual(update.restarted, true)
		assert.strictEqual(state.restarts, 1)
		assert.strictEqual(state.text, 'hello world')
	})

	// Acceptance test from the Codex translation spec: cumulative frames + an
	// overlapping "done" frame that re-sends the full text + a late delta after
	// finish must still produce exactly one clean reply.
	test('produces one clean reply from a dirty Codex-translated stream', () => {
		const state = createOpenAICompatibleChatStreamState()
		const full = '我是 Codex，一个基于 GPT-6 的 AI 编程助手。'
		const frames = [
			{ id: 'chatcmpl-1', choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] },
			{ id: 'resp_1', choices: [{ index: 0, delta: { content: '我是' }, finish_reason: null }] },
			{ id: 'resp_1', choices: [{ index: 0, delta: { content: '我是 Codex' }, finish_reason: null }] },
			{ id: 'resp_1', choices: [{ index: 0, delta: { content: full }, finish_reason: null }] },
			{ id: 'resp_1', choices: [{ index: 0, delta: { content: full }, message: { content: full }, finish_reason: 'stop' }] },
			{ id: 'resp_1', choices: [{ index: 0, delta: { content: full }, finish_reason: null }] },
		]
		for (const frame of frames) applyOpenAICompatibleChatChunk(state, frame)
		assert.strictEqual(state.text, full)
		assert.strictEqual(state.finished, true)
		assert.strictEqual(state.committedText, full)
		assert.strictEqual(state.sawCumulativeTextFrame, true)
	})

	test('assigns a stable generated id when a gateway never sends one', () => {
		const state = createOpenAICompatibleChatStreamState()
		let nextId = 0
		const options = { toolCallIdFactory: () => `call_generated_${++nextId}` }
		applyOpenAICompatibleChatChunk(state, {
			choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'Read', arguments: '{"path"' } }] } }],
		}, options)
		applyOpenAICompatibleChatChunk(state, {
			choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: ':"/a"}' } }] } }],
		}, options)
		assert.strictEqual(state.toolCalls.length, 1)
		assert.strictEqual(state.toolCalls[0].id, 'call_generated_1')
		assert.strictEqual(nextId, 1)
	})

})
