/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert'
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js'
import { openAIResponsesCacheComparisonPayload, openAIResponsesCacheScope, openAIResponsesCacheDiagnosticsSupported, openAIResponsesToolPayloadOf, routeOpenAIResponsesSystemPrompt, routeOpenAIResponsesSystemPrompts, shouldPutOpenAIResponsesInstructionsInInput } from '../../common/openAIResponsesRequest.js'

suite('OpenAI Responses request helpers', () => {
	ensureNoDisposablesAreLeakedInTestSuite()

	test('uses input developer messages for GPT-6.2 and later on the official endpoint', () => {
		assert.strictEqual(shouldPutOpenAIResponsesInstructionsInInput('https://api.openai.com/v1', 'gpt-6.2'), true)
		assert.strictEqual(shouldPutOpenAIResponsesInstructionsInInput('https://api.openai.com/v1', 'gpt-6.3-astra'), true)
		assert.strictEqual(shouldPutOpenAIResponsesInstructionsInInput('https://api.openai.com/v1', 'gpt-7.0-preview'), true)
	})

	test('keeps older models and unverified endpoints on the existing instruction path', () => {
		assert.strictEqual(shouldPutOpenAIResponsesInstructionsInInput('https://api.openai.com/v1', 'gpt-6.1-sol'), false)
		assert.strictEqual(shouldPutOpenAIResponsesInstructionsInInput('https://api.openai.com/v1', 'gpt-5.6'), false)
		assert.strictEqual(shouldPutOpenAIResponsesInstructionsInInput('https://gateway.example/v1', 'gpt-6.3-astra'), false)
		assert.strictEqual(shouldPutOpenAIResponsesInstructionsInInput('http://api.openai.com/v1', 'gpt-6.3-astra'), false)
		assert.strictEqual(shouldPutOpenAIResponsesInstructionsInInput('https://api.openai.com/v1', 'claude-sonnet-5'), false)
	})

	test('gates cache comparisons to the verified OpenAI Responses endpoint and supported models', () => {
		assert.strictEqual(openAIResponsesCacheDiagnosticsSupported('openAICompatible', 'https://api.openai.com/v1', 'gpt-5.6'), true)
		assert.strictEqual(openAIResponsesCacheDiagnosticsSupported('openAICompatible', 'https://api.openai.com/v1', 'gpt-5.5'), false)
		assert.strictEqual(openAIResponsesCacheDiagnosticsSupported('openAICompatible', 'https://gateway.example/v1', 'gpt-6.3-astra'), false)
		assert.strictEqual(openAIResponsesCacheDiagnosticsSupported('ccswitch', 'https://api.openai.com/v1', 'gpt-6.3'), false)
	})

	test('cache scopes distinguish model and reasoning changes without storing an endpoint', () => {
		const base = openAIResponsesCacheScope('openAICompatible', 'gpt-6.3', { effort: 'high' })
		assert.notStrictEqual(base, openAIResponsesCacheScope('openAICompatible', 'gpt-6.4', { effort: 'high' }))
		assert.notStrictEqual(base, openAIResponsesCacheScope('openAICompatible', 'gpt-6.3', { effort: 'xhigh' }))
	})

	test('sends a cache comparison only when a prior response ID is available', () => {
		assert.deepStrictEqual(openAIResponsesCacheComparisonPayload('resp_previous', true), {
			prompt_cache_options: { comparison_response_id: 'resp_previous' },
		})
		assert.deepStrictEqual(openAIResponsesCacheComparisonPayload(undefined, true), {})
		assert.deepStrictEqual(openAIResponsesCacheComparisonPayload('resp_previous', false), {})
	})

	test('routes stable GPT-6.2+ instructions into a developer input message', () => {
		assert.deepStrictEqual(routeOpenAIResponsesSystemPrompt('stable rules', true), {
			developerInputMessage: { role: 'developer', content: [{ type: 'input_text', text: 'stable rules' }] },
		})
		assert.deepStrictEqual(routeOpenAIResponsesSystemPrompt('legacy rules', false), { instructions: 'legacy rules' })
		assert.deepStrictEqual(routeOpenAIResponsesSystemPrompt('', true), {})
	})

	test('combines prompt fragments into one developer prefix', () => {
		assert.deepStrictEqual(routeOpenAIResponsesSystemPrompts(['  stable rules  ', '', 'workspace rules'], true), {
			developerInputMessage: { role: 'developer', content: [{ type: 'input_text', text: 'stable rules\n\nworkspace rules' }] },
		})
	})

	test('allows automatic parallel function calls for OpenAI-style Responses tools', () => {
		const tools = [{ type: 'function', name: 'Read' }]
		assert.deepStrictEqual(openAIResponsesToolPayloadOf(tools, true), { tools, tool_choice: 'auto' })
		assert.strictEqual('parallel_tool_calls' in openAIResponsesToolPayloadOf(tools, true), false)
	})

	test('does not send tools when the model is using XML tool calling', () => {
		assert.deepStrictEqual(openAIResponsesToolPayloadOf([{ name: 'Read' }], false), {})
		assert.deepStrictEqual(openAIResponsesToolPayloadOf([], true), {})
	})
})
