/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { FileAccess } from '../../../../base/common/network.js';
import { ITreeSitterImporter, ITreeSitterParserService } from '../../../../editor/common/services/treeSitterParserService.js';
import { getModuleLocation } from '../../../../editor/common/services/treeSitter/treeSitterLanguages.js';
import { IEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { checkCandidate, jsonDiagnostics } from '../common/editGuard.js';
import type { LintErrorItem } from '../common/toolsServiceTypes.js';

const grammars = new Map([
	['typescript', 'typescript'], ['typescriptreact', 'tsx'], ['javascript', 'javascript'],
	['javascriptreact', 'javascript'], ['python', 'python'], ['rust', 'rust'], ['go', 'go'],
	['css', 'css'], ['java', 'java'], ['cpp', 'cpp'], ['csharp', 'c-sharp'], ['ruby', 'ruby'],
]);

/** Load only bundled grammars. Editor highlighting can be disabled for the language. */
export class EditSyntaxService {
	private readonly languages = new Map<string, ReturnType<ITreeSitterParserService['getLanguage']>>();
	private initialized?: Promise<void>;

	constructor(
		@ITreeSitterImporter private readonly importer: ITreeSitterImporter,
		@ITreeSitterParserService private readonly parsers: ITreeSitterParserService,
		@IEnvironmentService private readonly environment: IEnvironmentService,
		@IFileService private readonly files: IFileService,
	) { }

	private async load(id: string, grammar: string) {
		const registered = await this.parsers.getLanguage(id);
		if (registered) return registered;
		const base = getModuleLocation(this.environment);
		const Parser = await this.importer.getParserClass();
		this.initialized ??= Parser.init({ locateFile: () => FileAccess.asBrowserUri(`${base}/tree-sitter.wasm`).toString(true) });
		await this.initialized;
		const Language = await this.importer.getLanguageClass();
		const bytes = await this.files.readFile(FileAccess.asFileUri(`${base}/tree-sitter-${grammar}.wasm`));
		return Language.load(bytes.value.buffer);
	}

	async preflight(id: string, before: string, candidate: string) {
		// Avoid blocking the renderer on generated or extremely large files.
		if (Math.max(before.length, candidate.length) > 1_000_000) return;
		if (id === 'json' || id === 'jsonc') {
			checkCandidate(jsonDiagnostics(before, id === 'jsonc'), jsonDiagnostics(candidate, id === 'jsonc'), candidate);
			return;
		}
		const grammar = grammars.get(id);
		if (!grammar) return;
		let diagnostics: [LintErrorItem[], LintErrorItem[]];
		try {
			if (!this.languages.has(id)) this.languages.set(id, this.load(id, grammar));
			const language = await this.languages.get(id);
			if (!language) return;
			const Parser = await this.importer.getParserClass();
			const parser = new Parser();
			try {
				parser.setLanguage(language);
				const inspect = (text: string) => {
					const tree = parser.parse(text);
					if (!tree) throw new Error('No parse tree');
					try {
						const issues: LintErrorItem[] = [];
						const stack = [tree.rootNode];
						while (stack.length && issues.length < 32) {
							const node = stack.pop()!;
							if (node.isError || node.isMissing) {
								issues.push({ code: node.type, message: node.isMissing ? 'Missing ' + node.type : 'Unexpected syntax',
									startLineNumber: node.startPosition.row + 1, endLineNumber: node.endPosition.row + 1 });
							} else if (node.hasError) {
								for (let i = node.childCount - 1; i >= 0; i--) {
									const child = node.child(i);
									if (child?.hasError || child?.isMissing) stack.push(child);
								}
							}
						}
						return issues;
					} finally { tree.delete(); }
				};
				const after = inspect(candidate);
				if (!after.length) return;
				diagnostics = [inspect(before), after];
			} finally { parser.delete(); }
		} catch {
			// Missing WASM or unsupported grammar: the caller still checks post-save markers.
			return;
		}
		checkCandidate(...diagnostics, candidate);
	}
}
