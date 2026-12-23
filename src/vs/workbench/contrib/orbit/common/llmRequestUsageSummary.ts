/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import type { LLMUsage } from './sendLLMMessageTypes.js'

/** Local diagnostics only. Never store prompts, raw provider responses, URLs or tool arguments. */
export type LLMRequestDetail = {
	requestId: string
	taskId?: number
	turnSequence?: number
	requestNumber: number
	attempt: number
	provider: string
	model: string
	effort?: string
	endpoint: 'responses' | 'messages' | 'chat-completions'
	compaction: boolean
	startedAt: number
	status: 'running' | 'completed' | 'failed' | 'aborted'
	durationMs?: number
	firstTokenWaitMs?: number
	inputTokens?: number
	uncachedInputTokens?: number
	cacheReadTokens?: number
	cacheWriteTokens?: number
	outputTokens?: number
	toolCallCount?: number
	estimatedCostUsd?: number
	cacheDiagnostics?: LLMUsage['cacheDiagnostics']
}

export type LLMToolExecution = {
	toolName: string
	durationMs: number
	resultChars: number
	classification: 'read-only' | 'mutating' | 'unknown'
	failed: boolean
	lintErrorCount?: number
}

export type LLMRequestUsageSummary = {
	requestCount: number
	requestDetails: LLMRequestDetail[]
	uncachedInputTokens: number
	uncachedInputRequestCount: number
	lintErrorCount: number
	completedRequestCount: number
	failedRequestCount: number
	abortedRequestCount: number
	retryCount: number
	compactionRequestCount: number
	inputTokens: number
	estimatedCostUsd: number
	estimatedCostRequestCount: number
	inputTokenRequestCount: number
	cacheReadTokens: number
	cacheReadTokenRequestCount: number
	cacheWriteTokens: number
	cacheWriteTokenRequestCount: number
	outputTokens: number
	outputTokenRequestCount: number
	toolCallCount: number
	toolErrorCount: number
	toolExecutionDurationMs: number
	toolResultChars: number
	readOnlyToolExecutionCount: number
	mutatingToolExecutionCount: number
	toolExecutionByName: Record<string, { callCount: number; errorCount: number; durationMs: number; resultChars: number; readOnlyCallCount: number; mutatingCallCount: number; unknownCallCount: number }>
	requestDurationMs: number
	firstTokenWaitMs: number
	firstTokenCount: number
}

export const emptyLLMRequestUsageSummary = (): LLMRequestUsageSummary => ({
	requestCount: 0,
	requestDetails: [],
	uncachedInputTokens: 0,
	uncachedInputRequestCount: 0,
	lintErrorCount: 0,
	completedRequestCount: 0,
	failedRequestCount: 0,
	abortedRequestCount: 0,
	retryCount: 0,
	compactionRequestCount: 0,
	inputTokens: 0,
	estimatedCostUsd: 0,
	estimatedCostRequestCount: 0,
	inputTokenRequestCount: 0,
	cacheReadTokens: 0,
	cacheReadTokenRequestCount: 0,
	cacheWriteTokens: 0,
	cacheWriteTokenRequestCount: 0,
	outputTokens: 0,
	outputTokenRequestCount: 0,
	toolCallCount: 0,
	toolErrorCount: 0,
	toolExecutionDurationMs: 0,
	toolResultChars: 0,
	readOnlyToolExecutionCount: 0,
	mutatingToolExecutionCount: 0,
	toolExecutionByName: {},
	requestDurationMs: 0,
	firstTokenWaitMs: 0,
	firstTokenCount: 0,
})

export type ThreadTaskUsage = { taskId: number; usage: LLMRequestUsageSummary }

export function updateThreadTaskUsage(current: ThreadTaskUsage | undefined, taskId: number, update: (usage: LLMRequestUsageSummary) => LLMRequestUsageSummary): ThreadTaskUsage {
	// Late tool or provider callbacks from a superseded turn still count toward the thread.
	if (current && current.taskId > taskId) return current
	const usage = current?.taskId === taskId ? current.usage : emptyLLMRequestUsageSummary()
	return { taskId, usage: update(usage) }
}

export const startLLMRequest = (
	current: LLMRequestUsageSummary,
	opts?: { retry?: boolean; compaction?: boolean; requestId?: string; taskId?: number; turnSequence?: number; startedAt?: number; attempt?: number; modelSelection?: { providerName: string; modelName: string }; effort?: string },
): LLMRequestUsageSummary => {
	const requestCount = current.requestCount + 1
	const attempt = opts?.attempt ?? (opts?.retry ? 2 : 1)
	const provider = opts?.modelSelection?.providerName
	const detail: LLMRequestDetail | undefined = opts?.requestId && opts.modelSelection && provider ? {
		requestId: opts.requestId, taskId: opts.taskId, turnSequence: opts.turnSequence,
		requestNumber: requestCount, attempt, provider, model: opts.modelSelection.modelName, effort: opts.effort,
		endpoint: provider === 'anthropic' ? 'messages' : provider === 'deepseek' ? 'chat-completions' : 'responses',
		compaction: !!opts.compaction, startedAt: opts.startedAt ?? Date.now(), status: 'running',
	} : undefined
	return {
		...current,
		requestCount,
		requestDetails: detail ? [...current.requestDetails, detail].slice(-500) : current.requestDetails,
		retryCount: current.retryCount + (attempt > 1 ? 1 : 0),
		compactionRequestCount: current.compactionRequestCount + (opts?.compaction ? 1 : 0),
	}
}

export const completeLLMRequest = (
	current: LLMRequestUsageSummary,
	opts: { requestId?: string; providerName?: string; cacheDiagnostics?: LLMRequestUsageSummary['requestDetails'][number]['cacheDiagnostics']; costRates?: { input: number; cacheRead?: number; cacheWrite?: number; output: number }; usage?: LLMUsage; durationMs: number; firstTokenWaitMs?: number; toolCallCount?: number },
): LLMRequestUsageSummary => {
	const inputTokens = opts.usage?.promptTokens
	const cachedTokens = opts.usage?.cacheReadTokens
	const outputTokens = opts.usage?.completionTokens
	const isAnthropic = opts.providerName === 'anthropic'
	const uncached = isAnthropic ? inputTokens : inputTokens !== undefined && cachedTokens !== undefined ? Math.max(0, inputTokens - cachedTokens) : undefined
	const totalInput = inputTokens !== undefined && isAnthropic ? inputTokens + (cachedTokens ?? 0) + (opts.usage?.cacheWriteTokens ?? 0) : inputTokens
	const cost = opts.costRates && (opts.costRates.input > 0 || opts.costRates.output > 0) && inputTokens !== undefined && outputTokens !== undefined
		? (((isAnthropic ? inputTokens * opts.costRates.input : Math.max(0, inputTokens - (cachedTokens ?? 0)) * opts.costRates.input)
			+ (cachedTokens ?? 0) * (opts.costRates.cacheRead ?? opts.costRates.input)
			+ (opts.usage?.cacheWriteTokens ?? 0) * (opts.costRates.cacheWrite ?? opts.costRates.input)
			+ outputTokens * opts.costRates.output) / 1_000_000)
		: undefined
	return {
		...current,
		completedRequestCount: current.completedRequestCount + 1,
		requestDetails: opts.requestId ? current.requestDetails.map(r => r.requestId === opts.requestId ? {
			...r, status: 'completed', durationMs: Math.max(0, opts.durationMs), firstTokenWaitMs: opts.firstTokenWaitMs,
			inputTokens: totalInput, uncachedInputTokens: uncached, cacheReadTokens: cachedTokens, cacheWriteTokens: opts.usage?.cacheWriteTokens,
			outputTokens, toolCallCount: opts.toolCallCount, estimatedCostUsd: cost, cacheDiagnostics: opts.cacheDiagnostics,
		} : r) : current.requestDetails,
		inputTokens: current.inputTokens + (totalInput ?? 0),
		uncachedInputTokens: (current.uncachedInputTokens ?? 0) + (uncached ?? 0),
		uncachedInputRequestCount: (current.uncachedInputRequestCount ?? 0) + (uncached === undefined ? 0 : 1),
		estimatedCostUsd: current.estimatedCostUsd + (cost ?? 0),
		estimatedCostRequestCount: current.estimatedCostRequestCount + (cost === undefined ? 0 : 1),
		inputTokenRequestCount: current.inputTokenRequestCount + (opts.usage?.promptTokens === undefined ? 0 : 1),
		cacheReadTokens: current.cacheReadTokens + (opts.usage?.cacheReadTokens ?? 0),
		cacheReadTokenRequestCount: current.cacheReadTokenRequestCount + (opts.usage?.cacheReadTokens === undefined ? 0 : 1),
		cacheWriteTokens: current.cacheWriteTokens + (opts.usage?.cacheWriteTokens ?? 0),
		cacheWriteTokenRequestCount: current.cacheWriteTokenRequestCount + (opts.usage?.cacheWriteTokens === undefined ? 0 : 1),
		outputTokens: current.outputTokens + (opts.usage?.completionTokens ?? 0),
		outputTokenRequestCount: current.outputTokenRequestCount + (opts.usage?.completionTokens === undefined ? 0 : 1),
		toolCallCount: current.toolCallCount + (opts.toolCallCount ?? 0),
		requestDurationMs: current.requestDurationMs + Math.max(0, opts.durationMs),
		firstTokenWaitMs: current.firstTokenWaitMs + Math.max(0, opts.firstTokenWaitMs ?? 0),
		firstTokenCount: current.firstTokenCount + (opts.firstTokenWaitMs === undefined ? 0 : 1),
	}
}

export const failLLMRequest = (
	current: LLMRequestUsageSummary,
	durationMs: number,
	aborted = false,
	requestId?: string,
	firstTokenWaitMs?: number,
): LLMRequestUsageSummary => ({
	...current,
	requestDetails: requestId ? current.requestDetails.map(r => r.requestId === requestId ? {
		...r, status: aborted ? 'aborted' : 'failed', durationMs: Math.max(0, durationMs), firstTokenWaitMs,
	} : r) : current.requestDetails,
	firstTokenWaitMs: current.firstTokenWaitMs + Math.max(0, firstTokenWaitMs ?? 0),
	firstTokenCount: current.firstTokenCount + (firstTokenWaitMs === undefined ? 0 : 1),
	failedRequestCount: current.failedRequestCount + (aborted ? 0 : 1),
	abortedRequestCount: current.abortedRequestCount + (aborted ? 1 : 0),
	requestDurationMs: current.requestDurationMs + Math.max(0, durationMs),
})

export const recordLLMToolExecution = (
	current: LLMRequestUsageSummary,
	opts: LLMToolExecution,
): LLMRequestUsageSummary => {
	const toolName = opts.toolName.slice(0, 120) || 'unknown'
	const previous = current.toolExecutionByName[toolName]
	return {
		...current,
		lintErrorCount: (current.lintErrorCount ?? 0) + (opts.lintErrorCount ?? 0),
		toolExecutionDurationMs: current.toolExecutionDurationMs + Math.max(0, opts.durationMs),
		toolResultChars: current.toolResultChars + Math.max(0, opts.resultChars),
		toolErrorCount: current.toolErrorCount + (opts.failed ? 1 : 0),
		readOnlyToolExecutionCount: current.readOnlyToolExecutionCount + (opts.classification === 'read-only' ? 1 : 0),
		mutatingToolExecutionCount: current.mutatingToolExecutionCount + (opts.classification === 'mutating' ? 1 : 0),
		toolExecutionByName: {
			...current.toolExecutionByName,
			[toolName]: {
				callCount: (previous?.callCount ?? 0) + 1,
				errorCount: (previous?.errorCount ?? 0) + (opts.failed ? 1 : 0),
				durationMs: (previous?.durationMs ?? 0) + Math.max(0, opts.durationMs),
				resultChars: (previous?.resultChars ?? 0) + Math.max(0, opts.resultChars),
				readOnlyCallCount: (previous?.readOnlyCallCount ?? 0) + (opts.classification === 'read-only' ? 1 : 0),
				mutatingCallCount: (previous?.mutatingCallCount ?? 0) + (opts.classification === 'mutating' ? 1 : 0),
				unknownCallCount: (previous?.unknownCallCount ?? 0) + (opts.classification === 'unknown' ? 1 : 0),
			},
		},
	}
}
