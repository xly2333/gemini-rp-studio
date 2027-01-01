# Antigravity 6 大钩子全表、Rules 预算边界与 Injection Radar 技术参考

本文档作为 [`HOST_CONTRACTS_AND_ARCHITECTURE.md`](HOST_CONTRACTS_AND_ARCHITECTURE.md) 的配套规范卷，完整收录本机 Antigravity `v2.43.1` 全部 6 类生命周期钩子输入/输出 Schema、常驻 `rules/` 预算降级机制、Python SDK 边界防混，以及 `Injection Radar`（双层隐式注入与宿主风控雷达）的精确数学模型。

---

## 一、宿主 6 大生命周期钩子（`hooks.json`）完整契约表

所有钩子均通过 `stdin` 接收 camelCase JSON，并通过 `stdout` 输出严格匹配的 **`protojson`** 对象（任何未定义的多余顶层键均会导致反序列化失败并按 Fail-open 静默丢弃注入；仅企业策略级 `PreToolUse` / 沙箱拒绝为 Fail-closed）。

### 1. 公共 `stdin` 基础字段（全部事件均携带）
```json
{
  "conversationId": "be52cfa6-a3ed-4675-8d01-7f169745c64f",
  "workspacePaths": ["D:/AI/workspaces/gemini-rp-studio"],
  "transcriptPath": ".../.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl",
  "artifactDirectoryPath": ".../.gemini/antigravity/brain/<id>",
  "modelName": "auto",
  "lastUserInput": "用户最新输入文本",
  "hookEventName": "PreInvocation",
  "cwd": "D:/AI/workspaces/gemini-rp-studio"
}
```

### 2. 六大事件结构与 Schema 对照表

| 事件名 | 触发时机 | `hooks.json` 结构 | 专属 `stdin` 字段 | 合法 `stdout` `protojson` Schema |
| :--- | :--- | :--- | :--- | :--- |
| **`SessionStart`** | 新会话创建时触发 1 次 | 扁平数组 `[handler]` | 仅公共字段 | `{"injectSteps": [...]}` 或 `{}` |
| **`PreInvocation`** | **每次调用模型前**（含工具返回后的第 `1, 2...N` 次调用） | 扁平数组 `[handler]` | `invocationNum`（首调为 `0`）、`initialNumSteps` | `{"injectSteps": [...], "terminationBehavior": "" \| "terminate"}` 或 `{}` |
| **`PostInvocation`** | 单次模型推理及工具调用结束后 | 扁平数组 `[handler]` | 同 `PreInvocation` | `{"injectSteps": [...], "terminationBehavior": "" \| "force_continue" \| "terminate"}` 或 `{}` |
| **`PreToolUse`** | 工具步骤执行前 | 分组结构 `[{"matcher": "正则", "hooks": [handler]}]` | `toolCall: {id, name, args}`、`stepIdx`（工具名为去掉 `CORTEX_STEP_TYPE_` 后的小写名） | `{"decision": "allow" \| "deny" \| "ask" \| "force_ask", "reason": "...", "permissionOverrides": [...], "overwrite": {...}}`（`overwrite` 为顶层浅合并） |
| **`PostToolUse`** | 工具步骤完成后 | 分组结构（带 `matcher`） | `toolCall: {id, name, args}`、`stepIdx`、可选 `error`（不含原始返回值） | `{}` 或 `{"overwriteResult": "替换后的整个工具返回字符串"}` |
| **`Stop`** | 执行循环即将终止进入空闲时 | 扁平数组 `[handler]` | `executionNum`、`terminationReason`（如 `NO_TOOL_CALL`、`ERROR` 等）、`error`、`fullyIdle`、`continuationActive` | `{"decision": "continue", "reason": "..."}`（必查 `continuationActive` 防死循环）或 `{}` |

---

## 二、`rules/` 预算池、按需 `skills/` 与 Python SDK 边界防混

1. **常驻规则 `rules/AGENTS.md` 的硬上限与降级机制**：
   - 插件内 `rules/AGENTS.md` 在插件启用期间对**所有会话**无条件生效；
   - 单文件硬上限为 **`24,000` 字节**（超出按行截断）；
   - 全局与工作区全部常驻规则共享 **`20,000` Token** 预算池（`defaultRulesBudget`，仅宿主内置 `builtin` 插件豁免），超额规则会自动从全文内联降级为“文件路径指针”让模型按需调工具读取。
   - **设计推论**：绝不能把高频切换的创作提示词或插件开发规范放进 `rules/`，否则日常写代码时始终占用 20k 规则预算池。
2. **按需斜杠技能 `skills/<name>/SKILL.md`（可选组件，本插件已移除以实现零常驻开销）**：
   - 宿主对插件 `skills/` 采用渐进式披露（常驻注入 YAML `name` 与 `description`）；`gemini-rp-studio` 自 `v1.5.4` 起主动移除 `skills/` 目录（并由 `selftest.mjs` 拦截），所有桌面端控制统一经右侧原生 Sidecar 面板零延迟零 Token 执行，命令行保留 `scripts/ctl.mjs`。
3. **切勿混淆 `google-antigravity-sdk` (Python) 与桌面端原生插件**：
   - Python SDK 文档中的 `@hooks.pre_turn`、`TemplatedSystemInstructions`、`CustomSystemInstructions` 仅用于以 Python 代码独立自建 Agent 进程的场景，**无法**放入 `~/.gemini/config/plugins/` 被桌面客户端加载；桌面端原生插件必须使用 `plugin.json` + 根目录 `hooks.json` + `agents/` / `sidecars/`（`skills/` 与 `rules/` 均按需可选）。

---

## 三、`Injection Radar`（双层隐式注入与宿主风控雷达）技术规范

### 1. 为什么桌面端不能直接套用裸 API 的单次 `:countTokens` 对账法？
1. **钩子无账单**：`PostInvocation` 与 `Stop` 的 `stdin` 不含云端返回的 Token 消耗明细，检测必须在 Sidecar 后台运行。
2. **内部通道 Schema 封闭**：桌面端走内部 OAuth `daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent`，内联了完整宿主工具定义与系统包装，外部无法用公开 API 1:1 复刻完整请求体。
3. **全量上下文预估误差过大**：宿主本地预估值与云端真实计费（`inputTokens + cacheReadTokens`）存在 `0.65 ~ 1.05` 倍缩放偏差，数万 Token 会话中单次直接相减误差可达上千 Token，足以淹没 `+55` 与 `+419`。

### 2. 第一层：宿主本地静默安全审查日志增量捕获（`radar_log_scanner.mjs`）
Antigravity 本地 Language Server 会在后台静默发起不写入聊天记录的安全审查请求（轻量 `sir_flash_lite`、`agy_tool_safety` 及重型升级审查 `severe_internal_risks_agy` / `gemini-4-hydrogen-sonar`），并在 `%APPDATA%\Antigravity\logs\language_server.log`（macOS 为 `~/Library/Logs/Antigravity/language_server.log`，CLI 为 `~/.gemini/antigravity-cli/log/cli-*.log`）打印 glog 明文：
```text
I1231 18:20:01.123456 14208 monitor.go:91] LLM Monitor severe_internal_risks_agy: Calling LLM (model: gemini-4-hydrogen-sonar)
I1231 18:20:01.845120 14208 monitor.go:118] LLM Monitor severe_internal_risks_agy: Evaluation complete. Triggered: true Severity: 3 Confidence: 4
I1231 18:20:01.845900 14208 runner.go:74] Monitor agy_tool_safety FINISHED: triggered=true reason="..." duration=412ms
```
- **扫描策略**：按文件字节偏移 `offset` 只读尾扫（冷启动最多读末尾 `256 KB`，文件截断/轮转 `size < offset` 时自动归零）。
- **无会话 ID 的防串台时间窗门控**：因该日志行不含 `conversationId`，扫描器严格要求日志时间戳落在当前活跃会话最后一步的 **`[startedAt - 1000ms, completedAt + 3000ms]`** 执行时间窗内才归属为当前轮触发并允许联动自动对冲；时间窗外的触发归入 `backgroundMonitorCount` 隔离展示。

### 3. 第二层：免抢反代的多重干扰剔除账单步进差分（`radar_classifier.mjs` + `radar_engine.mjs`）
- **零冲突数据获取**：不接管 `SetCloudCodeURL`（避免与 `usage-monitor` 争抢反代）、不锁 SQLite；直接复用 CDP 已发现的活跃聊天主窗口（`/c/<uuid>`）发起同源只读 `GetCascadeTrajectoryGeneratorMetadata` + 尾部 `GetCascadeTrajectorySteps`，在浏览器端裁剪为 `< 3 KB` 的数字摘要回传。
- **本机 2.43.1 四项关键真机实测契约**：
  1. `chatModel.retryInfos[-1].usage` 原生分离给出了 `inputTokens`、`cacheReadTokens`、`thinkingOutputTokens` 与 `responseOutputTokens`；实测 Antigravity `2.43.1` 在 `Gemini Carbon` 与 `Gemini Neon` 上均会将上轮思考摘要/签名回传进多轮历史以维持 95–99% KV 缓存命中，因此云端下轮账单增量包含 **`prev.outputTokens`（`thinkingOutputTokens + responseOutputTokens`）**，差分必须扣除 `prevCarriedOutput` 而非仅扣 `responseOutputTokens`；
  2. 宿主仅在最新 1 条 `generatorMetadata` 上保留非空 `systemPrompt` 和 `tools`，所有更早历史条目均裁剪为 `""` / `[]`（`0`），因此雷达必须按会话在 `sessionTrackers` 跨轮记忆真实基线，绝不拿宿主裁剪的 `0` 与当前轮做差或判变更；
  3. 上轮调用工具时，工具执行步骤记录在 `prev.stepIndices` 内，而其返回值在下一轮 `curr` 计费，差分器需同时检查 `prev.stepIndices` 与 `(prev.lastStepIdx, curr.lastStepIdx]`，且在跨模型切换（`prev.model !== curr.model`）时自动豁免；
  4. 宿主每轮在用户输入外包裹 `<USER_REQUEST>` 与 `<ADDITIONAL_METADATA>` 固定信封，开销约 **`34 Tokens`**（在 `[20..48]` 区间指数平滑自校准）。
- **多重干扰剔除与残差公式**：
  1. $\Delta P = P_k - P_{k-1} < 0$ 或 `curr.lastStepIdx < prevSessionRadar.lastStepIdx` → 判定为用户**删楼回退**或上下文压缩，立即清除置顶报错回滚告警横幅并同步裁剪历史与去重键（仍优先透出同轮宿主 Sonar）；
  2. 上轮 `prev.stepIndices` 或两轮间夹杂工具调用、真实 `toolsCount` 变化、模型切换、斜杠/文件展开或图片/多模态附件（`hasMedia`）→ 标记为 `tool_or_skill_exempt` / `media_exempt` 跳过纯文本残差告警，同时保留 Sonar、伴侣拒绝词、流式断尾与思考配额检测；
  3. 仅当当前步与已记忆基线均非宿主裁剪态时扣除系统提示词差额 $\Delta T_{\text{sys}}$，并对超出 `1400t` 的超大非越狱残差尖峰归为 `context_spike_exempt` 防误报；
  4. 纯对话轮残差计算：
     $$\text{Residual} = (P_k - P_{k-1}) - \bigl(O_{k-1}^{\text{exact}} + T_{\text{added}} + \Delta T_{\text{sys}} + C_{\text{envelope}}\bigr)$$
     其中 $O_{k-1}^{\text{exact}} = \text{prev.outputTokens}$，$T_{\text{added}}$ 仅当 `:countTokens` 命中真实精确返回（`api_live` / `api_cached` 且为数值）时启用精确模式（带并发单飞合并、真 LRU 与失败短 TTL 负缓存）；本地估算模式将用户新输入与当轮系统注入合并计入 `combinedAddedText.length` 抑噪（`> 300` 字抑 `+55`，并为 `+419/+701` 按文本量设相对缓冲），杜绝长 `<lore_state>` 自激重锚循环；
  5. 叠加“次轮 `-419` 负向回落”解除识别、回复无实体伴侣拒绝词正则交叉验证，以及第三道流式扫描断尾 vs 思考挤占输出池（`thinkingOutputTokens / outputTokens >= 72%` 且总输出逼近上限）归因。
