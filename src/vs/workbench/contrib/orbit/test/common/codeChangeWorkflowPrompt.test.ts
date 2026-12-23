/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { availableTools, builtinTools, chat_systemMessage, chat_modeSystemReminder } from '../../common/prompt/prompts.js';
import { ChatMode } from '../../common/orbitSettingsTypes.js';

const systemPrompt = (chatMode: ChatMode, includeXMLToolDefinitions = true, trackPlanProgress = false) => chat_systemMessage({
	workspaceFolders: ['/workspace'],
	directoryStr: '',
	openedURIs: [],
	activeURI: undefined,
	shellIds: [],
	chatMode,
	mcpTools: undefined,
	includeXMLToolDefinitions,
	enableToolCalling: true,
	toolPolicy: { trackPlanProgress },
});

suite('CodeChangeWorkflowPrompt', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	for (const xml of [true, false]) {
		suite(`agent mode with ${xml ? 'XML' : 'native'} tools`, () => {
			const prompt = systemPrompt('agent', xml);

			test('starts clear local edits once context is sufficient', () => {
				assert.ok(prompt.includes('read the affected code once'));
				assert.ok(prompt.includes('use `StrReplace` for a single small edit'));
				assert.ok(prompt.includes('Skip separate planning'));
				assert.ok(!prompt.includes('Read the complete target file'));
				assert.ok(!prompt.includes('form ONE complete plan'));
			});

			test('batches independent investigation and avoids repeated checks', () => {
				assert.ok(prompt.includes('Batch independent read-only calls'));
				assert.ok(prompt.includes('Run writes and approval-gated operations sequentially'));
				assert.ok(prompt.includes('Do not repeat a read, search or check'));
				assert.ok(prompt.includes('fetch only missing relevant lines'));
				assert.ok(prompt.includes('only when necessary diagnostics are missing or stale'));
				assert.ok(prompt.includes('continue the same shell_id'));
			});

			test('preserves dependency analysis, atomic edits, recovery limits and verification', () => {
				assert.ok(prompt.includes('relevant callers, types and tests'));
				assert.ok(prompt.includes('Resolve dependencies internally before editing'));
				assert.ok(prompt.includes('Prefer one atomic `ApplyPatch`'));
				assert.ok(prompt.includes('Never rely on stale content'));
				assert.ok(prompt.includes('If the same failure recurs, stop and report it'));
				assert.ok(prompt.includes('run focused tests or type checks'));
			});
		});
	}

	suite('mode-specific planning', () => {
		test('normal mode keeps the minimal read-first rule and no edit phases', () => {
			const prompt = systemPrompt('normal');
			assert.ok(prompt.includes('You MUST use the Read tool at least once before editing.'));
			assert.ok(!prompt.includes('Match the workflow to the change'));
			assert.ok(!prompt.includes('<task_management>'));
		});

		test('agent mode completes the request directly without a visible checklist', () => {
			const prompt = systemPrompt('agent');
			const names = (availableTools('agent', undefined) ?? []).map(tool => tool.name);
			assert.ok(prompt.includes('Carry out the user\'s request directly'));
			assert.ok(prompt.includes('Do not start by presenting a step plan'));
			assert.ok(!names.includes('TodoWrite'));
			assert.ok(!names.includes('create_plan'));
		});

		test('only Build can update existing plan steps and never bypasses tool restrictions', () => {
			const policy = { trackPlanProgress: true };
			const tools = availableTools('agent', undefined, policy) ?? [];
			assert.ok(tools.find(t => t.name === 'TodoWrite')?.description.includes('existing steps'));
			assert.ok(!tools.some(t => t.name === 'create_plan'));
			assert.ok(!availableTools('normal', undefined, policy)?.some(t => t.name === 'TodoWrite'));
			assert.ok(!availableTools('plan', undefined, policy)?.some(t => t.name === 'TodoWrite'));
			assert.ok(!availableTools('agent', undefined, { ...policy, disallowedBuiltinTools: ['TodoWrite'] })?.some(t => t.name === 'TodoWrite'));
			for (const xml of [true, false]) {
				assert.ok(!systemPrompt('agent', xml).includes('TodoWrite'));
				assert.ok(systemPrompt('agent', xml, true).includes('Execute the approved plan in order'));
			}
		});

		test('plan mode creates a concise plan and does not expose duplicate todo tracking', () => {
			const prompt = systemPrompt('plan');
			const names = (availableTools('plan', undefined) ?? []).map(tool => tool.name);
			assert.ok(prompt.includes('Use `create_plan` to present a short, ordered list of major tasks in its todos field'));
			assert.ok(chat_modeSystemReminder('plan')?.includes('Do NOT make any file changes'));
			assert.ok(!names.includes('Write'));
			assert.ok(!names.includes('Shell'));
			assert.ok(names.includes('create_plan'));
			assert.ok(!names.includes('TodoWrite'));
		});
	});

	suite('tool descriptions', () => {
		test('Read and edit descriptions allow targeted context and reuse', () => {
			assert.ok(builtinTools.Read.description.includes('truncation notes'));
			assert.ok(builtinTools.Read.description.includes('Skip unrelated pages'));
			assert.ok(builtinTools.StrReplace.description.includes('Prefer StrReplace for a single small edit'));
			assert.ok(builtinTools.ApplyPatch.description.includes('Read all affected regions'));
			assert.ok(builtinTools.read_lint_errors.description.includes('diagnostics are missing or have become stale'));
		});

		test('StrReplace failure recovery avoids snippet guessing and full rewrites', () => {
			const description = builtinTools.StrReplace.description;
			assert.ok(description.includes('Do not keep guessing with progressively smaller snippets'));
			assert.ok(description.includes('Do not rewrite the entire file with Write as an automatic fallback'));
			assert.ok(description.includes('Retry once with a corrected anchor'));
		});

		test('StrReplace points multi-edit work at ApplyPatch', () => {
			assert.ok(builtinTools.StrReplace.description.includes('prefer a single `ApplyPatch` call'));
		});

		test('ApplyPatch documents atomicity and failure behavior', () => {
			const description = builtinTools.ApplyPatch.description;
			assert.ok(description.includes('single atomic operation'));
			assert.ok(description.includes('NOTHING is written'));
			assert.ok(description.includes('use Write to create a new file'));
			assert.ok(description.includes('Do not rewrite the whole file with Write as a fallback'));
		});

		test('Write is limited to new files or intended full rewrites', () => {
			const description = builtinTools.Write.description;
			assert.ok(description.includes('full rewrite'));
			assert.ok(description.includes('Do not use Write because a local edit failed'));
		});
	});
});
