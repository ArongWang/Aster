/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert'
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js'
import {
	completeLLMRequest,
	emptyLLMRequestUsageSummary,
	failLLMRequest,
	recordLLMToolExecution,
	startLLMRequest,
	updateThreadTaskUsage,
} from '../../common/llmRequestUsageSummary.js'

suite('LLM request usage summary', () => {
	ensureNoDisposablesAreLeakedInTestSuite()

	test('aggregates prompt, cached, output, duration, and tool counts without retaining content', () => {
		const started = startLLMRequest(emptyLLMRequestUsageSummary())
		const finished = completeLLMRequest(started, {
			usage: { promptTokens: 81008, cacheReadTokens: 72704, completionTokens: 96, totalTokens: 81104 },
			durationMs: 3801,
			firstTokenWaitMs: 2461,
			toolCallCount: 2,
		})
		assert.deepStrictEqual(finished, {
			requestCount: 1,
			requestDetails: [],
			uncachedInputTokens: 8304,
			uncachedInputRequestCount: 1,
			lintErrorCount: 0,
			completedRequestCount: 1,
			failedRequestCount: 0,
			abortedRequestCount: 0,
			retryCount: 0,
			compactionRequestCount: 0,
			inputTokens: 81008,
			estimatedCostUsd: 0,
			estimatedCostRequestCount: 0,
			inputTokenRequestCount: 1,
			cacheReadTokens: 72704,
			cacheReadTokenRequestCount: 1,
			cacheWriteTokens: 0,
			cacheWriteTokenRequestCount: 0,
			outputTokens: 96,
			outputTokenRequestCount: 1,
			toolCallCount: 2,
			toolErrorCount: 0,
			toolExecutionDurationMs: 0,
			toolResultChars: 0,
			readOnlyToolExecutionCount: 0,
			mutatingToolExecutionCount: 0,
			toolExecutionByName: {},
			requestDurationMs: 3801,
			firstTokenWaitMs: 2461,
			firstTokenCount: 1,
		})
	})

	test('aggregates tool timing, result size, type, and errors without retaining tool content', () => {
		let summary = emptyLLMRequestUsageSummary()
		summary = recordLLMToolExecution(summary, { toolName: 'Read', durationMs: 1200, resultChars: 150, classification: 'read-only', failed: false })
		summary = recordLLMToolExecution(summary, { toolName: 'ApplyPatch', durationMs: 300, resultChars: 42, classification: 'mutating', failed: true })
		assert.strictEqual(summary.toolExecutionDurationMs, 1500)
		assert.strictEqual(summary.toolResultChars, 192)
		assert.strictEqual(summary.readOnlyToolExecutionCount, 1)
		assert.strictEqual(summary.mutatingToolExecutionCount, 1)
		assert.strictEqual(summary.toolErrorCount, 1)
		assert.strictEqual(summary.toolExecutionByName.Read.callCount, 1)
		assert.strictEqual(summary.toolExecutionByName.ApplyPatch.errorCount, 1)
		assert.strictEqual(summary.toolExecutionByName.Read.readOnlyCallCount, 1)
		assert.strictEqual(summary.toolExecutionByName.ApplyPatch.mutatingCallCount, 1)
		assert.strictEqual(summary.failedRequestCount, 0)
	})

	test('keeps absent provider usage distinguishable from reported zero tokens', () => {
		let summary = startLLMRequest(emptyLLMRequestUsageSummary())
		summary = completeLLMRequest(summary, { usage: { promptTokens: 0, completionTokens: 2 }, durationMs: 100 })
		summary = startLLMRequest(summary)
		summary = completeLLMRequest(summary, { durationMs: 100 })
		assert.strictEqual(summary.inputTokens, 0)
		assert.strictEqual(summary.inputTokenRequestCount, 1)
		assert.strictEqual(summary.cacheReadTokenRequestCount, 0)
		assert.strictEqual(summary.outputTokens, 2)
		assert.strictEqual(summary.outputTokenRequestCount, 1)
	})

	test('estimates cost with provider-specific cached-token accounting', () => {
		const started = startLLMRequest(emptyLLMRequestUsageSummary(), {
			requestId: 'anthropic-request',
			modelSelection: { providerName: 'anthropic', modelName: 'model-a' },
		})
		const finished = completeLLMRequest(started, {
			requestId: 'anthropic-request',
			providerName: 'anthropic',
			costRates: { input: 2, cacheRead: 0.2, cacheWrite: 2.5, output: 8 },
			usage: { promptTokens: 100, cacheReadTokens: 20, cacheWriteTokens: 30, completionTokens: 5 },
			durationMs: 200,
		})
		assert.strictEqual(finished.estimatedCostRequestCount, 1)
		assert.strictEqual(finished.estimatedCostUsd, 319 / 1_000_000)
		assert.strictEqual(finished.requestDetails[0].estimatedCostUsd, 319 / 1_000_000)
		assert.strictEqual(finished.requestDetails[0].status, 'completed')
		assert.strictEqual(finished.requestDetails[0].uncachedInputTokens, 100)
		assert.strictEqual(finished.inputTokens, 150)
		assert.strictEqual(finished.uncachedInputTokens, 100)
	})

	test('keeps task and attempt attribution on request details', () => {
		const started = startLLMRequest(emptyLLMRequestUsageSummary(), {
			requestId: 'task-request',
			taskId: 7,
			turnSequence: 22,
			startedAt: 100,
			attempt: 3,
			retry: true,
			modelSelection: { providerName: 'openAICompatible', modelName: 'gpt-test' },
		})
		assert.deepStrictEqual(started.requestDetails[0], {
			requestId: 'task-request',
			taskId: 7,
			turnSequence: 22,
			requestNumber: 1,
			attempt: 3,
			provider: 'openAICompatible',
			model: 'gpt-test',
			effort: undefined,
			endpoint: 'responses',
			compaction: false,
			startedAt: 100,
			status: 'running',
		})
	})

	test('resumes one task across turns and ignores late updates after a new user task', () => {
		const modelSelection = { providerName: 'deepseek', modelName: 'model' }
		let task = updateThreadTaskUsage(undefined, 1, current => startLLMRequest(current, { requestId: 'a', modelSelection, turnSequence: 1 }))
		task = updateThreadTaskUsage(task, 1, current => failLLMRequest(current, 100, false, 'a', 25))
		task = updateThreadTaskUsage(task, 1, current => startLLMRequest(current, { requestId: 'b', modelSelection, turnSequence: 2, attempt: 3 }))
		task = updateThreadTaskUsage(task, 1, current => completeLLMRequest(current, { requestId: 'b', usage: { promptTokens: 100 }, durationMs: 50 }))
		assert.strictEqual(task.usage.requestCount, 2)
		assert.strictEqual(task.usage.requestDetails[0].status, 'failed')
		assert.strictEqual(task.usage.requestDetails[0].firstTokenWaitMs, 25)
		assert.strictEqual(task.usage.requestDetails[1].endpoint, 'chat-completions')
		assert.strictEqual(task.usage.requestDetails[1].uncachedInputTokens, undefined)
		assert.strictEqual(task.usage.retryCount, 1)
		const next = updateThreadTaskUsage(task, 2, current => startLLMRequest(current))
		assert.strictEqual(next.usage.requestCount, 1)
		assert.strictEqual(updateThreadTaskUsage(next, 1, current => failLLMRequest(current, 25)), next)
	})

	test('counts retries, compaction requests, failures, and aborts separately', () => {
		let summary = startLLMRequest(emptyLLMRequestUsageSummary(), { compaction: true })
		summary = failLLMRequest(summary, 500, true)
		summary = startLLMRequest(summary, { retry: true })
		summary = failLLMRequest(summary, 1000)
		assert.strictEqual(summary.requestCount, 2)
		assert.strictEqual(summary.retryCount, 1)
		assert.strictEqual(summary.compactionRequestCount, 1)
		assert.strictEqual(summary.failedRequestCount, 1)
		assert.strictEqual(summary.abortedRequestCount, 1)
		assert.strictEqual(summary.requestDurationMs, 1500)
	})
})
