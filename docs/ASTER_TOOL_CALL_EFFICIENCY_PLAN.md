# Aster 工具调用效率与改动成功率优化方案

## 目标

降低 Agent 任务的模型请求数、未缓存输入 token 和等待时间，同时减少工具失败、错误补丁及后续修复请求。优化不得降低最终改动正确率，不得让写入类工具并发执行，也不得静默覆盖用户已有内容。

实施时以同模型、同 provider、同 reasoning effort、同工作区快照的前后对照为准。单看界面中的上下文占用百分比或工具次数，不能代替任务级累计数据。

## 当前实现状态（2026-12-22）

第一批实现包含 Responses 并行工具调用、官方 OpenAI HTTPS Responses endpoint 上的 GPT-6.2+ developer 前缀路由、GPT-5.6+ cache comparison diagnostics、DeepSeek 缓存 usage fallback，以及聊天线程请求与工具汇总。编辑工具增加了读取快照检查、候选语法预检、编辑后诊断差异检查、语法回归回滚和同类失败次数限制。计费估算只对已知模型费率计算，并按 provider 处理缓存 token。

已验证 React 构建、客户端编译和相关单元测试。当前线程汇总可以显示请求数、总时长、首 token 平均等待、provider 上报 token、工具统计和重试/失败；request ID、provider、model、effort、成本估算和缓存诊断保存在最近请求详情中。费用尚未显示在 UI。该实现还没有覆盖每请求 token/耗时明细、turn/task ID 归因、完整的 endpoint capability registry 或跨 provider 对照，因此不能据此宣称满足本方案全部验收。

后续仍未完成的项目包括：按 task ID 汇总与逐请求完整诊断；包含最终图片和工具 schema 的实际预请求估算、任务累计预算、工具输出控制及成本盈亏驱动压缩；更广的 provider-specific usage/capability 验证；reasoning effort 对照实验。实施时应逐项补充调用路径证据与测试，不应把当前单次任务结果外推到其他 provider。

## 已有基线

2026-12-22 一次本地任务的费用导出包含 44 条 Responses 请求，时间为 09:54:36 至 10:06:13（UTC+8），模型均为 gpt-6.3-astra，reasoning effort 均为 XHigh。监控任务最终只改了路由文件中的一个菜单标题。

| 指标 | 基线 |
|---|---:|
| 模型请求 | 44 |
| 未缓存输入 | 1,045,895 tokens |
| 缓存读取 | 1,847,792 tokens |
| 输入合计 | 2,893,687 tokens |
| 输出 | 16,344 tokens |
| Original Cost | 9.7600368 |
| Billed Cost | 0.78080293 |
| Rate Multiplier | 0.08 |
| 缓存读取为零的请求 | 14 |
| 首 token 等待超过 10 秒的请求 | 10 |
| 完整请求超过 30 秒的请求 | 4，最长 67.398 秒 |

CSV 没有 thread ID。最后一条请求的未缓存输入与缓存读取合计为 81,008 tokens，与编辑器结束时显示的约 81.1k 相符，因此这批记录与被监控任务高度吻合。初始和中途观察到的约 50.4k、66.5k 上下文也能在记录中找到对应请求。

费用 CSV 没有币种字段，文档中的成本数值沿用导出值，不附加美元或人民币单位。输入合计按该文件的未缓存输入与缓存读取两列相加。

14 条缓存读取为零的记录合计 837,059 个未缓存输入 token，Original Cost 为 6.906112。09:58:38 至 10:01:56 连续 9 条均没有缓存读取，合计 635,779 个未缓存输入 token、3,875 个输出 token、Original Cost 为 5.241232。该时段与补丁、CRLF 检查及路由恢复过程大致重合。CSV 没有请求错误或线程标识，不能把每条费用精确分配到某一步。

监控中曾观察到一次流中断、一次 Shell 等待超时，以及补丁修复期间暂时出现 27 和 30 个 Problems。结束时 Aster 显示 Problems 为 0，diff 统计为单文件单行变更，并报告 lint 与 CRLF-aware diff 检查通过。

## 模型版本与 provider 适用范围

本次费用数据只覆盖 gpt-6.3-astra 的 Responses 请求，不能证明其他模型有相同缓存缺陷。应将跨模型问题与缓存协议问题分开处理。

| 范围 | Aster 当前行为 | 方案适用性 |
|---|---|---|
| 所有支持工具调用的模型 | 每批工具执行后重新请求模型，并重新准备当前对话、工具定义和运行上下文。工具数量、失败恢复、历史长度和 reasoning effort 会影响请求数、token 与时间。 | 全 provider 共用优化 |
| OpenAI Responses，GPT-6.2 及之后 | 当前 Responses builder 把 system/developer 内容放进顶层 instructions。OpenAI 文档说明该版本的顶层 instructions 位于缓存输入之后，按未缓存输入计费。 | 只对符合该模型/API 语义的 Responses 请求调整指令位置 |
| OpenAI Responses，GPT-5.6 及之后但早于 GPT-6.2 | OpenAI 提供自动缓存路由。GPT-6.2 的 instructions 规则不能未经验证地套到这一段版本。 | 保持稳定输入前缀，依据该版本文档和 usage 判断 |
| OpenAI 模型，早于 GPT-5.6 | 缓存路由行为不同。可在 provider 支持时使用稳定 prompt_cache_key，但这不减少每轮重新生成的上下文 token。 | 仅对支持的 endpoint 开启 |
| Anthropic Messages | Aster 已在 system、工具定义和部分对话尾部消息上设置 cache_control，并解析 cache read/write usage。 | 保留现有断点，检查缓存读取、写入和前缀稳定性，不重复实现 |
| DeepSeek Chat Completions | Aster 每轮发送完整 messages；DeepSeek 具有按前缀匹配的自动缓存，并返回 prompt_cache_hit_tokens / prompt_cache_miss_tokens。该路径没有 Responses 路径里的 parallel_tool_calls=false。 | 检查前缀变化与实际 cache usage，确认 adapter 能读取标准缓存字段，使用独立的并行和缓存策略 |
| 其他 OpenAI-compatible 网关 | 模型名称不足以说明网关是否支持 Responses、并行调用或缓存字段。 | 按 endpoint/provider capability 和实际 usage 选择策略，未知时不假设缓存命中 |

切换模型不能消除共用工具循环和历史重发。缓存命中主要降低缓存部分的计费单价，缓存 token 仍计入输入使用量。不同模型的单价、reasoning effort 语义和 provider 缓存能力也不同，跨模型比较费用必须拆开统计。

这次记录里的高请求数并非由 gpt-6.3-astra 独有。Agent 循环在工具结果写回后会再次调用模型，并为下一轮重新准备当前对话。Responses、Chat Completions 和 Anthropic Messages 都需要把新上下文交给模型。模型缓存可以降低一部分重用前缀的费用，但不能让模型免于生成下一步，也不会把缓存 token 从使用量中抹掉。大上下文窗口还会让现有按 contextWindow 75% 触发的摘要更晚发生。

本节的 provider 判断依据为 OpenAI Prompt Caching 和 Function Calling 文档、Anthropic Prompt Caching 文档、DeepSeek Context Caching 文档。后续修改必须按实际 provider 请求格式验证，不得只按模型名称套用单一策略。

## 方案原则

1. 先增加可归因的数据，再调整调用策略。
2. 并行只作用于独立只读操作。写入、审批和有依赖关系的操作保持串行。
3. 提示缓存优化与 token 用量优化分开验收。缓存读取仍计入输入 token 使用量，只是计费单价较低。
4. 失败修复必须有次数上限和回滚路径。同一个错误不得无限触发模型请求。
5. 保留用户手动选择 reasoning effort 的能力，不静默降低用户指定档位。
6. 为 OpenAI 原生 Responses API 和兼容网关保留能力差异，未确认兼容的参数不得无条件发送。

## P0：增加按任务汇总的诊断

### 改动位置

- LLM 请求入口和 provider 请求层，优先复用现有 metrics/logging service。
- Agent 工具循环和工具执行结果汇总。
- 用量导出或诊断视图，保证一项用户任务可以汇总到同一个 task ID。

### 实施步骤

1. 每次模型请求生成本地 request ID，并关联 thread ID、turn sequence、请求序号和 attempt 序号。不要把本地 thread ID 或诊断内容发送给 provider。
2. 记录 provider、模型、reasoning effort、endpoint 类型、开始时间、首 token 时间、结束时间和终止原因。
3. 记录 provider 返回的 input tokens、cached input tokens、output tokens、cache creation tokens。provider 未返回的字段保持为空，不推算为零。
4. 记录本轮工具数量、工具名称、工具结果字符数、只读或写入分类、工具执行时长、工具错误和 lint 错误数。
5. 在任务结束时汇总模型请求数、总输入 token、总缓存 token、总输出 token、请求时长分布、重试数、工具错误数和费用字段。
6. 只记录计数、耗时、模型名和错误类别。不要记录提示正文、工具输出正文、密钥或未必要的完整路径。

### 验收

- 一项任务的所有模型请求能用 task ID 归组。
- provider 缺失 usage 时不会把缓存或 token 误记为零。
- 单次请求数与导出的 API 请求条数一致。
- 诊断日志不含提示正文、工具结果正文或凭证。

## P1：减少独立工具调用产生的模型往返

### 改动位置

- [sendLLMMessage.impl.ts](../src/vs/workbench/contrib/orbit/electron-main/llmMessage/sendLLMMessage.impl.ts)
- [chatThreadService.ts](../src/vs/workbench/contrib/orbit/browser/chatThreadService.ts)
- Responses 请求构造的单元测试。
- 建议新增 src/vs/workbench/contrib/orbit/test/common/openAIResponsesRequest.test.ts。

### 实施步骤

1. 移除 Responses 路径无条件发送 parallel_tool_calls=false 的行为。对支持并行函数调用的模型发送 true，或省略该字段以使用 provider 默认值。
2. 增加 model/provider capability 或可覆盖设置。标准 Responses provider 默认支持并行，已确认不支持的兼容网关可显式关闭。
3. 如果兼容网关因并行参数返回明确的参数错误，最多降级重试一次，并在本地记录该 endpoint 不支持并行。不得对所有错误都降级重试。
4. 保留现有本地执行策略。Builtin 只读工具、标记为只读的 MCP 工具和只读 sub-agent 可并发，最大并发仍受现有限制。写入、审批和依赖前一操作结果的工具继续顺序执行。
5. 调整 Agent 提示，让模型把互相独立的 Grep、Glob、Read 等操作合并成一批。提示应继续要求先收集足够上下文，再执行依赖前序结果的修改。
6. 一次响应若返回多个工具调用，仍为每个工具调用保存独立 ID、参数、结果和错误。确保工具结果按 ID 回填，不能因为并行完成顺序不同而配错结果。

### 验收

- 三个互相独立的只读调用可以在一次模型响应中返回并发执行。
- 写入工具仍保持顺序执行，审批行为不变。
- 依赖关系明确的多步操作不会被强行合并。
- 不支持并行参数的兼容网关能正确降级，且不会进入无限重试。
- 对独立只读基准任务，模型请求数中位数较基线降低至少 20%，任务成功率和改动正确率不下降。

该开关只改 Responses adapter。DeepSeek Chat Completions 和 Anthropic Messages 使用独立请求构造，不在本步骤中无条件设置或移除并行参数。

## P1：按 provider 和模型能力优化提示缓存

### 当前问题

缓存和未缓存计费行为不是一个全局模型版本开关。当前 OpenAI Responses 路径对 GPT-6.2+ 有一个明确问题，其他路径分别有不同缓存机制。共用的高成本来源仍是工具循环中的多次模型请求、每轮重发对话和失败恢复。

### 改动位置

- [convertToLLMMessageService.ts](../src/vs/workbench/contrib/orbit/browser/convertToLLMMessageService.ts)
- [sendLLMMessage.impl.ts](../src/vs/workbench/contrib/orbit/electron-main/llmMessage/sendLLMMessage.impl.ts)
- [modelCapabilities.ts](../src/vs/workbench/contrib/orbit/common/modelCapabilities.ts)
- [openAIResponsesStream.ts](../src/vs/workbench/contrib/orbit/common/openAIResponsesStream.ts)
- Responses 和 OpenAI-compatible stream 的 usage/cache tests。

### 实施步骤

1. 先在模型 capability 中明确 provider、API transport、模型版本和缓存能力，禁止只凭模型字符串推断所有兼容网关都支持同一种缓存字段。
2. 对 OpenAI Responses 的 GPT-6.2+ 路径，将稳定策略放入 input 第一个 developer 消息。当前 builder 把 system/developer 收集进 instructions 的逻辑只在此 capability 分支改写。动态工作区块放在稳定块之后，顶层 instructions 不再承载完整稳定提示。
3. 对 GPT-5.6+ Responses 路径保留自动缓存路由，保持稳定 input 前缀。对早于 GPT-5.6 的 OpenAI 模型，只有当 provider 明确支持时才设置稳定 prompt_cache_key。不得因版本分支而删减必要上下文。
4. 对 GPT-5.6+ Responses 的可用 endpoint，保存同一 thread、同一 provider/model 最近一次 completed response ID，并用 prompt_cache_options.comparison_response_id 请求 cache diagnostics。provider、model 或 cache 相关配置改变时清除比较基准。只在 endpoint 明确支持时启用。将 response.completed 中的 prompt_cache_diagnostics.type、reason、comparison_reusable_tokens 和 cache_missed_tokens 写入本地诊断。该字段不新增模型调用；当前 Responses 请求仍正常计费。comparison_response_not_found 或 unavailable 记为不可判定，不当作命中。按官方 reason 分类处理：tools_changed 检查工具列表顺序、描述和 schema；input_changed 检查时间戳、目录树和旧消息是否被重写；model_changed、reasoning_effort_changed、service_tier_changed、text_format_changed、verbosity_changed 检查任务中配置是否意外切换；prompt_cache_key_changed 检查是否在请求间改变 cache key；context_compacted 视为有意变化并比较压缩前后的总费用。
5. 对 Anthropic 保留现有 system/tools/消息尾部 cache_control 断点。检查缓存断点是否仍覆盖稳定 system 和工具定义，并验证 cache_read/cache_creation usage。只修复实际失效的断点或变化源。
6. 对 DeepSeek Chat Completions 保持其自己的 messages/tool payload 结构。当前 OpenAI-compatible usage parser 已读取 prompt_tokens_details.cached_tokens；DeepSeek 将它定义为 prompt_cache_hit_tokens 的等价值。先增加真实 DeepSeek usage fixture 测试，确认现有字段足够。只有实际部署的 gateway 只返回 prompt_cache_hit_tokens 而缺少嵌套 cached_tokens 时，才增加兼容 fallback。测量每轮稳定前缀的命中率，不把 Responses 专用 instructions 修改套到 Chat Completions。
7. 对未知 OpenAI-compatible endpoint 默认只使用已验证的标准字段。记录实际 cached token；provider 不返回缓存 usage 时标记为未知，不推断为没有缓存或完全命中。
8. 对所有路径拆分静态提示和动态上下文。保持静态工具 schema 顺序稳定；只在目录树、当前文件或 shell 状态发生有效变化时更新动态部分。避免每轮因时间戳或无关 UI 状态改变缓存前缀。
9. 显式 cache breakpoint 参数按 endpoint capability gate。未知网关不发送可能被拒绝的非标准字段。
10. 诊断报告同时显示 input tokens、cache read tokens、cache creation tokens、缓存命中率、静态提示长度和动态后缀长度。将缓存费用节省与总 token 使用量分开呈现。

### 验收

- GPT-6.2+ Responses 的稳定提示不再放在顶层 instructions，其他版本不受该分支影响。
- Anthropic 的 cache_control 和 DeepSeek 的 cache usage 解析均有 provider-specific tests。
- OpenAI Responses GPT-5.6+ 支持的 endpoint 能记录 cache diagnostics 原因；未知 endpoint 不发送 comparison_response_id。
- Cache diagnostics 能区分工具 schema、旧输入、模型/effort/tier/format/verbosity/key 切换和有意压缩造成的前缀变化；unavailable 不会被记成 cache hit。
- cache_hit 只表示相对 comparison response 没有发现可诊断的前缀差异。每轮实际缓存量仍以 usage.cached_tokens 为准，不能把 cache_hit 记成整个请求都已缓存。
- 对每个 provider 单独报告缓存命中和未缓存 token，不能用 GPT-6.3 的结果代表其他模型。
- 同一 provider 和模型内，稳定前缀请求的缓存读取应保持稳定。缓存读取为零的原因可从日志归因到前缀变化、缓存路由或 provider usage 缺失。
- GPT-6.3 Responses 基准中稳定提示未缓存输入下降至少 25% 作为首轮目标。该目标不自动套用于其他 provider。

## P2：准确计算请求预算并控制历史膨胀

### 改动位置

- [chatThreadService.ts](../src/vs/workbench/contrib/orbit/browser/chatThreadService.ts)
- [convertToLLMMessageService.ts](../src/vs/workbench/contrib/orbit/browser/convertToLLMMessageService.ts)
- [toolOutputBudget.ts](../src/vs/workbench/contrib/orbit/common/toolOutputBudget.ts)
- 现有测试 src/vs/workbench/contrib/orbit/test/common/toolOutputBudget.test.ts 和 src/vs/workbench/contrib/orbit/test/common/compactionHelpers.test.ts。

### 实施步骤

1. 更新输入估算，使它覆盖最终实际请求里的文本、图片、工具 schema、动态 developer context 和工具结果。图片不要只按占位字符估算，优先使用 provider 返回的实际 usage 校准后续估算。
2. 将 provider 实际 usage 作为下一轮上下文和累计费用估算的首选值。provider 没有返回 usage 时使用保守估算，并标记来源为 estimated。
3. 增加 task-level 累计输入和未缓存 token 预算。保留现有 context-window overflow compaction 作为安全兜底，不要单独把 75% 阈值调低来假装解决累计费用。
4. 在同一任务中保留原始用户要求、最近的工具结果、当前工作假设和必要的错误信息。对已处理的旧 Read/Grep/Shell 输出生成短摘要，并移除重复或已过时结果。
5. 限制高体量工具结果。Read 继续使用已有模型预算。Shell 和 MCP 结果应返回有上限的相关片段，并明确告知截断位置及如何获取后续部分。
6. 工具 schema 只发送当前 mode 和 tool policy 允许的工具。保持现有 builtin/MCP 过滤规则，避免把大规模 MCP 工具目录和不适用工具说明无条件放入每轮请求。
7. 计算一次摘要所花 token 和它在后续请求中的节省量。只有在预估节省超过摘要成本时才触发任务级压缩。

### 验收

- context estimator 与 provider usage 的偏差在基准请求中控制在可解释范围，图片或大量工具 schema 不再被漏计。
- 摘要不会破坏 assistant tool call 与 tool result 的配对。
- 只有在预计能节省后续请求 token 时才执行摘要。
- 旧工具输出被压缩后，Agent 仍能完成依赖此前发现的任务。

## P2：减少改动失败和修复循环

### 当前情况

当前仓库的 [patchToolHelpers.ts](../src/vs/workbench/contrib/orbit/common/patchToolHelpers.ts) 已提供 ApplyPatch 的原子编辑、CRLF 规范化及恢复逻辑，并在 [patchTool.test.ts](../src/vs/workbench/contrib/orbit/test/common/patchTool.test.ts) 覆盖了 CRLF 用例。因此不要重复编写另一套行尾转换。监控中的安装版曾暂时出现相邻路由损坏、lint 报错和多轮恢复，需验证安装版本是否包含当前实现，并增加工具集成覆盖。

这里的原子性指一批编辑先在内存快照上全部匹配和计算，任何锚点失败时不写入，验证通过后再一次写文件。监控中出现的问题是模型生成的替换内容触及了相邻路由，之后才被 lint 发现；现有证据没有显示“补丁只写了一半”。因此本方案不重写 ApplyPatch 核心。只有端到端测试证明现有快照校验、一次写入或 CRLF 恢复失效时，才修改原子应用实现。需要新增的是写入前候选内容预检、写入后 diagnostics 差异检查和安全回滚。

### 实施步骤

1. 先比对被监控的安装版和当前源码版本，确认 ApplyPatch 的 CRLF 处理是否一致。记录安装版本或 commit，避免只在较新的源码中验证而忽略已安装版本。
2. 对单行、小范围修改强化 StrReplace 的优先指引。多处同文件改动才使用 ApplyPatch。保持每次编辑先读取当前文件并按当前快照生成锚点。
3. ApplyPatch 保持“先验证全部编辑，再写入一次”的原子行为。补充编辑前文件版本或内容 hash 校验，发现读取后文件已被外部修改时直接拒绝，要求重新读取。
4. 应用前生成内存中的候选内容和 diff 摘要。对支持的语言执行语法预检，并将新错误与编辑前 diagnostics 做差异比较。发现明显新语法错误时，不写盘，返回错误位置和最小诊断。
5. 对不能预检的语言保留当前 post-apply lint 流程，但记录编辑前 diagnostics。若出现由本次改动引入的严重语法错误，恢复本次快照并把 lint 差异交给 Agent。
6. 对失败响应只提供必要的文件片段、错误行和稳定的失败原因。不要让模型在看不到当前文件状态时继续猜测 old_string。
7. 对同一文件、同一类 patch/lint 错误限制一次自动纠正。第二次仍失败时停止自动修复并返回明确状态，避免类似本次连续读取、尝试和修复。
8. 对 CRLF 文件的 diff check 使用能识别 CRLF 的检查方式，例如为检查命令指定 cr-at-eol。不要把 CRLF 的回车字符误判为真实尾随空格，进而触发无意义改写。
9. Shell 超时后优先续接有效 shell ID。shell ID 已失效时最多重新执行一次，并把前次命令超时及其结果准确交给模型。

### 回归测试

- 在 src/vs/workbench/contrib/orbit/test/common/patchTool.test.ts 扩展纯函数测试，在 src/vs/workbench/contrib/orbit/test/common/codeChangeWorkflowPrompt.test.ts 验证单行修改优先使用 StrReplace 的提示约束。
- CRLF 路由文件中的菜单标题单行变更，最终只改目标 title。
- 文件中有两个相邻 route object，补丁不得改动相邻 route 的 name、meta、icon 或 component。
- 无匹配、重复匹配、读取后文件被外部修改时，补丁不得写入。
- 候选代码引入语法错误时，在支持预检的文件类型上拒绝写入或按既定策略回滚。
- 完成后检查 CRLF 保留、diff 范围、lint diagnostics 和 git diff check。
- 测试旧安装版本和当前源码版本的行为一致性。若不能保证一致，记录兼容差异并明确最低修复版本。

### 验收

- 失败的 ApplyPatch 不会留下半成品。
- 失败自动修复轮数有上限，重复同一诊断不会继续调用模型。
- 目标只改一行时，diff 只出现目标行。
- 不新增 lint/语法错误，CRLF 文件保持原有行尾。
- 相同失败测试中，平均模型修复请求数下降，任务成功率不下降。

## P3：reasoning effort 与任务类型匹配

### 实施步骤

1. 保留用户显式指定的 reasoning effort，不在后台擅自覆盖。
2. 在模型设置中提供 Balanced 和 Deep 等任务档位，普通维护任务可使用较低 effort，跨模块设计或复杂调试仍可使用 XHigh。
3. 同一固定任务在 High 与 XHigh 下对照请求数、输出 token、首 token 延迟、总时长和结果正确率。
4. 只有质量评估支持时，才调整默认档位。不得仅根据单次费用记录下调所有 Agent 任务。

## 实施顺序

1. 完成 P0 诊断，并确认安装版与源码版本。
2. 完成 P1 并行调用和 prompt input 结构改造。
3. 完成 P2 改动失败保护与 CRLF 集成测试。
4. 完成 P2 context estimator、输出控制和 task-level compaction。
5. 完成 P3 effort 对照实验。
6. 使用隔离的基准工作区运行相同任务，避免污染用户当前项目。

## 最终验证与发布门槛

每轮对照使用同一任务、同一模型、同一 provider、同一 reasoning effort 和同一工作区快照。至少覆盖独立只读调查、单行 CRLF 修改、多处同文件修改和需要先读后写的依赖任务。

另设 provider 矩阵验证，至少覆盖 OpenAI Responses 的 GPT-6.3 路径、可用的较早 GPT Responses 路径、DeepSeek Chat Completions 和 Anthropic Messages。每个 provider 内分别比较修改前后。跨 provider 只比较请求次数、有效 token 和延迟趋势，不直接比较原始费用数值。若 endpoint 是第三方兼容网关，先确认该 endpoint 的并行、缓存字段和 usage 语义。

实现通过需满足以下条件：

- 独立只读任务的模型请求中位数比基线少至少 20%，没有写入并发或工具结果错配。
- GPT-6.3 Responses 的稳定 prompt 未缓存输入下降至少 25%，并能解释缓存读取为零的请求。
- 单行修改无关 diff 为零，CRLF 和 lint 回归测试通过。
- 相同失败用例的重复修复请求数下降，用户显式选择的 effort 不变。
- 汇总报告同时给出请求数、未缓存输入、缓存读取、输出、费用倍率、首 token 时长、完整时长和失败/回滚次数。

代码实现阶段运行相关单元测试、npm run test-node、npm run compile-client，并对所有修改的 TypeScript 文件运行项目 lint。只改文档时不需要运行产品构建。

如果请求数下降但任务成功率或 diff 正确率下降，则不发布该行为变更。若缓存读取为零仍无法解释，先保留诊断数据并按 provider 单独处理，不通过全局降低上下文准确度来掩盖问题。
