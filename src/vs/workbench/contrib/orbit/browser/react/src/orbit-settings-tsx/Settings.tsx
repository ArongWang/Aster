/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useMemo, useState, useRef } from 'react'
import '../styles.css';
import { ProviderName, providerNames, displayInfoOfProviderName, displayInfoOfFeatureName } from '../../../../common/orbitSettingsTypes.js'
import ErrorBoundary from '../sidebar-tsx/ErrorBoundary.js'
import { VoidButtonBgDarken, VoidCustomDropdownBox, VoidInputBox2, VoidSimpleInputBox, VoidSwitch } from '../util/inputs.js'
import { useAccessor, useIsDark, useSettingsState } from '../util/services.js'
import { X, RefreshCw, Loader2, Check, Asterisk, Plus, Boxes, Cloud, Sparkles, Settings2, Puzzle, LayoutList, BookOpen, Bot, Trash2, Download, Search, Pause, Play, AlertTriangle, Database, ExternalLink, type LucideIcon } from 'lucide-react'
import { listSkills, onSkillsChanged } from '../../../../common/skillRegistry.js'
import type { SkillDefinition } from '../../../../common/orbitSkillTypes.js'
import { listSubAgents, type ResolvedSubAgentDefinition } from '../../../../common/subAgentRegistry.js'
import { URI } from '../../../../../../../base/common/uri.js'
import { ConfigurationTarget } from '../../../../../../../platform/configuration/common/configuration.js';
import { ModelDropdown } from './ModelDropdown.js'
import { ChatMarkdownRender } from '../markdown/ChatMarkdownRender.js'
import { WarningBox } from './WarningBox.js'
import { os } from '../../../../common/helpers/systemInfo.js'
import { IconLoading } from '../sidebar-tsx/SidebarChat.js'
import { ToolApprovalType, toolApprovalTypes } from '../../../../common/toolsServiceTypes.js'
import Severity from '../../../../../../../base/common/severity.js'
import { getModelCapabilities, modelOverrideKeys, ModelOverrides } from '../../../../common/modelCapabilities.js';
import { TransferEditorType, TransferFilesInfo } from '../../../extensionTransferTypes.js';
import { MCPServer } from '../../../../common/mcpServiceTypes.js';
import { MCPScope, IMCPService } from '../../../../common/mcpService.js';
import { useMCPServiceState } from '../util/services.js';
import { consumePendingAsterSettingsTab } from '../../../orbitSettingsNavigation.js';
import { ProvidersSection } from './ProvidersSection.js';
import { SUPPORTED_UI_LOCALES, setActiveUiLocale, t, toUiLocale } from '../../../../common/orbitI18n.js';
import type { SemanticEmbeddingProvider } from '../../../../common/semanticRetrievalTypes.js';

type Tab =
	| 'models'
	| 'providers'
	| 'featureOptions'
	| 'mcp'
	| 'general'
	| 'skills'
	| 'agents'
	| 'all';

const SETTINGS_NAV_ICON = { size: 15, strokeWidth: 1.75 } as const

const SettingsNavIcon = ({ icon: Icon }: { icon: LucideIcon }) => (
	<Icon {...SETTINGS_NAV_ICON} aria-hidden="true" />
)


export const CheckmarkButton = ({ text, className }: { text?: string, className?: string }) => {
	return <div
		className={`flex items-center gap-1.5 w-fit
			${className ? className : `px-2 py-0.5 text-xs text-void-fg-1 bg-void-bg-2 rounded-sm`}
		`}
	>
		<Check className="size-4" />
		{text}
	</div>
}


const AddButton = ({ disabled, text = t('settings.models.add.submit'), ...props }: { disabled?: boolean, text?: React.ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) => {
	return <button
		disabled={disabled}
		className={`bg-void-bg-1 border border-void-border-2 px-3 py-1 text-void-fg-1 rounded-sm ${!disabled ? 'hover:bg-void-bg-2 cursor-pointer' : 'opacity-50 cursor-not-allowed'}`}
		{...props}
	>{text}</button>
}

// ConfirmButton prompts for a second click to confirm an action, cancels if clicking outside
const ConfirmButton = ({ children, onConfirm, className }: { children: React.ReactNode, onConfirm: () => void, className?: string }) => {
	const [confirm, setConfirm] = useState(false);
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!confirm) return;
		const handleClickOutside = (e: MouseEvent) => {
			if (ref.current && !ref.current.contains(e.target as Node)) {
				setConfirm(false);
			}
		};
		document.addEventListener('click', handleClickOutside);
		return () => document.removeEventListener('click', handleClickOutside);
	}, [confirm]);
	return (
		<div ref={ref} className={`inline-block`}>
			<VoidButtonBgDarken className={className} onClick={() => {
				if (!confirm) {
					setConfirm(true);
				} else {
					onConfirm();
					setConfirm(false);
				}
			}}>
				{confirm ? t('settings.general.confirmReset') : children}
			</VoidButtonBgDarken>
		</div>
	);
};

// ---------------- Simplified Model Settings Dialog ------------------

// keys of ModelOverrides we allow the user to override



// This new dialog replaces the verbose UI with a single JSON override box.
const SimpleModelSettingsDialog = ({
	isOpen,
	onClose,
	modelInfo,
}: {
	isOpen: boolean;
	onClose: () => void;
	modelInfo: { modelName: string; providerName: ProviderName; type: 'autodetected' | 'custom' | 'default' } | null;
}) => {
	// Hooks must run unconditionally on every render of this component instance (it's
	// always mounted by the caller with a toggling `isOpen` prop, never remounted) — an
	// early return here before the hooks below caused a hook-count mismatch ("Rendered
	// more hooks than during the previous render") the first time a dialog was opened.
	const { modelName, providerName, type } = modelInfo ?? { modelName: '', providerName: 'deepseek' as ProviderName, type: 'default' as const };
	const accessor = useAccessor()
	const settingsState = useSettingsState()
	const mouseDownInsideModal = useRef(false); // Ref to track mousedown origin
	const settingsStateService = accessor.get('IVoidSettingsService')

	// current overrides and defaults
	const defaultModelCapabilities = getModelCapabilities(providerName, modelName, undefined);
	const currentOverrides = settingsState.overridesOfModel?.[providerName]?.[modelName] ?? undefined;
	const { recognizedModelName, isUnrecognizedModel } = defaultModelCapabilities

	// Create the placeholder with the default values for allowed keys
	const partialDefaults: Partial<ModelOverrides> = {};
	for (const k of modelOverrideKeys) { if (defaultModelCapabilities[k]) partialDefaults[k] = defaultModelCapabilities[k] as any; }
	const placeholder = JSON.stringify(partialDefaults, null, 2);

	const [overrideEnabled, setOverrideEnabled] = useState<boolean>(() => !!currentOverrides);

	const [errorMsg, setErrorMsg] = useState<string | null>(null);

	const textAreaRef = useRef<HTMLTextAreaElement | null>(null)

	// reset when dialog toggles
	useEffect(() => {
		if (!isOpen) return;
		const cur = settingsState.overridesOfModel?.[providerName]?.[modelName];
		setOverrideEnabled(!!cur);
		setErrorMsg(null);
	}, [isOpen, providerName, modelName, settingsState.overridesOfModel, placeholder]);

	if (!isOpen || !modelInfo) return null;

	const onSave = async () => {
		// if disabled override, reset overrides
		if (!overrideEnabled) {
			await settingsStateService.setOverridesOfModel(providerName, modelName, undefined);
			onClose();
			return;
		}

		// enabled overrides
		// parse json
		let parsedInput: Record<string, unknown>

		if (textAreaRef.current?.value) {
			try {
				parsedInput = JSON.parse(textAreaRef.current.value);
			} catch (e) {
				setErrorMsg(t('settings.models.dialog.invalidJson'));
				return;
			}
		} else {
			setErrorMsg(t('settings.models.dialog.invalidJson'));
			return;
		}

		// only keep allowed keys
		const cleaned: Partial<ModelOverrides> = {};
		for (const k of modelOverrideKeys) {
			if (!(k in parsedInput)) continue
			const isEmpty = parsedInput[k] === '' || parsedInput[k] === null || parsedInput[k] === undefined;
			if (!isEmpty) {
				cleaned[k] = parsedInput[k] as any;
			}
		}
		await settingsStateService.setOverridesOfModel(providerName, modelName, cleaned);
		onClose();
	};

	const sourcecodeOverridesLink = `#`

	return (
		<div // Backdrop
			className="fixed inset-0 bg-black/50 flex items-center justify-center z-[9999999]"
			onMouseDown={() => {
				mouseDownInsideModal.current = false;
			}}
			onMouseUp={() => {
				if (!mouseDownInsideModal.current) {
					onClose();
				}
				mouseDownInsideModal.current = false;
			}}
		>
			{/* MODAL */}
			<div
				className="bg-void-bg-1 rounded-md p-4 max-w-xl w-full shadow-xl overflow-y-auto max-h-[90vh]"
				onClick={(e) => e.stopPropagation()} // Keep stopping propagation for normal clicks inside
				onMouseDown={(e) => {
					mouseDownInsideModal.current = true;
					e.stopPropagation();
				}}
			>
				<div className="flex justify-between items-center mb-4">
					<h3 className="text-lg font-medium">
						{t('settings.models.dialog.title', { model: modelName, provider: displayInfoOfProviderName(providerName).title })}
					</h3>
					<button
						onClick={onClose}
						className="text-void-fg-3 hover:text-void-fg-1"
					>
						<X className="size-5" />
					</button>
				</div>

				{/* Display model recognition status */}
				<div className="text-sm text-void-fg-3 mb-4">
					{type === 'default' ? t('settings.models.dialog.packaged', { model: modelName })
						: isUnrecognizedModel
							? t('settings.models.dialog.unrecognized')
							: t('settings.models.dialog.recognized', { model: modelName, recognized: recognizedModelName ?? '' })}
				</div>


				{/* override toggle */}
				<div className="flex items-center gap-2 mb-4">
					<VoidSwitch size='xs' value={overrideEnabled} onChange={setOverrideEnabled} />
					<span className="text-void-fg-3 text-sm">{t('settings.models.dialog.overrideLabel')}</span>
				</div>

				{/* Informational link */}
				{overrideEnabled && <div className="text-sm text-void-fg-3 mb-4">
					<ChatMarkdownRender string={t('settings.models.dialog.sourceHint', { link: sourcecodeOverridesLink })} chatMessageLocation={undefined} />
				</div>}

				<textarea
					key={overrideEnabled + ''}
					ref={textAreaRef}
					className={`w-full min-h-[200px] p-2 rounded-sm border border-void-border-2 bg-void-bg-2 resize-none font-mono text-sm ${!overrideEnabled ? 'text-void-fg-3' : ''}`}
					defaultValue={overrideEnabled && currentOverrides ? JSON.stringify(currentOverrides, null, 2) : placeholder}
					placeholder={placeholder}
					readOnly={!overrideEnabled}
				/>
				{errorMsg && (
					<div className="text-void-fg-3 mt-2 text-sm">{errorMsg}</div>
				)}


				<div className="flex justify-end gap-2 mt-4">
					<VoidButtonBgDarken onClick={onClose} className="px-3 py-1">
						{t('settings.models.dialog.cancel')}
					</VoidButtonBgDarken>
					<VoidButtonBgDarken
						onClick={onSave}
						className="px-3 py-1"
					>
						{t('settings.models.dialog.save')}
					</VoidButtonBgDarken>
				</div>
			</div>
		</div>
	);
};




export const ModelDump = ({ filteredProviders = providerNames, onOpenProviders }: { filteredProviders?: ProviderName[], onOpenProviders: () => void }) => {
	const accessor = useAccessor()
	const settingsStateService = accessor.get('IVoidSettingsService')
	const settingsState = useSettingsState()

	// State to track which model's settings dialog is open
	const [openSettingsModel, setOpenSettingsModel] = useState<{
		modelName: string,
		providerName: ProviderName,
		type: 'autodetected' | 'custom' | 'default'
	} | null>(null);

	// States for add model functionality
	const [isAddModelOpen, setIsAddModelOpen] = useState(false);
	const [showCheckmark, setShowCheckmark] = useState(false);
	const [chosenProvider, setUserChosenProviderName] = useState<ProviderName | null>(null);
	const [modelName, setModelName] = useState<string>('');
	const [errorString, setErrorString] = useState('');

	// Model search
	const [searchQuery, setSearchQuery] = useState('');

	const { settingsOfProvider } = settingsState
	const providersToShow = filteredProviders.filter(name => settingsOfProvider[name]._didFillInProviderSettings)
	const userChosenProviderName = chosenProvider && providersToShow.includes(chosenProvider) ? chosenProvider : null
	const trimmedQuery = searchQuery.trim().toLowerCase()
	const filteredModelDump = providersToShow.flatMap(providerName => {
		const matchesProvider = displayInfoOfProviderName(providerName).title.toLowerCase().includes(trimmedQuery)
		return settingsOfProvider[providerName].models
			.filter(model => matchesProvider || model.modelName.toLowerCase().includes(trimmedQuery))
			.map(model => ({ ...model, providerName }))
	})

	if (providersToShow.length === 0) {
		return <div className='@@settings-model-empty'>
			{t('settings.models.empty.noProvider')}{' '}
			<button type='button' className='@@settings-model-empty-clear' onClick={onOpenProviders}>{t('nav.providers')}</button>
		</div>
	}

	// Add model handler
	const handleAddModel = () => {
		if (!userChosenProviderName) {
			setErrorString(t('settings.models.add.error.noProvider'));
			return;
		}
		if (!modelName) {
			setErrorString(t('settings.models.add.error.noName'));
			return;
		}

		// Check if model already exists
		if (settingsState.settingsOfProvider[userChosenProviderName].models.find(m => m.modelName === modelName)) {
			setErrorString(t('settings.models.add.error.exists'));
			return;
		}

		settingsStateService.addModel(userChosenProviderName, modelName);
		setShowCheckmark(true);
		setTimeout(() => {
			setShowCheckmark(false);
			setIsAddModelOpen(false);
			setUserChosenProviderName(null);
			setModelName('');
		}, 1500);
		setErrorString('');
	};

	return <div className=''>
		{/* Search bar */}
		<div className='@@settings-model-search'>
			<Search size={14} className='@@settings-model-search-icon' />
			<input
				type='text'
				value={searchQuery}
				onChange={e => setSearchQuery(e.target.value)}
				placeholder={t('settings.models.search.placeholder')}
				className='@@settings-model-search-input'
			/>
			{searchQuery && (
				<button
					type='button'
					onClick={() => setSearchQuery('')}
					className='@@settings-model-search-clear'
					data-tooltip-id='void-tooltip'
					data-tooltip-place='top'
					data-tooltip-content={t('settings.models.search.clear')}
				>
					<X size={13} />
				</button>
			)}
		</div>

		{filteredModelDump.length === 0 && trimmedQuery ? (
			<div className='@@settings-model-empty'>
				{t('settings.models.empty', { q: searchQuery.trim() })}{' '}
				<button type='button' className='@@settings-model-empty-clear' onClick={() => setSearchQuery('')}>{t('settings.models.search.clear')}</button>
			</div>
		) : null}

		{filteredModelDump.map((m, i) => {
			const { isHidden, type, modelName, providerName } = m

			const isNewProviderName = (i > 0 ? filteredModelDump[i - 1] : undefined)?.providerName !== providerName

			const providerTitle = displayInfoOfProviderName(providerName).title
			const providerModelCount = settingsOfProvider[providerName].models.length
			const tooltipName = isHidden ? t('settings.models.row.hideFromDropdown') : t('settings.models.row.showInDropdown')


			const detailAboutModel = type === 'autodetected' ?
				<Asterisk size={14} className="inline-block align-text-top text-void-fg-3" data-tooltip-id='void-tooltip' data-tooltip-place='right' data-tooltip-content={t('settings.models.row.detectedLocally')} />
				: type === 'custom' ?
					<Asterisk size={14} className="inline-block align-text-top text-void-fg-3" data-tooltip-id='void-tooltip' data-tooltip-place='right' data-tooltip-content={t('settings.models.row.customModel')} />
					: undefined

			const hasOverrides = !!settingsState.overridesOfModel?.[providerName]?.[modelName]

			return <div key={`${modelName}${providerName}`}
				className={`flex items-center justify-between gap-4 hover:bg-black/10 dark:hover:bg-gray-300/10 py-1 px-3 rounded-sm overflow-hidden cursor-default truncate group
				${isNewProviderName && i > 0 ? '@@settings-model-group-start' : ''}
				`}
			>
				{/* left part is width:full */}
				<div className={`flex flex-grow items-center gap-4 min-w-0`}>
					<span className='w-32 shrink-0 truncate flex items-center gap-1.5'>
						{isNewProviderName ? <>
							{providerTitle}
							<span className='@@settings-model-group-count'>{providerModelCount}</span>
						</> : ''}
					</span>
					<span className='flex-1 truncate'>{modelName}</span>
				</div>

				{/* right part is anything that fits */}
				<div className="flex items-center gap-2 w-fit">

					<div className="w-5 flex items-center justify-center">
						<button
							onClick={() => { setOpenSettingsModel({ modelName, providerName, type }) }}
							data-tooltip-id='void-tooltip'
							data-tooltip-place='right'
							data-tooltip-content={t('settings.models.row.advancedSettings')}
							className={`${hasOverrides ? '' : 'opacity-0 group-hover:opacity-100'} transition-opacity`}
						>
							<Plus size={12} className="text-void-fg-3 opacity-50" />
						</button>
					</div>

					{/* Blue star */}
					{detailAboutModel}


					{/* Switch */}
					<VoidSwitch
						value={!isHidden}
						onChange={() => { settingsStateService.toggleModelHidden(providerName, modelName); }}
						size='sm'

						data-tooltip-id='void-tooltip'
						data-tooltip-place='right'
						data-tooltip-content={tooltipName}
					/>

					{/* X button */}
					<div className={`w-5 flex items-center justify-center`}>
						{type === 'default' || type === 'autodetected' ? null : <button
							onClick={() => { settingsStateService.deleteModel(providerName, modelName); }}
							data-tooltip-id='void-tooltip'
							data-tooltip-place='right'
							data-tooltip-content={t('settings.models.row.delete')}
							className={`${hasOverrides ? '' : 'opacity-0 group-hover:opacity-100'} transition-opacity`}
						>
							<X size={12} className="text-void-fg-3 opacity-50" />
						</button>}
					</div>
				</div>
			</div>
		})}

		{/* Add Model Section */}
		{showCheckmark ? (
			<div className="mt-4">
				<CheckmarkButton text={t('settings.models.add.added')} className="bg-void-bg-2 text-void-fg-1 px-3 py-1 rounded-sm" />
			</div>
		) : isAddModelOpen ? (
			<div className="mt-4">
				<form className="flex items-center gap-2">

					{/* Provider dropdown */}
					<ErrorBoundary>
						<VoidCustomDropdownBox
							options={providersToShow}
							selectedOption={userChosenProviderName}
							onChangeOption={(pn) => setUserChosenProviderName(pn)}
							getOptionDisplayName={(pn) => pn ? displayInfoOfProviderName(pn).title : t('settings.models.add.providerPlaceholder')}
							getOptionDropdownName={(pn) => pn ? displayInfoOfProviderName(pn).title : t('settings.models.add.providerPlaceholder')}
							getOptionsEqual={(a, b) => a === b}
							className="max-w-32 mx-2 w-full resize-none bg-void-bg-1 text-void-fg-1 placeholder:text-void-fg-3 border border-void-border-2 focus:border-void-border-1 py-1 px-2 rounded"
							arrowTouchesText={false}
						/>
					</ErrorBoundary>

					{/* Model name input */}
					<ErrorBoundary>
						<VoidSimpleInputBox
							value={modelName}
							compact={true}
							onChangeValue={setModelName}
							placeholder={t('settings.models.add.modelPlaceholder')}
							className='max-w-32'
						/>
					</ErrorBoundary>

					{/* Add button */}
					<ErrorBoundary>
						<AddButton
							type='button'
							disabled={!modelName || !userChosenProviderName}
							onClick={handleAddModel}
						/>
					</ErrorBoundary>

					{/* X button to cancel */}
					<button
						type="button"
						onClick={() => {
							setIsAddModelOpen(false);
							setErrorString('');
							setModelName('');
							setUserChosenProviderName(null);
						}}
						className='text-void-fg-4'
					>
						<X className='size-4' />
					</button>
				</form>

				{errorString && (
					<div className='text-void-fg-3 truncate whitespace-nowrap mt-1'>
						{errorString}
					</div>
				)}
			</div>
		) : (
			<div
				className="text-void-fg-4 flex flex-nowrap text-nowrap items-center hover:brightness-110 cursor-pointer mt-4"
				onClick={() => setIsAddModelOpen(true)}
			>
				<div className="flex items-center gap-1">
					<Plus size={16} />
					<span>{t('settings.models.add.cta')}</span>
				</div>
			</div>
		)}

		{/* Model Settings Dialog */}
		<SimpleModelSettingsDialog
			isOpen={!!openSettingsModel && providersToShow.includes(openSettingsModel.providerName)}
			onClose={() => setOpenSettingsModel(null)}
			modelInfo={openSettingsModel}
		/>
	</div>
}



const SettingsPageHeader = ({ title, description }: { title: string; description?: React.ReactNode }) => (
	<div className='@@settings-page-header'>
		<h2 className='@@settings-page-title'>{title}</h2>
		{description ? <div className='@@settings-page-desc'>{description}</div> : null}
	</div>
)

export const AIInstructionsBox = () => {
	const accessor = useAccessor()
	const voidSettingsService = accessor.get('IVoidSettingsService')
	const voidSettingsState = useSettingsState()
	return <VoidInputBox2
		className='min-h-[81px] p-3 rounded-sm'
		initValue={voidSettingsState.globalSettings.aiInstructions}
		placeholder={t('settings.general.aiInstructions.placeholder')}
		multiline
		onChangeText={(newText) => {
			voidSettingsService.setGlobalSetting('aiInstructions', newText)
		}}
	/>
}

const FastApplyMethodDropdown = () => {
	const accessor = useAccessor()
	const voidSettingsService = accessor.get('IVoidSettingsService')

	const options = useMemo(() => [true, false], [])

	const onChangeOption = useCallback((newVal: boolean) => {
		voidSettingsService.setGlobalSetting('enableFastApply', newVal)
	}, [voidSettingsService])

	return <VoidCustomDropdownBox
		className='text-xs text-void-fg-3 bg-void-bg-1 border border-void-border-1 rounded p-0.5 px-1'
		options={options}
		selectedOption={voidSettingsService.state.globalSettings.enableFastApply}
		onChangeOption={onChangeOption}
		getOptionDisplayName={(val) => val ? t('settings.features.fastApply.fast') : t('settings.features.fastApply.slow')}
		getOptionDropdownName={(val) => val ? t('settings.features.fastApply.fast') : t('settings.features.fastApply.slow')}
		getOptionDropdownDetail={(val) => val ? t('settings.features.fastApply.fastDetail') : t('settings.features.fastApply.slowDetail')}
		getOptionsEqual={(a, b) => a === b}
	/>

}

const SemanticSearchSettings = () => {
	const accessor = useAccessor()
	const settingsService = accessor.get('IVoidSettingsService')
	const semanticService = accessor.get('ISemanticRetrievalService')
	const dialogService = accessor.get('IDialogService')
	const settings = useSettingsState().globalSettings
	const [status, setStatus] = useState(() => semanticService.getStatus())
	const [deleting, setDeleting] = useState(false)
	useEffect(() => {
		const disposable = semanticService.onDidChangeStatus(setStatus)
		return () => disposable.dispose()
	}, [semanticService])
	const providers = useMemo<SemanticEmbeddingProvider[]>(() => ['ollama', 'openAICompatible'], [])
	const isIndexing = status.state === 'indexing'
	const progress = status.progress === undefined ? undefined : Math.max(0, Math.min(100, status.progress))
	const progressRounded = progress === undefined ? undefined : Math.round(progress)
	const phaseLabel = status.phase === 'loading' ? t('settings.semantic.phase.loadingSaved')
		: status.phase === 'scanning' ? t('settings.semantic.phase.scanning')
			: status.phase === 'saving' ? t('settings.semantic.phase.saving')
				: status.operation === 'incremental' ? t('settings.semantic.phase.updating') : t('settings.semantic.phase.embedding')
	const stateLabel = status.state === 'ready' ? (status.error ? t('settings.semantic.state.readyUpdateFailed') : t('settings.semantic.state.ready'))
		: status.state === 'error' ? t('settings.semantic.state.failed')
			: status.state === 'paused' ? t('settings.semantic.state.paused')
				: status.state === 'empty' ? t('settings.semantic.state.empty')
					: status.state === 'loading' ? t('settings.semantic.state.loading')
						: isIndexing ? phaseLabel : t('settings.semantic.state.disabled')
	const errorGuidance = status.error
		? /context length|context window|too many tokens|input length/i.test(status.error)
			? t('settings.semantic.guidance.context')
			: /401|403|authentication|API key|permission/i.test(status.error)
				? t('settings.semantic.guidance.auth')
				: /404|not found/i.test(status.error)
					? t('settings.semantic.guidance.notFound')
					: /ECONNREFUSED|Failed to fetch|timed? out|network|socket/i.test(status.error)
						? t('settings.semantic.guidance.network')
						: t('settings.semantic.guidance.generic')
		: undefined
	const canDelete = status.indexedChunks > 0 || status.lastIndexedAt !== undefined || status.state === 'paused' || status.state === 'error'

	const deleteIndex = useCallback(async () => {
		const result = await dialogService.confirm({
			type: 'warning',
			message: t('settings.semantic.delete.title'),
			detail: t('settings.semantic.delete.detail'),
			primaryButton: t('settings.semantic.delete.confirm'),
		})
		if (!result.confirmed) return
		setDeleting(true)
		try { await semanticService.deleteIndex() } finally { setDeleting(false) }
	}, [dialogService, semanticService])

	const formatLastIndexed = (timestamp: number) => new Date(timestamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

	return <>
		<SettingsCell
			label={t('settings.semantic.search.label')}
			description={t('settings.semantic.search.description')}
			showDivider
		>
			<VoidSwitch size='xs' value={settings.semanticSearchEnabled} onChange={value => settingsService.setGlobalSetting('semanticSearchEnabled', value)} />
		</SettingsCell>
		{settings.semanticSearchEnabled && <div className='@@settings-nested flex flex-col gap-2'>
			<div className='@@settings-nested-row'>
				<span className='@@settings-nested-label'>{t('settings.semantic.embeddingProvider')}</span>
				<VoidCustomDropdownBox
					options={providers}
					selectedOption={settings.semanticEmbeddingProvider}
					onChangeOption={provider => settingsService.setGlobalSetting('semanticEmbeddingProvider', provider)}
					getOptionDisplayName={provider => provider === 'ollama' ? 'Ollama' : t('settings.semantic.provider.openAICompatible')}
					getOptionDropdownName={provider => provider === 'ollama' ? t('settings.semantic.provider.ollama') : t('settings.semantic.provider.openAICompatible')}
					getOptionsEqual={(a, b) => a === b}
					className='text-xs text-void-fg-3 bg-void-bg-1 border border-void-border-1 rounded px-1'
				/>
			</div>
			<label className='@@semantic-index-field'>
				<span>{t('settings.semantic.endpoint')}</span>
				<VoidSimpleInputBox value={settings.semanticEmbeddingEndpoint} onChangeValue={value => settingsService.setGlobalSetting('semanticEmbeddingEndpoint', value)} placeholder='http://localhost:11434' aria-label={t('settings.semantic.aria.endpoint')} spellCheck={false} autoCapitalize='none' compact />
			</label>
			<label className='@@semantic-index-field'>
				<span>{t('settings.semantic.model')}</span>
				<VoidSimpleInputBox value={settings.semanticEmbeddingModel} onChangeValue={value => settingsService.setGlobalSetting('semanticEmbeddingModel', value)} placeholder='nomic-embed-text' aria-label={t('settings.semantic.aria.model')} spellCheck={false} autoCapitalize='none' compact />
			</label>
			{settings.semanticEmbeddingProvider === 'openAICompatible' && <label className='@@semantic-index-field'>
				<span>{t('settings.semantic.apiKey')} <span className='@@semantic-index-optional'>{t('settings.semantic.optional')}</span></span>
				<VoidSimpleInputBox value={settings.semanticEmbeddingApiKey} onChangeValue={value => settingsService.setGlobalSetting('semanticEmbeddingApiKey', value)} placeholder='API key' aria-label={t('settings.semantic.aria.apiKey')} passwordBlur compact />
			</label>}
			<div className='text-xs text-void-warning'>{t('settings.semantic.privacyNote')}</div>

			<section className={`@@semantic-index-status @@semantic-index-status--${status.state}`} aria-label={t('settings.semantic.aria.status')}>
				<div className='@@semantic-index-status-header'>
					<div className='@@semantic-index-status-title' role='status' aria-live='polite'>
						<span className='@@semantic-index-state-icon' aria-hidden='true'>
							{isIndexing || status.state === 'loading' ? <Loader2 size={14} /> : status.state === 'error' || status.error ? <AlertTriangle size={14} /> : status.state === 'ready' ? <Check size={14} /> : <Database size={14} />}
						</span>
						<span>{stateLabel}</span>
					</div>
					{progressRounded !== undefined && isIndexing ? <span className='@@semantic-index-percent'>{progressRounded}%</span> : null}
				</div>

				{(isIndexing || status.state === 'loading') && <div
					className='@@semantic-index-progress'
					role='progressbar'
					aria-label={phaseLabel}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={progressRounded}
				>
					<div className={`@@semantic-index-progress-fill${progress === undefined ? ' @@semantic-index-progress-fill--indeterminate' : ''}`} style={progress === undefined ? undefined : { width: `${progress}%` }} />
				</div>}

				{isIndexing && <div className='@@semantic-index-phase'>
					<span>{phaseLabel}</span>
					{status.processedFiles !== undefined && status.totalFiles !== undefined ? <span>{t('settings.semantic.progress.counts', { processed: status.processedFiles.toLocaleString(), total: status.totalFiles.toLocaleString() })}{status.indexedChunks ? t('settings.semantic.progress.chunks', { count: status.indexedChunks.toLocaleString() }) : ''}</span> : null}
				</div>}

				{status.currentFile && isIndexing ? <div className='@@semantic-index-current' title={status.currentFile}>{status.currentFile}</div> : null}
				{isIndexing && status.recentFiles?.length ? <div className='@@semantic-index-recent' aria-label={t('settings.semantic.aria.recent')}>
					{status.recentFiles.map((file, index) => <div key={`${file}:${index}`} title={file}><span aria-hidden='true'>·</span><span>{file}</span></div>)}
				</div> : null}

				{status.error ? <div className='@@semantic-index-error' role='alert'>
					<div>{status.error}</div>
					{errorGuidance ? <div className='@@semantic-index-error-guidance'>{errorGuidance}</div> : null}
				</div> : null}

				{status.state === 'ready' && !status.error ? <div className='@@semantic-index-summary'>
					<span>{t('settings.semantic.summary.files', { count: status.indexedFiles.toLocaleString() })}</span>
					<span>{t('settings.semantic.summary.chunks', { count: status.indexedChunks.toLocaleString() })}</span>
					{status.lastIndexedAt ? <span>{t('settings.semantic.summary.updated', { time: formatLastIndexed(status.lastIndexedAt) })}</span> : null}
				</div> : null}

				<div className='@@semantic-index-actions'>
					{isIndexing ? <button type='button' className='@@semantic-index-action' onClick={() => semanticService.pause()}><Pause size={13} aria-hidden='true' /> {t('settings.semantic.action.pause')}</button>
						: status.state === 'paused' ? <button type='button' className='@@semantic-index-action @@semantic-index-action--primary' onClick={() => void semanticService.rebuild()}><Play size={13} aria-hidden='true' /> {t('settings.semantic.action.resume')}</button>
							: status.state !== 'loading' ? <button type='button' className='@@semantic-index-action @@semantic-index-action--primary' disabled={!settings.semanticEmbeddingEndpoint.trim() || !settings.semanticEmbeddingModel.trim()} onClick={() => void semanticService.rebuild()}><RefreshCw size={13} aria-hidden='true' /> {status.state === 'empty' ? t('settings.semantic.action.build') : status.state === 'error' || status.error ? t('settings.semantic.action.retry') : t('settings.semantic.action.rebuild')}</button> : null}
					<button type='button' className='@@semantic-index-action @@semantic-index-action--danger' disabled={isIndexing || deleting || !canDelete} onClick={() => void deleteIndex()}><Trash2 size={13} aria-hidden='true' /> {deleting ? t('settings.semantic.action.deleting') : t('settings.semantic.action.deleteIndex')}</button>
				</div>
			</section>
		</div>}
	</>
}


export const OllamaSetupInstructions = ({ sayWeAutoDetect }: { sayWeAutoDetect?: boolean }) => {
	return <div className='prose-p:my-0 prose-ol:list-decimal prose-p:py-0 prose-ol:my-0 prose-ol:py-0 prose-span:my-0 prose-span:py-0 text-void-fg-3 text-sm list-decimal select-text'>
		<div className=''><ChatMarkdownRender string={`Ollama Setup Instructions`} chatMessageLocation={undefined} /></div>
		<div className=' pl-6'><ChatMarkdownRender string={`1. Download [Ollama](https://ollama.com/download).`} chatMessageLocation={undefined} /></div>
		<div className=' pl-6'><ChatMarkdownRender string={`2. Open your terminal.`} chatMessageLocation={undefined} /></div>
		<div
			className='pl-6 flex items-center w-fit'
			data-tooltip-id='void-tooltip-ollama-settings'
		>
			<ChatMarkdownRender string={`3. Run \`ollama pull your_model\` to install a model.`} chatMessageLocation={undefined} />
		</div>
		{sayWeAutoDetect && <div className=' pl-6'><ChatMarkdownRender string={`Aster automatically detects locally running models and enables them.`} chatMessageLocation={undefined} /></div>}
	</div>
}


const RedoOnboardingButton = ({ className }: { className?: string }) => {
	const accessor = useAccessor()
	const voidSettingsService = accessor.get('IVoidSettingsService')
	return <div
		className={`text-void-fg-4 flex flex-nowrap text-nowrap items-center hover:brightness-110 cursor-pointer ${className}`}
		onClick={() => { voidSettingsService.setGlobalSetting('isOnboardingComplete', false) }}
	>
		{t('settings.general.redoOnboarding')}
	</div>

}







export { ToolApprovalAutoApproveToggle as ToolApprovalTypeSwitch } from '../sidebar-tsx/components/toolApproval/ToolApprovalAutoApproveToggle.js';



export const OneClickSwitchButton = ({ fromEditor = 'VS Code', className = '' }: { fromEditor?: TransferEditorType, className?: string }) => {
	const accessor = useAccessor()
	const extensionTransferService = accessor.get('IExtensionTransferService')

	const [transferState, setTransferState] = useState<{ type: 'done', error?: string } | { type: | 'loading' | 'justfinished' }>({ type: 'done' })



	const onClick = async () => {
		if (transferState.type !== 'done') return

		setTransferState({ type: 'loading' })

		const errAcc = await extensionTransferService.transferExtensions(os, fromEditor)

		// Even if some files were missing, consider it a success if no actual errors occurred
		const hadError = !!errAcc
		if (hadError) {
			setTransferState({ type: 'done', error: errAcc })
		}
		else {
			setTransferState({ type: 'justfinished' })
			setTimeout(() => { setTransferState({ type: 'done' }); }, 3000)
		}
	}

	return <>
		<VoidButtonBgDarken className={`max-w-48 p-4 ${className}`} disabled={transferState.type !== 'done'} onClick={onClick}>
			{transferState.type === 'done' ? t('settings.general.transfer.from', { editor: fromEditor })
				: transferState.type === 'loading' ? <span className='text-nowrap flex flex-nowrap'>{t('settings.general.transfer.transferring')}<IconLoading /></span>
					: transferState.type === 'justfinished' ? <CheckmarkButton text={t('settings.general.transfer.done')} className='bg-void-bg-2 text-void-fg-1' />
						: null
			}
		</VoidButtonBgDarken>
		{transferState.type === 'done' && transferState.error ? <WarningBox text={transferState.error} /> : null}
	</>
}


// full settings

const MCPStatusBadge = ({ status }: { status: MCPServer['status'] }) => {
	const config: Record<MCPServer['status'], { label: string; classes: string; dot: string }> = {
		loading: { label: t('settings.mcp.status.loading'), classes: 'border-sky-500/20 bg-sky-500/10 text-sky-400', dot: 'bg-sky-400 animate-pulse' },
		success: { label: t('settings.mcp.status.running'), classes: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-400', dot: 'bg-emerald-400' },
		offline: { label: t('settings.mcp.status.stopped'), classes: 'border-void-border-2 bg-void-bg-1 text-void-fg-3', dot: 'bg-void-fg-3' },
		'needs-auth': { label: t('settings.mcp.status.auth'), classes: 'border-red-500/20 bg-red-500/10 text-red-400', dot: 'bg-red-400' },
		error: { label: t('settings.mcp.status.error'), classes: 'border-red-500/20 bg-red-500/10 text-red-400', dot: 'bg-red-400' },
	};
	const item = config[status];
	return <span className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-semibold ${item.classes}`}>
		<span aria-hidden='true' className={`size-2 rounded-full ring-2 ring-current/20 ${item.dot}`} />{item.label}
	</span>;
};

// MCP Server component
const MCPServerComponent = ({ name, server, scope, isOn }: { name: string, server: MCPServer, scope?: MCPScope, isOn: boolean }) => {
	const accessor = useAccessor();
	const mcpService = accessor.get('IMCPService');
	const dialogService = accessor.get('IDialogService');
	const [busy, setBusy] = useState(false);
	const settingsState = useSettingsState();
	const canManage = scope !== undefined;
	const isBrowserAutomation = name === 'aster-ide-browser';
	const removeUniquePrefix = (name: string) => name.split('_').slice(1).join('_');
	const runAction = async (action: () => Promise<void>) => {
		setBusy(true);
		try { await action(); }
		catch (error) {
			accessor.get('INotificationService').notify({ message: t('settings.mcp.actionFailed'), source: error instanceof Error ? error.message : String(error), severity: Severity.Error });
		} finally { setBusy(false); }
	};
	const removeServer = async () => {
		if (!scope) return;
		const result = await dialogService.confirm({
			type: 'warning',
			message: t('settings.mcp.remove.title', { name }),
			detail: t('settings.mcp.remove.detail'),
			primaryButton: t('settings.mcp.remove.confirm'),
		});
		if (result.confirmed) await runAction(() => mcpService.removeMCPServer(name, scope, mcpService.state.projectFolderOfName[name]));
	};

	return (
		<div className='group border-b border-void-border-3 last:border-b-0 px-4 py-3.5 transition-colors hover:bg-[color-mix(in_srgb,var(--void-fg-1)_3%,transparent)]'>
			<div className='flex items-start gap-3'>
				<div className={`mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg border ${server.status === 'success' ? 'border-emerald-500/15 bg-emerald-500/8 text-emerald-400' : 'border-void-border-3 bg-void-bg-1 text-void-fg-3'}`}>
					<Puzzle className='size-4' aria-hidden='true' />
				</div>
				<div className='min-w-0 flex-1'>
					<div className='flex flex-wrap items-center gap-2'>
						<div className='truncate text-sm font-medium text-void-fg-1'>{name}</div>
						{scope && <span className='rounded border border-void-border-3 px-1.5 py-0.5 text-[10px] text-void-fg-4'>{scope === 'project' ? t('settings.mcp.scope.project') : t('settings.mcp.scope.user')}</span>}
						<MCPStatusBadge status={server.status} />
					</div>
					<div className='mt-1 text-[11px] text-void-fg-3'>
						{server.status === 'success' ? t('settings.mcp.toolsAvailable', { count: server.tools?.length ?? 0 }) : server.status === 'offline' ? t('settings.mcp.status.stopped') : server.status === 'loading' ? t('settings.mcp.status.loading') : server.status === 'needs-auth' ? t('settings.mcp.status.auth') : t('settings.mcp.status.error')}
					</div>
				</div>
				<div className='flex shrink-0 items-center gap-1'>
					<button type='button' disabled={busy} onClick={() => void runAction(() => mcpService.reloadMCPServer(name))} title={t('settings.mcp.action.reload')} aria-label={t('settings.mcp.action.reload')} className='rounded-md p-1.5 text-void-fg-3 transition-colors hover:bg-void-bg-2 hover:text-void-fg-1 disabled:opacity-40'>
						<RefreshCw className={`size-3.5 ${busy ? 'animate-spin' : ''}`} />
					</button>
					{scope && <VoidSwitch value={isOn} size='xs' aria-label={`${name}: ${isOn ? t('settings.mcp.action.disable') : t('settings.mcp.action.enable')}`} onChange={() => void runAction(() => mcpService.toggleServerIsOn(name, !isOn))} />}
					{isBrowserAutomation && <VoidSwitch value={settingsState.globalSettings.browserAutomationEnabled} size='xs' aria-label={`${name}: ${settingsState.globalSettings.browserAutomationEnabled ? t('settings.mcp.action.disable') : t('settings.mcp.action.enable')}`} onChange={(enabled) => void accessor.get('IVoidSettingsService').setGlobalSetting('browserAutomationEnabled', enabled)} />}
					{scope && <button type='button' onClick={() => void mcpService.revealMCPConfigFile(scope, mcpService.state.projectFolderOfName[name])} title={t('settings.mcp.action.edit')} aria-label={t('settings.mcp.action.edit')} className='rounded-md p-1.5 text-void-fg-3 transition-colors hover:bg-void-bg-2 hover:text-void-fg-1'>
						<ExternalLink className='size-3.5' />
					</button>}
					{canManage && <button type='button' disabled={busy} onClick={() => void removeServer()} title={t('settings.mcp.action.remove')} aria-label={t('settings.mcp.action.remove')} className='rounded-md p-1.5 text-void-fg-3 transition-colors hover:bg-red-500/10 hover:text-red-400 disabled:opacity-40'>
						<Trash2 className='size-3.5' />
					</button>}
				</div>
			</div>
			{server.command && <div className='ml-12 mt-2 truncate rounded-md border border-void-border-3 bg-void-bg-1/60 px-2.5 py-1.5 font-mono text-[10px] text-void-fg-3' title={server.command}>{server.command}</div>}
			{server.tools?.length ? <div className='ml-12 mt-2 flex flex-wrap gap-1.5'>
				{server.tools.slice(0, 16).map(tool => <span key={tool.name} title={tool.description || tool.name} className='rounded-md border border-void-border-3 bg-void-bg-1 px-2 py-0.5 text-[10px] text-void-fg-3'>{removeUniquePrefix(tool.name)}</span>)}
				{server.tools.length > 16 && <span className='px-1 py-0.5 text-[10px] text-void-fg-4'>{t('settings.mcp.moreTools', { count: server.tools.length - 16 })}</span>}
			</div> : null}
			{server.error && <div className='ml-12 mt-2 rounded-md border border-red-500/15 bg-red-500/5 px-2.5 py-2 text-xs text-red-300 break-words'>{server.error}</div>}
		</div>
	);
};

// Main component that renders the list of servers
const MCPServersList = () => {
	const mcpServiceState = useMCPServiceState();
	const accessor = useAccessor();
	const mcpService = accessor.get('IMCPService');
	const notificationService = accessor.get('INotificationService');
	const [refreshing, setRefreshing] = useState(false);
	const refresh = async () => {
		setRefreshing(true);
		try { await mcpService.refreshMCPServers(); }
		catch (error) { notificationService.error(`MCP refresh failed: ${error instanceof Error ? error.message : String(error)}`); }
		finally { setRefreshing(false); }
	};

	let content: React.ReactNode;
	if (mcpServiceState.error) {
		content = <div className="rounded-xl border border-red-500/15 bg-red-500/5 px-4 py-3 text-sm text-red-300">{mcpServiceState.error}</div>;
	} else {
		const entries = Object.entries(mcpServiceState.mcpServerOfName);
		if (entries.length === 0) {
			content = <div className="rounded-xl border border-void-border-3 bg-void-bg-2 px-4 py-8 text-center text-void-fg-3 text-sm">{t('settings.mcp.noServers')}</div>;
		} else {
			content = <div className='overflow-hidden rounded-xl border border-void-border-3 bg-void-bg-2'>
				{entries.map(([name, server]) => {
					const scope = mcpServiceState.scopeOfName[name];
					const isOn = mcpServiceState.isOnOfName[name] ?? server.status !== 'offline';
					return <MCPServerComponent key={name} name={name} server={server} scope={scope} isOn={isOn} />;
				})}
			</div>;
		}
	}

	return <div className="mt-3 space-y-3">
		<div className='flex items-center justify-between gap-3 rounded-xl border border-void-border-3 bg-void-bg-2 px-3.5 py-2.5'>
			<div className='text-xs text-void-fg-3'>{t('settings.mcp.serverCount', { count: Object.keys(mcpServiceState.mcpServerOfName).length })}</div>
			<VoidButtonBgDarken className='inline-flex items-center gap-1.5 px-2.5 py-1 text-xs' disabled={refreshing} onClick={() => void refresh()}>
				<RefreshCw className={`size-3.5 ${refreshing ? 'animate-spin' : ''}`} />{t('settings.mcp.action.refresh')}
			</VoidButtonBgDarken>
		</div>
		{content}
	</div>;
};

// Settings Section Component (Cursor-style)
interface SettingsSectionProps {
	title?: string;
	children: React.ReactNode;
}

const SettingsSection = ({ title, children }: SettingsSectionProps) => {
	return (
		<div className="@@settings-section">
			{title && (
				<div className="@@settings-section-header">
					<h3 className="@@settings-section-title">{title}</h3>
				</div>
			)}
			<div>{children}</div>
		</div>
	);
};

// Settings Cell Component (Individual Row)
interface SettingsCellProps {
	label: string;
	description: string | React.ReactNode;
	badge?: string;
	showDivider?: boolean;
	children: React.ReactNode;
}

const SettingsCell = ({ label, description, badge, showDivider = false, children }: SettingsCellProps) => {
	return (
		<div className="@@settings-cell">
			{showDivider && <div className="@@settings-cell-divider" />}
			<div className="@@settings-cell-leading">
				<p className="@@settings-cell-label">
					{badge && <span className="@@settings-badge">{badge}</span>}
					{label}
				</p>
				<div className="@@settings-cell-description">{description}</div>
			</div>
			<div className="@@settings-cell-trailing">
				{children}
			</div>
		</div>
	);
};

// A single row inside the Skills card (Cursor-style).
const SkillRow = ({ skill, onOpen, onToggle, onDelete }: {
	skill: SkillDefinition;
	onOpen: (skill: SkillDefinition) => void;
	onToggle: (name: string, enabled: boolean) => void;
	onDelete: (skill: SkillDefinition) => void;
}) => {
	const isBuiltIn = skill.source === 'built-in'
	const canOpen = !!skill.filePath
	const deletable = !isBuiltIn && !skill.external
	return (
		<div
			className={`group flex items-start gap-3 px-4 py-3 border-t border-void-border-3 first:border-t-0 transition-colors ${canOpen ? 'cursor-pointer hover:bg-[color-mix(in_srgb,var(--void-fg-1)_4%,transparent)]' : ''} ${skill.enabled ? '' : 'opacity-55'}`}
			onClick={canOpen ? () => onOpen(skill) : undefined}
			role={canOpen ? 'button' : undefined}
			title={canOpen ? t('settings.skills.openFile') : undefined}
		>
			<div className='min-w-0 flex-1'>
				<div className='flex items-center gap-2'>
					<span className='text-void-fg-1 text-sm font-medium truncate'>{skill.name}</span>
					{isBuiltIn && (
						<span className='text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded text-void-fg-3' style={{ background: 'color-mix(in srgb, var(--void-fg-1) 8%, transparent)' }}>
							{t('settings.skills.badge.builtIn')}
						</span>
					)}
					{skill.external && (
						<span className='text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded text-void-fg-3' style={{ background: 'color-mix(in srgb, var(--void-fg-1) 8%, transparent)' }}>
							{t('settings.skills.badge.global')}
						</span>
					)}
					{skill.disableModelInvocation && (
						<span className='text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded text-void-fg-3' style={{ background: 'color-mix(in srgb, var(--void-fg-1) 8%, transparent)' }}>
							{t('settings.skills.badge.manual')}
						</span>
					)}
				</div>
				<p className='text-void-fg-3 text-xs leading-relaxed mt-0.5 line-clamp-2'>{skill.description}</p>
			</div>
			<div className='flex items-center gap-1.5 flex-shrink-0 pt-0.5' onClick={(e) => e.stopPropagation()}>
				<VoidSwitch
					value={skill.enabled}
					size='xs'
					onChange={(newVal) => onToggle(skill.name, newVal)}
				/>
				{deletable && (
					<button
						className='p-1 rounded text-void-fg-4 opacity-0 group-hover:opacity-100 hover:text-void-fg-1 transition-opacity'
						onClick={() => onDelete(skill)}
						title={t('settings.skills.delete')}
					>
						<Trash2 className='w-3.5 h-3.5' />
					</button>
				)}
			</div>
		</div>
	)
}

const SKILLS_COLLAPSED_COUNT = 6

/** Skills list scope filter — project (workspace) skills vs everything else. */
type SkillScopeFilter = 'project' | 'global'

const SKILL_SCOPE_OPTIONS: readonly { value: SkillScopeFilter; labelKey: 'settings.skills.filter.project' | 'settings.skills.filter.global' }[] = [
	{ value: 'project', labelKey: 'settings.skills.filter.project' },
	{ value: 'global', labelKey: 'settings.skills.filter.global' },
]

// Segmented control matching the Customize page's scope toggle (no new control styles).
const SkillScopeToggle = ({ scope, onChange }: {
	scope: SkillScopeFilter;
	onChange: (scope: SkillScopeFilter) => void;
}) => (
	<div className='inline-flex items-center rounded border border-void-border-3 overflow-hidden text-xs'>
		{SKILL_SCOPE_OPTIONS.map((opt, i) => (
			<button
				key={opt.value}
				type='button'
				onClick={() => onChange(opt.value)}
				aria-pressed={scope === opt.value}
				className={`px-3 py-1 transition-colors ${i > 0 ? 'border-l border-void-border-3' : ''} ${scope === opt.value
					? 'bg-[color-mix(in_srgb,var(--void-fg-1)_10%,transparent)] text-void-fg-0'
					: 'text-void-fg-3 hover:text-void-fg-1'}`}
			>
				{t(opt.labelKey)}
			</button>
		))}
	</div>
)

/** Project scope = skills discovered in this workspace; global = user, shared/external and built-in. */
const filterSkillsByScope = (skills: SkillDefinition[], scope: SkillScopeFilter): SkillDefinition[] =>
	scope === 'project'
		? skills.filter(skill => skill.source === 'project')
		: skills.filter(skill => skill.source !== 'project')

// Skills list (Skills tab) — single rounded card with hairline-separated rows.
const SkillsListView = ({ skills, onOpen, onToggle, onDelete, emptyTitle, emptyHint }: {
	skills: SkillDefinition[];
	onOpen: (skill: SkillDefinition) => void;
	onToggle: (name: string, enabled: boolean) => void;
	onDelete: (skill: SkillDefinition) => void;
	emptyTitle?: string;
	emptyHint?: string;
}) => {
	const [expanded, setExpanded] = useState(false)

	if (skills.length === 0) {
		return (
			<div className='rounded-lg border border-void-border-3 bg-void-bg-2 px-4 py-8 text-center'>
				<p className='text-void-fg-2 text-sm'>{emptyTitle ?? t('settings.skills.empty.title')}</p>
				<p className='text-void-fg-3 text-xs mt-1'>{emptyHint ?? t('settings.skills.empty.hint')}</p>
			</div>
		)
	}

	const hasMore = skills.length > SKILLS_COLLAPSED_COUNT
	const visible = expanded ? skills : skills.slice(0, SKILLS_COLLAPSED_COUNT)

	return (
		<div className='rounded-lg border border-void-border-3 bg-void-bg-2 overflow-hidden'>
			{visible.map(skill => (
				<SkillRow key={skill.filePath || skill.name} skill={skill} onOpen={onOpen} onToggle={onToggle} onDelete={onDelete} />
			))}
			{hasMore && (
				<button
					className='w-full text-left px-4 py-2.5 border-t border-void-border-3 text-void-fg-3 text-xs hover:bg-[color-mix(in_srgb,var(--void-fg-1)_4%,transparent)] transition-colors'
					onClick={() => setExpanded(v => !v)}
				>
					{expanded ? t('settings.skills.showLess') : t('settings.skills.showAll', { count: skills.length - SKILLS_COLLAPSED_COUNT })}
				</button>
			)}
		</div>
	)
}

const agentSourceLabel = (source: ResolvedSubAgentDefinition['source']): string =>
	source === 'built-in' ? t('settings.agents.source.builtIn')
		: source === 'user' ? t('settings.agents.source.user')
			: t('settings.agents.source.project')

const AGENT_SOURCE_ORDER: Record<ResolvedSubAgentDefinition['source'], number> = {
	'built-in': 0,
	'user': 1,
	'project': 2,
}

const AgentRow = ({ agent, onToggle }: {
	agent: ResolvedSubAgentDefinition;
	onToggle: (agentType: string, enabled: boolean) => void;
}) => {
	const isBuiltIn = agent.source === 'built-in'
	return (
		<div className={`flex items-start gap-3 px-4 py-3 border-t border-void-border-3 first:border-t-0 transition-colors ${agent.enabled ? '' : 'opacity-55'}`}>
			<div className='min-w-0 flex-1'>
				<div className='flex items-center gap-2'>
					<span className='text-void-fg-1 text-sm font-medium truncate'>{agent.agentType}</span>
					<span
						className='text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded text-void-fg-3'
						style={{ background: 'color-mix(in srgb, var(--void-fg-1) 8%, transparent)' }}
					>
						{agentSourceLabel(agent.source)}
					</span>
					{agent.permissionMode && (
						<span
							className='text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded text-void-fg-3'
							style={{ background: 'color-mix(in srgb, var(--void-fg-1) 8%, transparent)' }}
						>
							{agent.permissionMode}
						</span>
					)}
					<span className='text-[10px] text-void-fg-4'>{t('settings.agents.maxTurns', { count: agent.maxTurns ?? 40 })}</span>
				</div>
				<p className='text-void-fg-3 text-xs leading-relaxed mt-0.5 line-clamp-2'>{agent.whenToUse}</p>
			</div>
			<div className='flex items-center gap-1.5 flex-shrink-0 pt-0.5'>
				<VoidSwitch
					value={agent.enabled}
					size='xs'
					disabled={isBuiltIn}
					onChange={(newVal) => onToggle(agent.agentType, newVal)}
				/>
			</div>
		</div>
	)
}

// Agents list (Agents tab) — single rounded card with hairline-separated rows, grouped built-in -> user -> project.
const AgentsListView = ({ agents, onToggle }: {
	agents: ResolvedSubAgentDefinition[];
	onToggle: (agentType: string, enabled: boolean) => void;
}) => {
	if (agents.length === 0) {
		return (
			<div className='rounded-lg border border-void-border-3 bg-void-bg-2 px-4 py-8 text-center'>
				<p className='text-void-fg-2 text-sm'>{t('settings.agents.empty')}</p>
			</div>
		)
	}

	const sorted = [...agents].sort((a, b) => {
		const srcA = AGENT_SOURCE_ORDER[a.source] ?? 3
		const srcB = AGENT_SOURCE_ORDER[b.source] ?? 3
		if (srcA !== srcB) return srcA - srcB
		return a.agentType.localeCompare(b.agentType)
	})

	return (
		<div className='rounded-lg border border-void-border-3 bg-void-bg-2 overflow-hidden'>
			{sorted.map(agent => (
				<AgentRow key={agent.agentType} agent={agent} onToggle={onToggle} />
			))}
		</div>
	)
}

const EditorThemeDropdown = () => {
	const themeService = useAccessor().get('IWorkbenchThemeService');
	const [themes, setThemes] = useState<Awaited<ReturnType<typeof themeService.getColorThemes>>>([]);
	const [selected, setSelected] = useState(themeService.getColorTheme().settingsId);
	useEffect(() => {
		let active = true;
		void themeService.getColorThemes().then(items => { if (active) setThemes(items); }).catch(() => { /* Keep the selector empty if theme discovery fails. */ });
		const listener = themeService.onDidColorThemeChange(theme => setSelected(theme.settingsId));
		return () => { active = false; listener.dispose(); };
	}, [themeService]);
	const options = useMemo(() => themes.filter(theme => !!theme.settingsId), [themes]);
	return <VoidCustomDropdownBox
		options={options}
		selectedOption={options.find(theme => theme.settingsId === selected)}
		onChangeOption={theme => { void themeService.setColorTheme(theme, ConfigurationTarget.USER); }}
		getOptionDisplayName={theme => theme.label}
		getOptionDropdownName={theme => theme.label}
		getOptionsEqual={(a, b) => a.settingsId === b.settingsId}
		className='text-xs text-void-fg-3 bg-void-bg-1 border border-void-border-1 rounded p-0.5 px-1'
	/>;
};

const SettingsLanguageDropdown = () => {
	const accessor = useAccessor()
	const voidSettingsService = accessor.get('IVoidSettingsService')
	const settingsState = useSettingsState()
	const current = toUiLocale(settingsState.globalSettings.settingsLanguage)
	const options = SUPPORTED_UI_LOCALES.map(locale => locale.value)
	const labelOf = (value: typeof options[number]) => SUPPORTED_UI_LOCALES.find(locale => locale.value === value)?.label ?? value
	return <VoidCustomDropdownBox
		options={options}
		selectedOption={current}
		onChangeOption={(value) => voidSettingsService.setGlobalSetting('settingsLanguage', value)}
		getOptionDisplayName={labelOf}
		getOptionDropdownName={labelOf}
		getOptionsEqual={(a, b) => a === b}
		className='text-xs text-void-fg-3 bg-void-bg-1 border border-void-border-1 rounded p-0.5 px-1'
	/>
}

export const Settings = () => {
	const isDark = useIsDark()
	// ─── sidebar nav ──────────────────────────
	const [selectedSection, setSelectedSection] =
		useState<Tab>(() => consumePendingAsterSettingsTab() ?? 'providers');

	const navItems: { tab: Tab; label: string; icon: React.ReactNode; category?: string }[] = [
		{ tab: 'providers', label: t('nav.providers'), icon: <SettingsNavIcon icon={Cloud} /> },
		{ tab: 'models', label: t('nav.models'), icon: <SettingsNavIcon icon={Boxes} /> },
		{ tab: 'featureOptions', label: t('nav.featureOptions'), icon: <SettingsNavIcon icon={Sparkles} /> },
		{ tab: 'general', label: t('nav.general'), icon: <SettingsNavIcon icon={Settings2} /> },
		{ tab: 'mcp', label: 'MCP', icon: <SettingsNavIcon icon={Puzzle} /> },
		{ tab: 'skills', label: 'Skills', icon: <SettingsNavIcon icon={BookOpen} /> },
		{ tab: 'agents', label: 'Agents', icon: <SettingsNavIcon icon={Bot} /> },
		{ tab: 'all', label: t('nav.all'), icon: <SettingsNavIcon icon={LayoutList} /> },
	];
	const shouldShowTab = (tab: Tab) => selectedSection === 'all' || selectedSection === tab;
	const accessor = useAccessor()
	const commandService = accessor.get('ICommandService')
	const environmentService = accessor.get('IEnvironmentService')
	const nativeHostService = accessor.get('INativeHostService')
	const settingsState = useSettingsState()
	const voidSettingsService = accessor.get('IVoidSettingsService')
	const chatThreadsService = accessor.get('IChatThreadService')
	const notificationService = accessor.get('INotificationService')
	const mcpService = accessor.get('IMCPService')
	const settingsPageLocale = toUiLocale(settingsState.globalSettings.settingsLanguage)
	// Push the persisted choice into the i18n module so every `t()` call site — including
	// helpers that are not components — renders with the same language in this pass.
	setActiveUiLocale(settingsPageLocale)

	// --- Skills ---
	const skillImportService = accessor.get('ISkillImportService')
	const [skills, setSkills] = useState<SkillDefinition[]>(() => listSkills())
	useEffect(() => onSkillsChanged(() => setSkills(listSkills())), [])
	// Defaults to this project's skills; the toggle reveals user/global/built-in skills.
	const [skillScope, setSkillScope] = useState<SkillScopeFilter>('project')
	const visibleSkills = useMemo(() => filterSkillsByScope(skills, skillScope), [skills, skillScope])

	// --- Agents ---
	const [agents, setAgents] = useState<ResolvedSubAgentDefinition[]>(() => listSubAgents())
	const handleToggleAgent = async (agentType: string, enabled: boolean) => {
		if (enabled) await voidSettingsService.enableAgent(agentType)
		else await voidSettingsService.disableAgent(agentType)
		setAgents(listSubAgents())
	}

	const handleImportFromCursor = async () => {
		try {
			const result = await skillImportService.importFromCursor()
			if (result.imported > 0) {
				notificationService.info(t('settings.skills.imported', { count: result.imported }) + (result.skipped ? t('settings.skills.importedSkipped', { count: result.skipped }) : ''))
			} else if (result.skipped > 0) {
				notificationService.info(t('settings.skills.allInstalled', { count: result.skipped }))
			} else {
				notificationService.info(result.errors[0] ?? t('settings.skills.noneFound'))
			}
		} catch (err) {
			notificationService.notify({ message: t('settings.skills.importFailed'), source: err + '', severity: Severity.Error })
		}
	}

	const handleCreateNewSkill = async () => {
		try {
			const name = await skillImportService.createNewSkill()
			if (name) notificationService.info(t('settings.skills.created', { name }))
		} catch (err) {
			notificationService.notify({ message: t('settings.skills.createFailed'), source: err + '', severity: Severity.Error })
		}
	}

	const handleDeleteSkill = async (skill: SkillDefinition) => {
		try {
			const ok = await skillImportService.deleteSkill(skill.filePath)
			if (!ok) notificationService.info(t('settings.skills.deleteFailed', { name: skill.name }))
		} catch (err) {
			notificationService.notify({ message: t('settings.skills.deleteFailedWithReason', { name: skill.name }), source: err + '', severity: Severity.Error })
		}
	}

	const handleOpenSkill = (skill: SkillDefinition) => {
		if (!skill.filePath) return
		commandService.executeCommand('vscode.open', URI.file(skill.filePath))
	}

	const handleToggleSkill = (name: string, enabled: boolean) => {
		const current = voidSettingsService.state.globalSettings.disabledSkills ?? []
		const disabled = enabled
			? current.filter((n: string) => n !== name)
			// Dedup so rapid toggles against stale state can't persist duplicate names.
			: Array.from(new Set([...current, name]))
		voidSettingsService.setGlobalSetting('disabledSkills', disabled)
	}

	const onDownload = (kind: 'Chats' | 'Settings') => {
		let dataStr: string
		let downloadName: string
		if (kind === 'Chats') {
			// Export chat threads
			dataStr = JSON.stringify(chatThreadsService.state, null, 2)
			downloadName = 'void-chats.json'
		}
		else if (kind === 'Settings') {
			// Export user settings
			dataStr = JSON.stringify(voidSettingsService.state, null, 2)
			downloadName = 'void-settings.json'
		}
		else {
			dataStr = ''
			downloadName = ''
		}

		const blob = new Blob([dataStr], { type: 'application/json' })
		const url = URL.createObjectURL(blob)
		const a = document.createElement('a')
		a.href = url
		a.download = downloadName
		a.click()
		URL.revokeObjectURL(url)
	}


	// Add file input refs
	const fileInputSettingsRef = useRef<HTMLInputElement>(null)
	const fileInputChatsRef = useRef<HTMLInputElement>(null)

	const [s, ss] = useState(0)

	const handleUpload = (kind: 'Chats' | 'Settings') => (e: React.ChangeEvent<HTMLInputElement>,) => {
		const files = e.target.files
		if (!files) return;
		const file = files[0]
		if (!file) return

		const reader = new FileReader();
		reader.onload = async () => {
			try {
				const json = JSON.parse(reader.result as string);

				if (kind === 'Chats') {
					await chatThreadsService.dangerousSetState(json as any)
				}
				else if (kind === 'Settings') {
					await voidSettingsService.dangerousSetState(json as any)
				}

				notificationService.info(t('settings.general.imported', { kind: kind === 'Chats' ? t('settings.general.kind.chats') : t('settings.general.kind.settings') }))
			} catch (err) {
				notificationService.notify({ message: t('settings.general.importFailed', { kind: kind === 'Chats' ? t('settings.general.kind.chats') : t('settings.general.kind.settings') }), source: err + '', severity: Severity.Error, })
			}
		};
		reader.readAsText(file);
		e.target.value = '';

		ss(s => s + 1)
	}


	return (
		<div className={`@@void-scope ${isDark ? 'dark' : ''}`} style={{ height: '100%', width: '100%' }}>
			<div className="@@settings-shell">
				<aside className="@@settings-sidebar">
					<nav className="@@settings-sidebar-inner" aria-label="Settings sections">
						{navItems.map(({ tab, label, icon }) => (
							<button
								key={tab}
								type="button"
								onClick={() => {
									if (tab === 'all') {
										setSelectedSection('all');
									} else {
										setSelectedSection(tab);
									}
								}}
								className={`@@settings-nav-item${selectedSection === tab ? ' @@settings-nav-item--active' : ''}`}
							>
								<span className="@@settings-nav-icon">
									{icon}
								</span>
								<span className="truncate">{label}</span>
							</button>
						))}
					</nav>
				</aside>

			<main className="@@settings-main">
				<div className="@@settings-content">

				<div className='@@settings-section-gap'>
					{/* Providers section */}
					<div className={shouldShowTab('providers') ? `` : 'hidden'}>
						<ErrorBoundary>
							<ProvidersSection />
						</ErrorBoundary>
					</div>

					{/* Models section */}
					<div className={shouldShowTab('models') ? `` : 'hidden'}>
						<ErrorBoundary>
							<SettingsPageHeader title={t('settings.models.title')} />
							<ModelDump onOpenProviders={() => setSelectedSection('providers')} />
						</ErrorBoundary>
					</div>

					{/* Feature Options section */}
					<div className={shouldShowTab('featureOptions') ? `` : 'hidden'}>
						<ErrorBoundary>
							<SettingsPageHeader title={t('settings.features.title')} />

									<div className='my-4'>
										{/* AI Features Section */}
										<ErrorBoundary>
										<SettingsSection title={t('settings.features.section.ai')}>
										{false && <>
												<SettingsCell
													label={displayInfoOfFeatureName('Autocomplete')}
													description={
														<>
											<span>{t('settings.features.autocomplete.experimental')}</span>
															<span
																className='hover:brightness-110'
																data-tooltip-id='void-tooltip'
												data-tooltip-content={t('settings.features.autocomplete.fimTooltip')}
																data-tooltip-class-name='void-max-w-[20px]'
															>
												{t('settings.features.autocomplete.fimOnly')}
															</span>
														</>
													}
											badge={t('settings.features.autocomplete.badge')}
												>
													<VoidSwitch
														size='xs'
														value={settingsState.globalSettings.enableAutocomplete}
														onChange={(newVal) => voidSettingsService.setGlobalSetting('enableAutocomplete', newVal)}
													/>
												</SettingsCell>

												{settingsState.globalSettings.enableAutocomplete && (
													<div className='@@settings-nested'>
														<div className='@@settings-nested-row'>
											<span className='@@settings-nested-label'>{t('settings.shared.model')}</span>
															<ModelDropdown featureName={'Autocomplete'} className='text-xs text-void-fg-3 bg-void-bg-1 border border-void-border-1 rounded p-0.5 px-1' />
														</div>
													</div>
												)}

										</>}
										<SettingsCell
													label={displayInfoOfFeatureName('Apply')}
											description={t('settings.features.apply.syncDescription')}
													showDivider
												>
													<VoidSwitch
														size='xs'
														value={settingsState.globalSettings.syncApplyToChat}
														onChange={(newVal) => voidSettingsService.setGlobalSetting('syncApplyToChat', newVal)}
													/>
												</SettingsCell>

												{!settingsState.globalSettings.syncApplyToChat && (
													<div className='@@settings-nested'>
														<div className='@@settings-nested-row'>
											<span className='@@settings-nested-label'>{t('settings.shared.model')}</span>
															<ModelDropdown featureName={'Apply'} className='text-xs text-void-fg-3 bg-void-bg-1 border border-void-border-1 rounded p-0.5 px-1' />
														</div>
													</div>
												)}

												<SettingsCell
											label={t('settings.features.fastApply.label')}
											description={t('settings.features.fastApply.description')}
													showDivider
												>
													<FastApplyMethodDropdown />
												</SettingsCell>
											</SettingsSection>
										</ErrorBoundary>

										{/* Tools Section */}
										<ErrorBoundary>
										<SettingsSection title={t('settings.features.section.tools')}>
												{[...toolApprovalTypes].map((approvalType, index) => {
													const getApprovalLabel = (type: ToolApprovalType) => {
														switch(type) {
											case 'edits': return t('settings.features.approve.edits');
											case 'terminal': return t('settings.features.approve.terminal');
											case 'MCP tools': return t('settings.features.approve.mcpTools');
											default: return t('settings.features.approve.other', { type });
														}
													};

													const getApprovalDescription = (type: ToolApprovalType) => {
														switch(type) {
											case 'edits': return t('settings.features.approve.editsDesc');
											case 'terminal': return t('settings.features.approve.terminalDesc');
											case 'MCP tools': return t('settings.features.approve.mcpToolsDesc');
											default: return t('settings.features.approve.otherDesc', { type });
														}
													};

													return (
														<ErrorBoundary key={approvalType}>
															<SettingsCell
																label={getApprovalLabel(approvalType)}
																description={getApprovalDescription(approvalType)}
																showDivider={index > 0}
															>
																<VoidSwitch
																	size='xs'
																	value={settingsState.globalSettings.autoApprove[approvalType] ?? false}
																	onChange={(newVal) => {
																		voidSettingsService.setGlobalSetting('autoApprove', {
																			...settingsState.globalSettings.autoApprove,
																			[approvalType]: newVal
																		});
																	}}
																/>
															</SettingsCell>
														</ErrorBoundary>
													);
												})}

												<SettingsCell
											label={t('settings.features.fixLint.label')}
											description={t('settings.features.fixLint.description')}
													showDivider
												>
													<VoidSwitch
														size='xs'
														value={settingsState.globalSettings.includeToolLintErrors}
														onChange={(newVal) => voidSettingsService.setGlobalSetting('includeToolLintErrors', newVal)}
													/>
												</SettingsCell>

					<SettingsCell
						label={t('settings.features.autoAccept.label')}
						description={t('settings.features.autoAccept.description')}
						showDivider
					>
						<VoidSwitch
							size='xs'
							value={settingsState.globalSettings.autoAcceptLLMChanges}
							onChange={(newVal) => voidSettingsService.setGlobalSetting('autoAcceptLLMChanges', newVal)}
						/>
					</SettingsCell>

					<SettingsCell
						label={t('settings.features.browserAutomation.label')}
						description={t('settings.features.browserAutomation.description')}
						showDivider
					>
						<VoidSwitch
							size='xs'
							value={settingsState.globalSettings.browserAutomationEnabled}
							onChange={(newVal) => voidSettingsService.setGlobalSetting('browserAutomationEnabled', newVal)}
						/>
					</SettingsCell>

					<SemanticSearchSettings />

				</SettingsSection>
			</ErrorBoundary>

										{/* Editor Section */}
										<ErrorBoundary>
										<SettingsSection title={t('settings.features.section.editor')}>
												<SettingsCell
											label={t('settings.features.inlineSuggestions.label')}
											description={t('settings.features.inlineSuggestions.description')}
												>
													<VoidSwitch
														size='xs'
														value={settingsState.globalSettings.showInlineSuggestions}
														onChange={(newVal) => voidSettingsService.setGlobalSetting('showInlineSuggestions', newVal)}
													/>
												</SettingsCell>
											</SettingsSection>
										</ErrorBoundary>

										{/* Notifications Section */}
										<ErrorBoundary>
										<SettingsSection title={t('settings.features.section.notifications')}>
												<SettingsCell
											label={t('settings.features.agentSound.label')}
											description={t('settings.features.agentSound.description')}
												>
													<VoidSwitch
														size='xs'
														value={settingsState.globalSettings.enableAgentCompletionSound}
														onChange={(newVal) => voidSettingsService.setGlobalSetting('enableAgentCompletionSound', newVal)}
													/>
												</SettingsCell>

												<SettingsCell
											label={t('settings.features.agentNotification.label')}
											description={t('settings.features.agentNotification.description')}
													showDivider
												>
													<VoidSwitch
														size='xs'
														value={settingsState.globalSettings.enableAgentCompletionNotification}
														onChange={(newVal) => voidSettingsService.setGlobalSetting('enableAgentCompletionNotification', newVal)}
													/>
												</SettingsCell>
											</SettingsSection>
										</ErrorBoundary>

										{/* Version Control Section */}
										<ErrorBoundary>
										<SettingsSection title={t('settings.features.section.versionControl')}>
												<SettingsCell
													label={displayInfoOfFeatureName('SCM')}
											description={t('settings.features.scm.syncDescription')}
												>
													<VoidSwitch
														size='xs'
														value={settingsState.globalSettings.syncSCMToChat}
														onChange={(newVal) => voidSettingsService.setGlobalSetting('syncSCMToChat', newVal)}
													/>
												</SettingsCell>

												{!settingsState.globalSettings.syncSCMToChat && (
													<div className='@@settings-nested'>
														<div className='@@settings-nested-row'>
											<span className='@@settings-nested-label'>{t('settings.shared.model')}</span>
															<ModelDropdown featureName={'SCM'} className='text-xs text-void-fg-3 bg-void-bg-1 border border-void-border-1 rounded p-0.5 px-1' />
														</div>
													</div>
												)}
											</SettingsSection>
										</ErrorBoundary>
									</div>
								</ErrorBoundary>
							</div>

						{/* General section */}
						<div className={shouldShowTab('general') ? '' : 'hidden'}>
							<div className='@@settings-section-gap'>
								<ErrorBoundary>
									<SettingsPageHeader title={t('settings.general.title')} />
									<RedoOnboardingButton className='mb-2' />
								</ErrorBoundary>
								<ErrorBoundary>
									<SettingsCell
										label={t('settings.general.language.label')}
										description={t('settings.general.language.description')}
									>
										<SettingsLanguageDropdown />
									</SettingsCell>
								</ErrorBoundary>

							{/* Editor theme selector */}
							<ErrorBoundary>
								<SettingsCell
									label={t('settings.general.editorTheme.label')}
									description={t('settings.general.editorTheme.description')}
								>
									<EditorThemeDropdown />
								</SettingsCell>
							</ErrorBoundary>

							{/* One-Click Switch section */}
							<div>
								<ErrorBoundary>
									<SettingsPageHeader
									title={t('settings.general.oneClick.title')}
									description={t('settings.general.oneClick.description')}
									/>

									<div className='flex flex-col gap-2'>
										<OneClickSwitchButton className='w-48' fromEditor="VS Code" />
										<OneClickSwitchButton className='w-48' fromEditor="Cursor" />
									</div>
								</ErrorBoundary>
							</div>

							{/* Import/Export section */}
							<div>
								<SettingsPageHeader
									title={t('settings.general.importExport.title')}
									description={t('settings.general.importExport.description')}
								/>
									<div className='flex flex-col gap-8'>
										{/* Settings Subcategory */}
										<div className='flex flex-col gap-2 max-w-48 w-full'>
											<input key={2 * s} ref={fileInputSettingsRef} type='file' accept='.json' className='hidden' onChange={handleUpload('Settings')} />
											<VoidButtonBgDarken className='px-4 py-1 w-full' onClick={() => { fileInputSettingsRef.current?.click() }}>
											{t('settings.general.importSettings')}
											</VoidButtonBgDarken>
											<VoidButtonBgDarken className='px-4 py-1 w-full' onClick={() => onDownload('Settings')}>
											{t('settings.general.exportSettings')}
											</VoidButtonBgDarken>
											<ConfirmButton className='px-4 py-1 w-full' onConfirm={() => { voidSettingsService.resetState(); }}>
											{t('settings.general.resetSettings')}
											</ConfirmButton>
										</div>

										{/* Chats Subcategory */}
										<div className='flex flex-col gap-2 max-w-48 w-full'>
											<input key={2 * s + 1} ref={fileInputChatsRef} type='file' accept='.json' className='hidden' onChange={handleUpload('Chats')} />
											<VoidButtonBgDarken className='px-4 py-1 w-full' onClick={() => { fileInputChatsRef.current?.click() }}>
											{t('settings.general.importChats')}
											</VoidButtonBgDarken>
											<VoidButtonBgDarken className='px-4 py-1 w-full' onClick={() => onDownload('Chats')}>
											{t('settings.general.exportChats')}
											</VoidButtonBgDarken>
											<ConfirmButton className='px-4 py-1 w-full' onConfirm={() => { chatThreadsService.resetState(); }}>
											{t('settings.general.resetChats')}
											</ConfirmButton>
										</div>
									</div>
								</div>



							{/* Built-in Settings section */}
							<div>
								<SettingsPageHeader
									title={t('settings.general.builtIn.title')}
									description={t('settings.general.builtIn.description')}
								/>

									<ErrorBoundary>
										<div className='flex flex-col gap-2 justify-center max-w-48 w-full'>
											<VoidButtonBgDarken className='px-4 py-1' onClick={() => { commandService.executeCommand('workbench.action.openSettings') }}>
											{t('settings.general.builtIn.generalSettings')}
											</VoidButtonBgDarken>
											<VoidButtonBgDarken className='px-4 py-1' onClick={() => { commandService.executeCommand('workbench.action.openGlobalKeybindings') }}>
											{t('settings.general.builtIn.keyboardSettings')}
											</VoidButtonBgDarken>
											<VoidButtonBgDarken className='px-4 py-1' onClick={() => { commandService.executeCommand('workbench.action.selectTheme') }}>
											{t('settings.general.builtIn.themeSettings')}
											</VoidButtonBgDarken>
											<VoidButtonBgDarken className='px-4 py-1' onClick={() => { nativeHostService.showItemInFolder(environmentService.logsHome.fsPath) }}>
											{t('settings.general.builtIn.openLogs')}
											</VoidButtonBgDarken>
										</div>
									</ErrorBoundary>
								</div>

							{/* AI Instructions section */}
							<div className='max-w-[600px]'>
								<SettingsPageHeader
									title={t('settings.general.aiInstructions.title')}
									description={
										<ChatMarkdownRender inPTag={true} string={t('settings.general.aiInstructions.description')} chatMessageLocation={undefined} />
									}
								/>
									<ErrorBoundary>
										<AIInstructionsBox />
									</ErrorBoundary>
									{/* --- Disable System Message Toggle --- */}
									<div className='my-4'>
										<ErrorBoundary>
											<div className='flex items-center gap-x-2'>
												<VoidSwitch
													size='xs'
													value={!!settingsState.globalSettings.disableSystemMessage}
													onChange={(newValue) => {
														voidSettingsService.setGlobalSetting('disableSystemMessage', newValue);
													}}
												/>
												<span className='text-void-fg-3 text-xs pointer-events-none'>
											{t('settings.general.disableSystemMessage.label')}
												</span>
											</div>
										</ErrorBoundary>
										<div className='text-void-fg-3 text-xs mt-1'>
										{t('settings.general.disableSystemMessage.description')}
										</div>
									</div>
								</div>

							</div>
						</div>

					{/* MCP section */}
					<div className={shouldShowTab('mcp') ? `` : 'hidden'}>
						<ErrorBoundary>
							<SettingsPageHeader
								title='MCP'
								description={
									<ChatMarkdownRender inPTag={true} string={t('settings.mcp.description')} chatMessageLocation={undefined} />
								}
							/>
									<div className='my-2'>
										<VoidButtonBgDarken className='px-4 py-1 w-full max-w-48' onClick={async () => { await mcpService.revealMCPConfigFile() }}>
										{t('settings.mcp.addServer')}
										</VoidButtonBgDarken>
									</div>

									<ErrorBoundary>
										<MCPServersList />
									</ErrorBoundary>
								</ErrorBoundary>
							</div>

							{/* ---------------- SKILLS ---------------- */}
							<div className={shouldShowTab('skills') ? '' : 'hidden'}>
								<ErrorBoundary>
									<div className='flex flex-wrap items-start justify-between gap-x-4 gap-y-3 mb-4'>
										<div className='min-w-0 flex-1 basis-64'>
											<h2 className='text-void-fg-1 text-base font-semibold'>Skills</h2>
											<p className='text-void-fg-2 text-xs leading-relaxed mt-1 max-w-xl'>
											{t('settings.skills.description')}
											</p>
										</div>
										<div className='flex items-center gap-2 flex-shrink-0'>
											<VoidButtonBgDarken className='px-3 py-1 whitespace-nowrap' onClick={handleImportFromCursor}>
											<Download className='w-3.5 h-3.5 mr-1 inline' /> {t('settings.skills.importFromCursor')}
											</VoidButtonBgDarken>
											<VoidButtonBgDarken className='px-3 py-1 whitespace-nowrap' onClick={handleCreateNewSkill}>
											<Plus className='w-3.5 h-3.5 mr-1 inline' /> {t('settings.skills.new')}
											</VoidButtonBgDarken>
										</div>
									</div>
									<ErrorBoundary>
										<div className='flex items-center justify-between gap-3 flex-wrap mb-3'>
											<SkillScopeToggle scope={skillScope} onChange={setSkillScope} />
											<span className='text-void-fg-3 text-xs'>{visibleSkills.length}</span>
										</div>
										<SkillsListView
											skills={visibleSkills}
											onOpen={handleOpenSkill}
											onToggle={handleToggleSkill}
											onDelete={handleDeleteSkill}
											emptyTitle={skillScope === 'project' ? t('settings.skills.empty.projectTitle') : t('settings.skills.empty.globalTitle')}
											emptyHint={skillScope === 'project' ? t('settings.skills.empty.projectHint') : t('settings.skills.empty.globalHint')}
										/>
									</ErrorBoundary>
								</ErrorBoundary>
							</div>

							<div className={shouldShowTab('agents') ? '' : 'hidden'}>
								<ErrorBoundary>
									<div className='flex flex-wrap items-start justify-between gap-x-4 gap-y-3 mb-4'>
										<div className='min-w-0 flex-1 basis-64'>
											<h2 className='text-void-fg-1 text-base font-semibold'>Agents</h2>
											<p className='text-void-fg-2 text-xs leading-relaxed mt-1 max-w-xl'>
											{t('settings.agents.description')}
											</p>
										</div>
									</div>
									<ErrorBoundary>
										<AgentsListView agents={agents} onToggle={handleToggleAgent} />
									</ErrorBoundary>
								</ErrorBoundary>
							</div>

						</div>

					</div>
				</main>
			</div>
		</div>
	);
}
