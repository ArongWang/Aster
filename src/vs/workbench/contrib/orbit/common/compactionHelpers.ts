/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// Pure helpers for Cursor-style context compaction. Kept free of workbench/DI dependencies so
// the boundary math (the easy-to-get-wrong part) is unit-testable in isolation.

/** Minimal per-message projection the boundary selector needs. */
export interface CompactionMsgInfo {
	/** Number of characters this message contributes to the LLM payload. */
	sendChars: number;
	/** True for 'user' messages — the only safe points to start the kept tail (no orphaned tool_result). */
	isUserBoundary: boolean;
}

export interface CompactionBoundaryParams {
	messages: CompactionMsgInfo[];
	/** Index to start summarizing from (exclusive of anything kept as the verbatim task head). */
	startIdx: number;
	/** Target size (in chars) of the recent transcript to keep verbatim. */
	targetTailChars: number;
	/** Minimum number of messages that must be summarized for compaction to be worthwhile. */
	minRange: number;
	/**
	 * Escape hatch for short-but-huge transcripts: when the messages in [startIdx, boundary)
	 * contribute at least this many characters, summarize them even if there are fewer than
	 * `minRange` of them (a couple of enormous tool results are worth compacting).
	 */
	sizeThresholdChars?: number;
}

export type CompactionEconomics = { estimatedSummaryTokens: number; estimatedSummaryRequestTokens: number; estimatedTokensSavedPerFutureRequest: number; breakEvenRequests: number; worthwhile: boolean }

/** Include the paid summary request before deciding to replace reusable conversation history. */
export function estimateCompactionEconomics(inputTokens: number, predictedOutputTokens: number, expectedFutureRequests: number): CompactionEconomics {
	const input = Math.max(0, Math.ceil(inputTokens))
	const output = Math.max(0, Math.ceil(predictedOutputTokens))
	const saved = Math.max(0, input - output)
	const summaryCost = input + output
	const breakEvenRequests = saved > 0 ? Math.ceil(summaryCost / saved) : Number.POSITIVE_INFINITY
	return { estimatedSummaryTokens: output, estimatedSummaryRequestTokens: summaryCost, estimatedTokensSavedPerFutureRequest: saved, breakEvenRequests, worthwhile: saved > 0 && expectedFutureRequests >= breakEvenRequests }
}

/**
 * Choose the index in `messages` where the kept (verbatim) tail begins. Everything in
 * [startIdx, boundary) gets summarized; [boundary, end) is kept as-is.
 *
 * The boundary is always a user message (or null when none qualifies) so the kept tail never
 * begins with an orphaned tool_result whose tool_use was summarized away.
 *
 * Returns null when compaction isn't worthwhile (no user boundary in the recent region, or the
 * range to summarize is smaller than `minRange`).
 */
export function selectCompactionBoundary({ messages, startIdx, targetTailChars, minRange, sizeThresholdChars }: CompactionBoundaryParams): number | null {
	const n = messages.length
	if (startIdx < 0 || startIdx >= n) return null

	// Walk backward from the end accumulating chars until we've covered ~targetTailChars.
	let acc = 0
	let boundary = n
	for (let i = n - 1; i > startIdx; i--) {
		acc += messages[i].sendChars
		if (acc >= targetTailChars) { boundary = i; break }
	}

	// Snap the boundary forward to the next user message so the kept tail starts cleanly.
	while (boundary < n && !messages[boundary].isUserBoundary) boundary++

	if (boundary >= n) return null            // no user boundary in the recent region
	if (boundary <= startIdx) return null     // nothing to summarize
	const rangeCount = boundary - startIdx
	if (rangeCount < minRange) {
		// A short range is still worth compacting when it carries a lot of text — e.g. a thread
		// with a few very large tool results compacts long before it reaches minRange messages.
		let rangeChars = 0
		for (let i = startIdx; i < boundary; i++) rangeChars += messages[i].sendChars
		const largeEnough = typeof sizeThresholdChars === 'number' && sizeThresholdChars > 0 && rangeChars >= sizeThresholdChars
		if (!largeEnough) return null
	}
	return boundary
}
