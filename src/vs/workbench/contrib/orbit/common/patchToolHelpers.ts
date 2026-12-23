/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { EditFailure } from './editGuard.js';

/**
 * Pure helpers for the `ApplyPatch` tool: several exact-text edits to ONE file, validated
 * and applied against a single in-memory snapshot so the write is all-or-nothing.
 *
 * Kept free of workbench/DI dependencies so the matching rules are unit-testable.
 */

export type PatchEdit = {
	oldString: string;
	newString: string;
	replaceAll: boolean;
};

/** Upper bound on edits per call — keeps a single patch reviewable and bounded. */
export const PATCH_MAX_EDITS = 100;

/** Reject a patch if the editor model changed after the file snapshot was read. */
export const assertPatchSnapshotVersion = (expectedVersion: number, currentVersion: number): void => {
	if (expectedVersion !== currentVersion) {
		throw new EditFailure('snapshot', 'The file changed after its snapshot was read. Refresh the affected lines before retrying. Nothing written.');
	}
};

const asString = (value: unknown): string | null => (typeof value === 'string' ? value : null);

const countOccurrences = (haystack: string, needle: string): number[] => {
	const indices: number[] = [];
	let from = 0;
	while (from <= haystack.length) {
		const idx = haystack.indexOf(needle, from);
		if (idx === -1) break;
		indices.push(idx);
		from = idx + needle.length;
	}
	return indices;
};

/**
 * Normalizes the raw `edits` parameter (a JSON array string from XML tool calls, or a real
 * array from native tool calling) into validated edits.
 */
export const normalizePatchEdits = (raw: unknown): PatchEdit[] => {
	let parsed: unknown = raw;
	if (typeof raw === 'string') {
		const trimmed = raw.trim();
		if (!trimmed) throw new Error('ApplyPatch: edits must not be empty.');
		try {
			parsed = JSON.parse(trimmed);
		} catch (e) {
			throw new Error(`ApplyPatch: edits must be a JSON array of { old_string, new_string } objects. ${e instanceof Error ? e.message : String(e)}`);
		}
	}
	if (!Array.isArray(parsed)) {
		throw new Error('ApplyPatch: edits must be a JSON array of { old_string, new_string } objects.');
	}
	if (parsed.length === 0) {
		throw new Error('ApplyPatch: edits must contain at least one edit.');
	}
	if (parsed.length > PATCH_MAX_EDITS) {
		throw new Error(`ApplyPatch: too many edits in one call (${parsed.length}); the limit is ${PATCH_MAX_EDITS}. Split the change into several calls that each follow the same plan.`);
	}

	const edits: PatchEdit[] = parsed.map((entry, index) => {
		const label = `edit ${index + 1} of ${parsed.length}`;
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
			throw new Error(`ApplyPatch: ${label} must be an object with old_string and new_string.`);
		}
		const record = entry as Record<string, unknown>;
		const oldString = asString(record.old_string) ?? asString(record.oldString);
		const newString = asString(record.new_string) ?? asString(record.newString);
		if (oldString === null) throw new Error(`ApplyPatch: ${label} is missing a string old_string.`);
		if (newString === null) throw new Error(`ApplyPatch: ${label} is missing a string new_string.`);
		if (oldString.length === 0) throw new Error(`ApplyPatch: ${label} has an empty old_string.`);
		if (oldString === newString) throw new Error(`ApplyPatch: ${label} has identical old_string and new_string — nothing to change.`);
		const replaceAll = record.replace_all === true || record.replaceAll === true;
		return { oldString, newString, replaceAll };
	});

	// Two edits with the same anchor are almost always a mistake: one of them is stale, and
	// applying them in sequence would silently target text produced by the other.
	const seen = new Map<string, number>();
	edits.forEach((edit, index) => {
		const previous = seen.get(edit.oldString);
		if (previous !== undefined && !edit.replaceAll) {
			throw new Error(`ApplyPatch: edits ${previous + 1} and ${index + 1} share the same old_string. Combine them into one edit or use different anchors.`);
		}
		if (previous === undefined) seen.set(edit.oldString, index);
	});

	return edits;
};

/** True when the file uses one uniform line ending that must be restored after matching. */
const detectUniformEol = (content: string): '\r\n' | '\n' | null => {
	const hasCrlf = content.includes('\r\n');
	const withoutCrlf = content.replace(/\r\n/g, '');
	const hasBareLf = withoutCrlf.includes('\n');
	if (hasCrlf && !hasBareLf) return '\r\n';
	if (!hasCrlf) return '\n';
	return null; // mixed endings: match exactly, never rewrite the whole file's EOLs
};

const toLf = (text: string) => text.replace(/\r\n/g, '\n');

/**
 * Applies every edit to `content` in order against the evolving snapshot. Any failure aborts
 * with a diagnostic and no partial result, so the caller can refuse to write the file.
 */
export const applyPatchToContent = (content: string, edits: PatchEdit[]): { content: string; appliedEdits: number } => {
	const uniformEol = detectUniformEol(content);
	const normalize = uniformEol === '\r\n';
	let working = normalize ? toLf(content) : content;

	edits.forEach((edit, index) => {
		const label = `edit ${index + 1} of ${edits.length}`;
		const oldString = normalize ? toLf(edit.oldString) : edit.oldString;
		const newString = normalize ? toLf(edit.newString) : edit.newString;
		const occurrences = countOccurrences(working, oldString);

		if (occurrences.length === 0) {
			throw new Error(`ApplyPatch: ${label} — old_string was not found in the current file. The file changed since you read it, or the snippet does not match exactly (indentation, comments, or line endings). Check the target lines and retry once with the current anchor.`);
		}
		if (occurrences.length > 1 && !edit.replaceAll) {
			throw new Error(`ApplyPatch: ${label} — old_string matches ${occurrences.length} locations, so the edit is ambiguous. Add more surrounding context to make it unique, or set replace_all: true for that edit. No changes were written.`);
		}

		if (edit.replaceAll) {
			working = working.split(oldString).join(newString);
		} else {
			const at = occurrences[0];
			working = working.slice(0, at) + newString + working.slice(at + oldString.length);
		}
	});

	const finalContent = normalize ? working.replace(/\n/g, '\r\n') : working;
	if (finalContent === content) {
		throw new Error('ApplyPatch: the edits produced no change to the file.');
	}
	return { content: finalContent, appliedEdits: edits.length };
};

/** Exact unique-match offsets in the editor's actual EOL representation. */
export const replacementOffsets = (content: string, oldString: string, eol: string, replaceAll: boolean): { offsets: number[]; length: number } => {
	if (!oldString) throw new Error('StrReplace: old_string must not be empty.')
	const anchor = oldString.replace(/\r?\n/g, eol)
	const offsets = countOccurrences(content, anchor)
	if (offsets.length === 0) throw new Error('StrReplace: old_string not found. Re-read the target lines before retrying.')
	if (!replaceAll && offsets.length > 1) throw new Error('StrReplace: old_string is not unique. Include adjacent context.')
	return { offsets: offsets.reverse(), length: anchor.length }
}
