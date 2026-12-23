/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { LRUCache } from '../../../../base/common/map.js';
import { parseTree, type ParseError } from '../../../../base/common/json.js';
import type { LintErrorItem } from './toolsServiceTypes.js';

export class EditFailure extends Error {
	constructor(readonly kind: 'snapshot' | 'anchor' | 'syntax' | 'rollback' | 'conflict', message: string) {
		super(message);
	}
}

export function changedLines(before: string, after: string) {
	const a = before.split('\n');
	const b = after.split('\n');
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let tail = 0;
	while (tail < Math.min(a.length, b.length) - start && a[a.length - tail - 1] === b[b.length - tail - 1]) tail++;
	return { start: start + 1, end: Math.max(start + 1, b.length - tail) };
}

/** Compare multisets: moving an existing error down a few lines is not a new error. */
export function newDiagnostics(before: LintErrorItem[] | null, after: LintErrorItem[] | null) {
	const remaining = new Map<string, number>();
	const key = (item: LintErrorItem) => item.code + '\n' + item.message;
	for (const item of before ?? []) remaining.set(key(item), (remaining.get(key(item)) ?? 0) + 1);
	return (after ?? []).filter(item => {
		const count = remaining.get(key(item)) ?? 0;
		if (!count) return true;
		remaining.set(key(item), count - 1);
		return false;
	});
}

export function jsonDiagnostics(text: string, jsonc: boolean): LintErrorItem[] {
	const errors: ParseError[] = [];
	parseTree(text, errors, { allowTrailingComma: jsonc, disallowComments: !jsonc });
	return errors.slice(0, 32).map(e => {
		const line = text.slice(0, e.offset).split('\n').length;
		return { code: String(e.error), message: 'Invalid JSON syntax', startLineNumber: line, endLineNumber: line };
	});
}

export function syntaxRegression(errors: LintErrorItem[], range: ReturnType<typeof changedLines>) {
	return errors.find(e => e.message.startsWith('(error) ') && e.startLineNumber <= range.end + 1 && e.endLineNumber >= range.start - 1
		&& /\b(syntax error|invalid syntax|parsing error|unexpected (?:token|end|identifier)|unterminated (?:string|comment)|unclosed (?:bracket|delimiter))\b/i.test(e.message));
}

export function verifyFileSnapshot(expected: string, buffer: string, disk: string) {
	if (expected !== buffer || expected !== disk.replace(/^\uFEFF/, '')) {
		throw new EditFailure('snapshot', 'File changed or has unsaved edits. Nothing written. Re-read the current file before retrying.');
	}
}

export function checkCandidate(before: LintErrorItem[], after: LintErrorItem[], candidate: string) {
	const issue = newDiagnostics(before, after)[0];
	if (!issue) return;
	const line = candidate.split('\n')[issue.startLineNumber - 1]?.trim().slice(0, 140) ?? '';
	throw new EditFailure('syntax', `New syntax error at line ${issue.startLineNumber}: ${issue.message.slice(0, 180)}. Nothing written. Candidate: ${line}`);
}

/** Keep independent budgets per user task, file and failure category. */
export class EditRecoveryBudget {
	private readonly attempts = new LRUCache<string, true>(512);

	/** A Read refreshes the snapshot, but cannot reset the correction limit. */
	async run<T>(fileKey: string, taskId: number | undefined, edit: () => Promise<T>): Promise<T> {
		try {
			return await edit();
		} catch (error) {
			if (!(error instanceof EditFailure) || error.kind === 'conflict') throw error;
			const kind = error.kind === 'rollback' ? 'syntax' : error.kind;
			const key = JSON.stringify([fileKey, taskId, kind]);
			if (this.attempts.has(key)) {
				throw new EditFailure('conflict', `Stopped automatic edits after two ${kind} failures for this file. Review the last edit. ${error.message}`);
			}
			this.attempts.set(key, true);
			throw error;
		}
	}
}
