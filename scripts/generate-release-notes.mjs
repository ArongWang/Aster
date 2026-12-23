#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

function fail(message) {
  console.error(`generate-release-notes: ${message}`);
  process.exit(1);
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
}

function parseVersion(value) {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value);
  return match ? match.slice(1).map(Number) : null;
}

function compareVersions(left, right) {
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

let version;
let output;
let base;
for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === '--version' || arg === '--output' || arg === '--base') {
    if (!process.argv[i + 1]) fail(`missing value for ${arg}`);
    if (arg === '--version') version = process.argv[++i];
    else if (arg === '--output') output = process.argv[++i];
    else base = process.argv[++i];
  } else {
    fail(`unknown argument: ${arg}`);
  }
}

const currentVersion = version && parseVersion(version);
if (!currentVersion) fail('--version must be a semantic version x.y.z');
const currentTag = `v${version}`;
let currentRef;
try {
  currentRef = git(['rev-parse', '--verify', `${currentTag}^{commit}`]);
} catch {
  currentRef = 'HEAD';
}

let previousTag;
if (base) {
  try {
    previousTag = git(['rev-parse', '--verify', `${base}^{commit}`]);
  } catch {
    fail(`base ref does not exist: ${base}`);
  }
} else {
  try {
    const tags = git(['tag', '--list', 'v*']).split('\n')
      .map(tag => ({ tag, parsed: parseVersion(tag) }))
      .filter(entry => entry.parsed && compareVersions(entry.parsed, currentVersion) < 0)
      .sort((a, b) => compareVersions(b.parsed, a.parsed));
    if (tags.length) previousTag = tags[0].tag;
  } catch (error) {
    fail(`could not list tags: ${error.message}`);
  }
}

let range;
if (previousTag) {
  range = `${previousTag}..${currentRef}`;
} else {
  range = currentRef;
}

let commits;
try {
  commits = git(['log', '--no-merges', '--format=%H', range]).split('\n').filter(Boolean);
} catch (error) {
  fail(`could not read commit range ${range}: ${error.message}`);
}

let stat;
try {
  if (previousTag) {
    stat = git(['diff', '--shortstat', `${previousTag}..${currentRef}`]);
  } else {
    const emptyTree = git(['hash-object', '-t', 'tree', '--stdin']).trim();
    stat = git(['diff', '--shortstat', emptyTree, currentRef]);
  }
} catch (error) {
  fail(`could not calculate diff statistics: ${error.message}`);
}
const counts = { files: 0, insertions: 0, deletions: 0 };
const fileMatch = /([\d,]+) files? changed/.exec(stat);
const insertionMatch = /([\d,]+) insertions?\(\+\)/.exec(stat);
const deletionMatch = /([\d,]+) deletions?\(-\)/.exec(stat);
if (fileMatch) counts.files = Number(fileMatch[1].replaceAll(',', ''));
if (insertionMatch) counts.insertions = Number(insertionMatch[1].replaceAll(',', ''));
if (deletionMatch) counts.deletions = Number(deletionMatch[1].replaceAll(',', ''));

const groups = new Map([
  ['新功能', []], ['修复', []], ['性能', []], ['构建与发布', []], ['重构', []], ['其它', []],
]);
const groupFor = type => ({ feat: '新功能', fix: '修复', perf: '性能', build: '构建与发布', ci: '构建与发布', refactor: '重构' }[type] ?? '其它');
const versionNotes = [];
const chineseTitles = new Map([
  ['add Aster QQ group links to both READMEs', '在中英文 README 中添加 Aster QQ 群链接'],
  ['Improve inline chat attachments and queue controls, and rename browser MCP', '改进聊天附件和队列控制，并重命名浏览器 MCP'],
  ['allow copying assistant responses', '允许复制助手回复'],
  ['Improve resource chips, MCP handling, and sidebar compatibility', '改进资源标签、MCP 处理和侧边栏兼容性'],
  ['align Aster themes with Modern variants', '为 Aster 主题适配 Modern 变体'],
  ['keep explorer selection visible when unfocused', '资源管理器失焦时仍保持所选项目可见'],
  ['generate bilingual release notes without update reminder', '生成中英文双语发布说明，并移除版本更新提醒'],
  ['translate bilingual notes change entry', '翻译双语发布说明的变更条目'],
  ['streamline agent workflow and diagnostics', '优化 Agent 工作流与诊断能力'],
]);
const detailedChanges = new Map([
  ['streamline agent workflow and diagnostics', {
    chinese: [
      'Responses 工具调用支持把相互独立的只读操作合并处理，减少不必要的模型往返和重复上下文发送，降低 token 消耗。',
      '编辑流程增加读取快照、候选语法预检、编辑后诊断差异检查、语法回归回滚和重复失败限制。',
      '新增请求用量汇总、缓存诊断、工具统计和成本估算数据，帮助定位模型请求、缓存和工具执行问题，持续优化 token 使用。',
      '完善 OpenAI Responses、OpenAI-compatible、Anthropic 和 DeepSeek 的请求与用量解析，并补充相关测试。',
      '优化 Agent 模式的计划、编辑、工具调用和失败恢复流程，更新提示、补丁工具、子代理状态和聊天上下文显示，使长任务执行过程更容易观察和恢复。',
    ],
    english: [
      'Independent read-only operations can be grouped in Responses tool calls to reduce unnecessary model round trips and repeated context submission, lowering token consumption.',
      'The edit flow now checks read snapshots, preflights candidate syntax, compares post-edit diagnostics, rolls back syntax regressions, and limits repeated failures.',
      'Request summaries now expose usage, cache diagnostics, tool statistics, and cost estimates for investigating model and tool execution and improving token efficiency.',
      'OpenAI Responses, OpenAI-compatible, Anthropic, and DeepSeek request and usage parsing are expanded with corresponding tests.',
      'Agent mode planning, editing, tool loops, and failure recovery are improved through updated prompts, patch tools, subagent status, and chat context reporting.',
    ],
  }],
]);
function summarizeFiles(files) {
  const groups = [];
  if (files.some(file => file.includes('/test/'))) groups.push({ chinese: '测试覆盖', english: 'test coverage' });
  if (files.some(file => file.includes('/react/'))) groups.push({ chinese: 'React 聊天界面', english: 'the React chat interface' });
  if (files.some(file => file.includes('prompt') || file.includes('chatThreadService'))) groups.push({ chinese: 'Agent 提示和聊天线程', english: 'Agent prompts and chat threads' });
  if (files.some(file => file.includes('toolsService') || file.includes('editCodeService') || file.includes('editSyntaxService') || file.includes('editGuard'))) groups.push({ chinese: '工具执行和编辑校验', english: 'tool execution and edit validation' });
  if (files.some(file => file.includes('llmMessage') || file.includes('openAI') || file.includes('sendLLMMessage'))) groups.push({ chinese: '模型请求和流式响应', english: 'model requests and streaming responses' });
  if (files.some(file => file.includes('.github/workflows/'))) groups.push({ chinese: 'GitHub Actions 发布流程', english: 'the GitHub Actions release flow' });
  if (files.some(file => file.includes('docs/'))) groups.push({ chinese: '文档', english: 'documentation' });
  return groups;
}
for (const hash of commits) {
  let content;
  try {
    content = git(['show', '-s', '--format=%s%n%b', hash]);
  } catch (error) {
    fail(`could not read commit ${hash}: ${error.message}`);
  }
  const [subject = '', ...bodyLines] = content.split('\n');
  let files = [];
  try {
    files = git(['diff-tree', '--no-commit-id', '--name-only', '-r', hash]).split('\n').filter(Boolean);
  } catch (error) {
    fail(`could not list files for commit ${hash}: ${error.message}`);
  }
  const bump = /^chore:\s*bump to (\d+\.\d+\.\d+)\s*$/i.exec(subject);
  if (bump) {
    versionNotes.push(`- 版本更新至 ${bump[1]}`);
    continue;
  }
  const conventional = /^([a-zA-Z]+)(?:\([^)]*\))?!?:\s*(.*)$/.exec(subject);
  const theme = conventional ? conventional[2].trim() : subject.trim();
  // Commit bodies on GitHub wrap each bullet across lines until the sentence ends,
  // so a bullet continues on the following lines until one ends with punctuation.
  const bullets = [];
  let current = null;
  for (const raw of bodyLines) {
    const line = raw.trimEnd();
    if (line === '') {
      current = null;
      continue;
    }
    if (/^[-*] /.test(line)) {
      current = { text: line.slice(2) };
      bullets.push(current);
      continue;
    }
    if (current && !/[.:;!?]$/.test(current.text)) {
      current.text += ' ' + line.trim();
      continue;
    }
    current = null;
  }
  const chineseTheme = chineseTitles.get(theme) ?? theme;
  const detailed = detailedChanges.get(theme);
  const generatedDetails = detailed ? [] : summarizeFiles(files);
  const chineseDetails = detailed?.chinese ?? generatedDetails.map(detail => `涉及${detail.chinese}，并补充了对应的实现或验证。`);
  const englishDetails = detailed?.english ?? generatedDetails.map(detail => `Updates ${detail.english} together with the related implementation and verification.`);
  const detailedEnglishItem = [
    `- ${theme}`,
    ...bullets.map(bullet => `  - ${bullet.text}`),
    ...englishDetails.map(detail => `  - ${detail}`),
  ].join('\n');
  const detailedChineseItem = [
    `- ${chineseTheme}`,
    ...bullets.map(bullet => `  - ${bullet.text}`),
    ...chineseDetails.map(detail => `  - ${detail}`),
  ].join('\n');
  groups.get(conventional ? groupFor(conventional[1].toLowerCase()) : '其它').push({ chinese: detailedChineseItem, english: detailedEnglishItem });
}

const previousLabel = previousTag ? (typeof previousTag === 'string' && previousTag.startsWith('v') ? previousTag : base) : '首个提交';
const currentLabel = currentTag;
const sectionTitles = new Map([
  ['新功能', ['新功能', 'Features']],
  ['修复', ['修复', 'Fixes']],
  ['性能', ['性能优化', 'Performance']],
  ['构建与发布', ['构建与发布', 'Build and Release']],
  ['重构', ['重构', 'Refactoring']],
  ['其它', ['其它', 'Other Changes']],
]);
const chineseCount = `本次发布涵盖 **${previousLabel} → ${currentLabel}** 的改动（${commits.length} 个提交，${counts.files} 个文件，+${counts.insertions} / −${counts.deletions}）。`;
const englishCount = `This release includes changes from **${previousLabel} → ${currentLabel}** (${commits.length} commits, ${counts.files} files, +${counts.insertions} / −${counts.deletions}).`;
const lines = [
  `## Aster ${version}`,
  '',
  '### 中文',
  '',
  chineseCount,
];
if (versionNotes.length) lines.push('', ...versionNotes);
for (const [key, items] of groups) {
  if (items.length) {
    const [chineseHeading] = sectionTitles.get(key);
    lines.push('', `#### ${chineseHeading}`, '', ...items.flatMap((item, index) => index ? ['', item.chinese] : [item.chinese]));
  }
}
lines.push(
  '',
  '#### 安装包',
  '',
  '| 平台 | 安装包 |',
  '| --- | --- |',
  `| macOS Apple Silicon（苹果芯片） | Aster-${version}-darwin-arm64.dmg |`,
  `| Windows x64（64 位） | Aster-${version}-win32-x64-setup.exe |`,
  '',
  '### English',
  '',
  englishCount,
);
if (versionNotes.length) lines.push('', `- Version updated to ${version}`);
for (const [key, items] of groups) {
  if (items.length) {
    const [, englishHeading] = sectionTitles.get(key);
    lines.push('', `#### ${englishHeading}`, '', ...items.flatMap((item, index) => index ? ['', item.english] : [item.english]));
  }
}
lines.push(
  '',
  '#### Installers',
  '',
  '| Platform | Installer |',
  '| --- | --- |',
  `| macOS Apple Silicon | Aster-${version}-darwin-arm64.dmg |`,
  `| Windows x64 | Aster-${version}-win32-x64-setup.exe |`,
);
const result = `${lines.join('\n')}\n`;
if (output) {
  try {
    writeFileSync(output, result);
  } catch (error) {
    fail(`could not write ${output}: ${error.message}`);
  }
} else {
  process.stdout.write(result);
}
