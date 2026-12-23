/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Aster Editor. All rights reserved.
 *  Licensed under the Apache License. See LICENSE.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FeatureName } from '../../../../../../common/orbitSettingsTypes.js';
import { getModelCapabilities } from '../../../../../../common/modelCapabilities.js';
import { useAccessor, useSettingsState, useChatThreadsState, useChatThreadsStreamState } from '../../../util/services.js';

const RING_SIZE = 14;
const RING_STROKE = 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** Warn thresholds for the context ring (fraction of the model's context window). */
const WARN_FRACTION = 0.6;
const DANGER_FRACTION = 0.85;

/** Panel geometry (px): narrow text panel, anchored above the ring and kept on screen. */
const PANEL_WIDTH = 332;
const PANEL_GAP = 8;
const HIDE_DELAY_MS = 150;

const formatTokens = (tokens: number): string => Math.round(tokens).toLocaleString();
const formatCompactTokens = (tokens: number): string => {
	if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
	if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k`;
	return formatTokens(tokens);
};
const formatRate = (tokensPerSecond: number): string =>
	`${tokensPerSecond >= 10 ? Math.round(tokensPerSecond) : Math.round(tokensPerSecond * 10) / 10} tok/s`;

const ringColorFor = (fraction: number): string => {
	if (fraction >= DANGER_FRACTION) return 'var(--vscode-errorForeground, #f14c4c)';
	if (fraction >= WARN_FRACTION) return 'var(--void-warning, #cca700)';
	return 'var(--void-fg-3)';
};

/**
 * Circular context-window indicator for the chat composer.
 *
 * Hover / focus / click opens a narrow, text-only detail panel (context used & limit, usage %,
 * the previous completed reply's tok/s, compaction count and current turn).
 *
 * The panel is portal-rendered into the document body and positioned with inline
 * `position: fixed` styles. It cannot live inside the composer (which clips overflow), and a body
 * portal keeps its fixed coordinates in the same viewport space used by getBoundingClientRect.
 */
export const ContextUsageIndicator = ({ featureName, threadId, className }: {
	featureName: FeatureName;
	threadId?: string;
	className?: string;
}) => {
	const accessor = useAccessor();
	const chatThreadsService = accessor.get('IChatThreadService');
	const settingsState = useSettingsState();
	const threadsState = useChatThreadsState();

	// Stream notifications re-render the panel, while the service caps the context estimate
	// at one refresh every five seconds. This lets the ring grow without updating per token.
	useChatThreadsStreamState(threadId ?? '');

	const [open, setOpen] = useState(false);
	// The panel uses inline styles, so it can live at the document body without scoped Tailwind
	// selectors. This keeps fixed viewport coordinates independent from workbench layout ancestors.
	const [portalHost, setPortalHost] = useState<HTMLElement | null>(null);
	const [panelPos, setPanelPos] = useState<{ left: number; bottom?: number; top?: number; maxHeight: number } | null>(null);
	const anchorEl = useRef<HTMLElement | null>(null);
	const panelRef = useRef<HTMLDivElement | null>(null);
	const hideTimer = useRef<number | undefined>(undefined);

	const anchorRef = useCallback((el: HTMLElement | null) => {
		anchorEl.current = el;
		if (el) setPortalHost(el.ownerDocument.body);
	}, []);

	const cancelHideTimer = useCallback(() => {
		if (hideTimer.current !== undefined) {
			clearTimeout(hideTimer.current);
			hideTimer.current = undefined;
		}
	}, []);

	const cancelHide = useCallback(() => {
		cancelHideTimer();
		setOpen(true);
	}, [cancelHideTimer]);

	const scheduleHide = useCallback(() => {
		cancelHideTimer();
		hideTimer.current = window.setTimeout(() => setOpen(false), HIDE_DELAY_MS);
	}, [cancelHideTimer]);

	useEffect(() => () => cancelHideTimer(), [cancelHideTimer]);

	// Position the panel above the ring, clamped to the viewport so it can never be cut off.
	useEffect(() => {
		if (!open) { setPanelPos(null); return; }
		const win = portalHost?.ownerDocument.defaultView;
		const update = () => {
			const el = anchorEl.current;
			if (!win || !el) return;
			const rect = el.getBoundingClientRect();
			const above = rect.top - PANEL_GAP;
			const below = win.innerHeight - rect.bottom - PANEL_GAP;
			const placeAbove = above >= 420 || above >= below;
			setPanelPos({
				left: Math.max(PANEL_GAP, Math.min(rect.left, win.innerWidth - PANEL_WIDTH - PANEL_GAP)),
				...(placeAbove ? { bottom: win.innerHeight - above } : { top: rect.bottom + PANEL_GAP }),
				maxHeight: Math.max(0, Math.min(420, (placeAbove ? above : below) - PANEL_GAP)),
			});
		};
		update();
		win?.addEventListener('resize', update);
		win?.addEventListener('scroll', update, true);
		return () => {
			win?.removeEventListener('resize', update);
			win?.removeEventListener('scroll', update, true);
		};
	}, [open, portalHost]);

	// No thread → nothing to describe (e.g. Quick Edit and message-edit composers).
	if (!threadId) return null;

	const selection = settingsState.modelSelectionOfFeature[featureName];
	const capabilities = selection
		? getModelCapabilities(selection.providerName, selection.modelName, settingsState.overridesOfModel)
		: undefined;
	const contextWindow = capabilities?.contextWindow;
	const usage = chatThreadsService.getThreadContextTokens(threadId);
	const speed = chatThreadsService.getThreadGenerationSpeed(threadId);
	const thread = threadsState.allThreads[threadId];
	const currentTurn = thread?.messages.reduce((count, message) => count + (message.role === 'user' ? 1 : 0), 0) ?? 0;
	const compactionCount = thread?.compaction?.compactionCount ?? 0;
	const hasContextInfo = usage !== undefined || (contextWindow !== undefined && contextWindow > 0);
	const hasSpeedInfo = speed !== undefined;
	const summary = thread?.taskUsage?.usage ?? thread?.usageSummary;
	const taskId = thread?.taskUsage?.taskId;
	const hasRequestSummary = summary !== undefined;
	if (!hasContextInfo && !hasSpeedInfo && !hasRequestSummary) return null;

	const fraction = usage && contextWindow && contextWindow > 0
		? Math.min(1, Math.max(0, usage.tokens / contextWindow))
		: 0;
	const strokeColor = ringColorFor(fraction);
	const dashOffset = RING_CIRCUMFERENCE * (1 - fraction);
	const percent = usage && contextWindow && contextWindow > 0
		? Math.round((usage.tokens / contextWindow) * 100)
		: undefined;
	const isChinese = settingsState.globalSettings.settingsLanguage?.toLowerCase().startsWith('zh') ?? false;
	const reportedTokenTotal = (tokens: number, reportedRequests: number | undefined) => {
		const reportCount = reportedRequests ?? 0;
		if (reportCount === 0) return isChinese ? `未上报（0/${summary?.requestCount ?? 0} 次请求）` : `not reported (0/${summary?.requestCount ?? 0} requests)`;
		const requestCount = summary?.requestCount ?? reportCount;
		return `${formatCompactTokens(tokens)} tokens (${reportCount}/${requestCount} ${isChinese ? '次请求' : 'requests'})`;
	};
	const topToolNames = Object.entries(summary?.toolExecutionByName ?? {})
		.sort((a, b) => b[1].callCount - a[1].callCount)
		.slice(0, 4)
		.map(([name, stats]) => `${name} × ${stats.callCount}`)
		.join(', ');

	const contextText = usage ? `${formatCompactTokens(usage.tokens)} tokens` : '—';
	const rows = [
		{ label: isChinese ? '上下文占用' : 'Context used', value: contextText },
		{ label: isChinese ? '上下文上限' : 'Context limit', value: contextWindow && contextWindow > 0 ? `${formatCompactTokens(contextWindow)} tokens` : '—' },
		{ label: isChinese ? '占用比例' : 'Usage', value: percent === undefined ? '—' : `${percent}%` },
		...(summary ? [
			{ label: taskId === undefined ? (isChinese ? '本线程' : 'Thread') : (isChinese ? `当前任务 · #${taskId}` : `Current task · #${taskId}`), value: `${formatTokens(summary.requestCount)}${isChinese ? ' 次请求' : ' requests'}` },
			{ label: isChinese ? '模型请求总耗时' : 'Model request time', value: `${(summary.requestDurationMs / 1000).toFixed(1)}s` },
			{ label: isChinese ? '首 token 平均等待' : 'Average first-token wait', value: summary.firstTokenCount > 0 ? `${(summary.firstTokenWaitMs / summary.firstTokenCount / 1000).toFixed(1)}s` : '—' },
			{ label: isChinese ? '上报输入 token' : 'Reported input tokens', value: reportedTokenTotal(summary.inputTokens, summary.inputTokenRequestCount) },
			{ label: isChinese ? '未缓存输入' : 'Uncached input', value: reportedTokenTotal(summary.uncachedInputTokens ?? 0, summary.uncachedInputRequestCount ?? 0) },
			{ label: isChinese ? '上报缓存读取' : 'Reported cached input', value: reportedTokenTotal(summary.cacheReadTokens, summary.cacheReadTokenRequestCount) },
			{ label: isChinese ? '上报缓存写入' : 'Reported cache write', value: reportedTokenTotal(summary.cacheWriteTokens, summary.cacheWriteTokenRequestCount) },
			{ label: isChinese ? '上报输出 token' : 'Reported output tokens', value: reportedTokenTotal(summary.outputTokens, summary.outputTokenRequestCount) },
			{ label: isChinese ? '工具调用 / 错误' : 'Tool calls / errors', value: `${formatTokens(summary.toolCallCount)} / ${formatTokens(summary.toolErrorCount)}` },
			{ label: isChinese ? '工具耗时 / 结果大小' : 'Tool time / result size', value: `${(summary.toolExecutionDurationMs / 1000).toFixed(1)}s / ${formatCompactTokens(summary.toolResultChars)} chars` },
			{ label: isChinese ? '只读 / 写入工具' : 'Read-only / mutating tools', value: `${formatTokens(summary.readOnlyToolExecutionCount)} / ${formatTokens(summary.mutatingToolExecutionCount)}` },
			{ label: isChinese ? '新增 lint 错误' : 'New lint errors', value: formatTokens(summary.lintErrorCount ?? 0) },
			...(summary.estimatedCostRequestCount > 0 ? [{ label: isChinese ? '估算费用' : 'Estimated cost', value: `$${summary.estimatedCostUsd.toFixed(4)} (${summary.estimatedCostRequestCount}/${summary.requestCount} ${isChinese ? '次请求' : 'requests'})` }] : []),
			{ label: isChinese ? '重试 / 失败' : 'Retries / failures', value: formatTokens(summary.retryCount) + ' / ' + formatTokens(summary.failedRequestCount) },
			...(topToolNames ? [{ label: isChinese ? '常用工具' : 'Frequent tools', value: topToolNames }] : []),
			...(taskId !== undefined && thread?.usageSummary ? [{ label: isChinese ? '本线程请求总数' : 'Thread requests', value: formatTokens(thread.usageSummary.requestCount) }] : []),
			...(summary.requestDetails ?? []).slice(-4).reverse().map(detail => ({
				label: `#${detail.requestNumber ?? '—'} ${detail.provider}/${detail.model}${detail.effort ? ` · ${detail.effort}` : ''}`,
				value: [
					isChinese && detail.status ? ({ running: '进行中', completed: '已完成', failed: '失败', aborted: '已停止' })[detail.status] : detail.status,
					detail.durationMs === undefined ? '—' : `${(detail.durationMs / 1000).toFixed(1)}s`,
					detail.inputTokens === undefined ? 'tokens —' : `in ${formatCompactTokens(detail.inputTokens)} · cache ${detail.cacheReadTokens === undefined ? '—' : formatCompactTokens(detail.cacheReadTokens)} · out ${detail.outputTokens === undefined ? '—' : formatCompactTokens(detail.outputTokens)}`,
					detail.cacheDiagnostics?.reason,
				].filter(Boolean).join(' · '),
			})),
		] : []),
		{ label: isChinese ? '上次回复速度' : 'Last reply speed', value: speed && speed > 0 ? `~${formatRate(speed)}` : '—' },
		{ label: isChinese ? '压缩次数' : 'Compactions', value: formatTokens(compactionCount) },
		{ label: isChinese ? '当前轮次' : 'Current turn', value: formatTokens(currentTurn) },
		{
			label: isChinese ? '数据来源' : 'Source',
			value: usage?.source === 'provider'
				? (isChinese ? '模型上报' : 'Provider')
				: usage?.source === 'mixed'
					? (isChinese ? '上报 + 实时估算' : 'Provider + live estimate')
					: usage?.source === 'estimated'
						? (isChinese ? '消息长度估算' : 'Estimated')
						: '—',
		},
	];
	const accessibleLabel = percent === undefined
		? `${isChinese ? '上下文占用' : 'Context used'}: ${contextText}`
		: `${isChinese ? '上下文占用' : 'Context used'}: ${contextText} (${percent}%)`;

	return (
		<>
			<span
				ref={anchorRef}
				className={`inline-flex items-center justify-center shrink-0 cursor-default outline-none rounded-full text-void-fg-3 hover:text-void-fg-2 focus-visible:ring-1 focus-visible:ring-[var(--vscode-focusBorder)] transition-colors ${className ?? ''}`}
				style={{ width: RING_SIZE + 4, height: RING_SIZE + 4 }}
				role='button'
				aria-expanded={open}
				aria-label={`${accessibleLabel}. ${isChinese ? '悬浮或点击查看详情。' : 'Hover or click for details.'}`}
				tabIndex={0}
				onMouseEnter={cancelHide}
				onMouseLeave={scheduleHide}
				onFocus={cancelHide}
				onBlur={scheduleHide}
				onClick={cancelHide}
				onKeyDown={(event) => {
					if (event.key === 'Escape') setOpen(false);
					if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); cancelHide(); }
					if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
						event.preventDefault();
						panelRef.current?.scrollBy(0, event.key === 'ArrowDown' ? 64 : -64);
					}
				}}
			>
				<svg
					width={RING_SIZE}
					height={RING_SIZE}
					viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
					aria-hidden='true'
					focusable='false'
				>
					<circle
						cx={RING_SIZE / 2}
						cy={RING_SIZE / 2}
						r={RING_RADIUS}
						fill='none'
						stroke='currentColor'
						strokeOpacity={0.3}
						strokeWidth={RING_STROKE}
					/>
					{fraction > 0 && (
						<circle
							cx={RING_SIZE / 2}
							cy={RING_SIZE / 2}
							r={RING_RADIUS}
							fill='none'
							stroke={strokeColor}
							strokeWidth={RING_STROKE}
							strokeLinecap='round'
							strokeDasharray={RING_CIRCUMFERENCE}
							strokeDashoffset={dashOffset}
							transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
						/>
					)}
				</svg>
			</span>
			{open && portalHost && panelPos && createPortal(
				<div
					ref={panelRef}
					role='status'
					onMouseEnter={cancelHide}
					onMouseLeave={scheduleHide}
					style={{
						// Inline styles on purpose: the portal lives outside the scoped Tailwind
						// stylesheet, so utility classes would not apply.
						position: 'fixed',
						left: panelPos.left,
						bottom: panelPos.bottom,
						top: panelPos.top,
						width: PANEL_WIDTH,
						maxWidth: `calc(100vw - ${2 * PANEL_GAP}px)`,
						maxHeight: panelPos.maxHeight,
						overflowWrap: 'anywhere',
						overflowY: 'auto',
						zIndex: 999999,
						boxSizing: 'border-box',
						padding: '10px 12px',
						borderRadius: 8,
						border: '1px solid var(--void-border-3, var(--vscode-editorWidget-border, rgba(128,128,128,.45)))',
						background: 'var(--void-bg-3, var(--vscode-editorWidget-background, #1e1e1e))',
						color: 'var(--void-fg-1, var(--vscode-foreground, #ccc))',
						boxShadow: '0 8px 24px rgba(0,0,0,.35)',
						fontSize: 11,
						lineHeight: '16px',
						pointerEvents: 'auto',
					}}
				>
					{rows.map((row, index) => (
						<div
							key={row.label}
							style={{
								display: 'flex',
								alignItems: 'baseline',
								justifyContent: 'space-between',
								gap: 12,
								paddingTop: index === 3 ? 6 : 0,
								marginTop: index === 3 ? 6 : 0,
								borderTop: index === 3 ? '1px solid var(--void-border-3, rgba(128,128,128,.3))' : 'none',
							}}
						>
							<span style={{ color: 'var(--void-fg-3, var(--vscode-descriptionForeground, #999))' }}>{row.label}</span>
							<span style={{ fontVariantNumeric: 'tabular-nums', textAlign: 'right', minWidth: 0, maxWidth: '60%' }}>{row.value}</span>
						</div>
					))}
				</div>,
				portalHost,
			)}
		</>
	);
};
