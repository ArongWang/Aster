/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert'
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js'
import { changedLines, checkCandidate, EditFailure, EditRecoveryBudget, jsonDiagnostics, newDiagnostics, syntaxRegression, verifyFileSnapshot } from '../../common/editGuard.js'

suite('EditGuard', () => {
	ensureNoDisposablesAreLeakedInTestSuite()

	test('detects editor or disk changes from the expected snapshot', () => {
		verifyFileSnapshot('same', 'same', 'same')
		for (const [buffer, disk] of [['buffer changed', 'expected'], ['expected', 'disk changed']]) {
			let thrown: unknown
			try { verifyFileSnapshot('expected', buffer, disk) } catch (error) { thrown = error }
			assert.ok(thrown instanceof EditFailure)
		}
	})

	test('accepts valid JSONC and rejects a newly introduced JSON syntax error', () => {
		const before = jsonDiagnostics('{"enabled": true}', false)
		const validJsonc = jsonDiagnostics('{"enabled": true, // allowed\n}', true)
		assert.strictEqual(before.length, 0)
		assert.strictEqual(validJsonc.length, 0)
		assert.throws(() => checkCandidate(before, jsonDiagnostics('{"enabled": }', false), '{"enabled": }'), /New syntax error/)
	})

	test('compares diagnostics as a multiset and locates new syntax around changed lines', () => {
		const existing = { code: 'parse', message: '(error) Parsing error: Unexpected token', startLineNumber: 2, endLineNumber: 2 }
		assert.deepStrictEqual(newDiagnostics([existing], [existing]), [])
		const changed = changedLines('const value = 1\n', 'const value = ;\n')
		const added = { ...existing, startLineNumber: 1, endLineNumber: 1 }
		assert.deepStrictEqual(syntaxRegression([added], changed), added)
	})

	test('allows one correction per task, file and category, including rollbacks', async () => {
		const budget = new EditRecoveryBudget()
		const fail = (kind: EditFailure['kind'], task = 1, file = 'a') =>
			budget.run(file, task, async () => { throw new EditFailure(kind, 'diagnostic') })
		await assert.rejects(fail('anchor'), { kind: 'anchor' })
		await assert.rejects(fail('anchor', 1, 'b'), { kind: 'anchor' })
		await assert.rejects(fail('anchor'), { kind: 'conflict' })
		await assert.rejects(fail('anchor', 2), { kind: 'anchor' })
		await assert.rejects(fail('syntax'), { kind: 'syntax' })
		await assert.rejects(fail('rollback'), { kind: 'conflict' })
		await assert.rejects(fail('conflict'), { kind: 'conflict', message: 'diagnostic' })
		assert.strictEqual(await budget.run('b', 1, async () => 'applied'), 'applied')
	})
})
