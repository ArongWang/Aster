/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	applyPatchToContent,
	assertPatchSnapshotVersion,
	normalizePatchEdits,
	PATCH_MAX_EDITS,
	replacementOffsets,
} from '../../common/patchToolHelpers.js';

const single = (oldString: string, newString: string, replaceAll = false) => ({ oldString, newString, replaceAll });

suite('PatchToolHelpers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('normalizePatchEdits', () => {
		test('accepts a JSON array string (XML tool call form)', () => {
			const edits = normalizePatchEdits(JSON.stringify([{ old_string: 'a', new_string: 'b' }]));
			assert.strictEqual(edits.length, 1);
			assert.strictEqual(edits[0].oldString, 'a');
			assert.strictEqual(edits[0].newString, 'b');
			assert.strictEqual(edits[0].replaceAll, false);
		});

		test('accepts a real array (native tool calling form)', () => {
			const edits = normalizePatchEdits([{ old_string: 'a', new_string: 'b', replace_all: true }]);
			assert.strictEqual(edits[0].replaceAll, true);
		});

		test('rejects empty, malformed and oversized inputs', () => {
			assert.throws(() => normalizePatchEdits('[]'), /at least one edit/);
			assert.throws(() => normalizePatchEdits('not json'), /JSON array/);
			assert.throws(() => normalizePatchEdits({ old: 'a' }), /JSON array/);
			const tooMany = Array.from({ length: PATCH_MAX_EDITS + 1 }, (_, i) => ({ old_string: `a${i}`, new_string: 'b' }));
			assert.throws(() => normalizePatchEdits(tooMany), /too many edits/);
		});

		test('rejects an edit with empty or identical strings', () => {
			assert.throws(() => normalizePatchEdits([{ old_string: '', new_string: 'b' }]), /empty old_string/);
			assert.throws(() => normalizePatchEdits([{ old_string: 'same', new_string: 'same' }]), /identical/);
			assert.throws(() => normalizePatchEdits([{ old_string: 'a' }]), /missing a string new_string/);
		});

		test('rejects two edits anchored on the same text', () => {
			assert.throws(
				() => normalizePatchEdits([{ old_string: 'x', new_string: 'y' }, { old_string: 'x', new_string: 'z' }]),
				/share the same old_string/,
			);
		});
	});

	suite('applyPatchToContent', () => {
		test('maps CRLF StrReplace anchors to actual buffer offsets between adjacent routes', () => {
			const content = 'routeA { title: "A" }\r\nrouteB {\r\n  title: "B"\r\n}\r\n'
			const { offsets, length } = replacementOffsets(content, 'routeB {\n  title: "B"\n}', '\r\n', false)
			assert.strictEqual(content.slice(offsets[0], offsets[0] + length), 'routeB {\r\n  title: "B"\r\n}')
			assert.throws(() => replacementOffsets(content, 'title:', '\r\n', false), /not unique/)
		})

		test('rejects a patch when the editor snapshot version changed', () => {
			assert.doesNotThrow(() => assertPatchSnapshotVersion(7, 7))
			assert.throws(() => assertPatchSnapshotVersion(7, 8), /file changed after its snapshot was read/)
		})

		test('applies several edits to one snapshot in order', () => {
			const content = 'const A = 1\nconst B = 2\nconst C = 3\n';
			const out = applyPatchToContent(content, [
				single('const A = 1', 'const A = 10'),
				single('const C = 3', 'const C = 30'),
			]);
			assert.strictEqual(out.content, 'const A = 10\nconst B = 2\nconst C = 30\n');
			assert.strictEqual(out.appliedEdits, 2);
		});

		test('a later edit sees the content produced by an earlier edit', () => {
			const content = 'alpha\nbeta\n';
			const out = applyPatchToContent(content, [
				single('alpha', 'alpha\ngamma'),
				single('gamma\nbeta', 'gamma\nbeta\ndelta'),
			]);
			assert.strictEqual(out.content, 'alpha\ngamma\nbeta\ndelta\n');
		});

		test('any failing edit aborts the whole patch with a diagnostic', () => {
			const content = 'one\ntwo\n';
			assert.throws(
				() => applyPatchToContent(content, [single('one', 'ONE'), single('missing', 'x')]),
				/edit 2 of 2 .*not found/,
			);
		});

		test('an ambiguous anchor rejects the patch instead of guessing', () => {
			const content = 'dup\ndup\n';
			assert.throws(() => applyPatchToContent(content, [single('dup', 'x')]), /matches 2 locations/);
		});

		test('replace_all accepts an ambiguous anchor when it is intentional', () => {
			const out = applyPatchToContent('dup\ndup\n', [single('dup', 'x', true)]);
			assert.strictEqual(out.content, 'x\nx\n');
		});

		test('insertions and deletions preserve surrounding lines', () => {
			const content = 'a\nb\nc\n';
			const inserted = applyPatchToContent(content, [single('b\n', 'b\ninserted\n')]);
			assert.strictEqual(inserted.content, 'a\nb\ninserted\nc\n');
			const deleted = applyPatchToContent(content, [single('b\n', '')]);
			assert.strictEqual(deleted.content, 'a\nc\n');
		});

		test('CRLF files keep CRLF line endings', () => {
			const content = 'one\r\ntwo\r\n';
			const out = applyPatchToContent(content, [single('two', 'TWO')]);
			assert.strictEqual(out.content, 'one\r\nTWO\r\n');
		});

		test('LF edit strings match a CRLF file', () => {
			const content = 'first\r\nsecond\r\n';
			const out = applyPatchToContent(content, [single('first\nsecond', 'first\nsecond\nthird')]);
			assert.strictEqual(out.content, 'first\r\nsecond\r\nthird\r\n');
		});

		test('mixed line endings are matched exactly and not rewritten', () => {
			const content = 'a\nb\r\nc\n';
			const out = applyPatchToContent(content, [single('b', 'B')]);
			assert.strictEqual(out.content, 'a\nB\r\nc\n');
		});

		test('a no-op patch is rejected', () => {
			assert.throws(() => applyPatchToContent('same\n', [single('same', 'same')]), /identical|no change/);
		});
	});
});
