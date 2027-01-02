# 官方默认主代理「原壳换芯」、Antigravity 底层实证与实战工作流全量交接卷

> **最后更新**：2027-01-02 · **适用版本**：`gemini-rp-studio v1.9.8` · **宿主基线**：Google Antigravity `v2.43.1`（Windows / Electron 44.9.1 / Node.js v24.24.0）
> 本文档沉淀 Antigravity `v2.43.1` 底层协议真相、`v1.6.3`–`v1.9.8` 核心实现、动态热挂载契约、排坑与待办，供零上下文接手 AI 直接推进。

---

## 一、当前工程快照（接手先看这里）

1. **已推进至 `v1.9.8`（`76/76` 全绿，103 仓 / 102 宿主一致；前基线 `1c82648`）**：
   - 完成 **`v1.6.3`**（自定义主代理双通道补齐）、**`v1.7.1`**（原壳换芯通用双分支引擎）、**`v1.8.1`**（Radar 误报根治 + 多会话中途热换核/MCP&技能热挂载 + AI 自挂载/自动续跑 + ORC `discoveryConfig.agents` 修复）、**`v1.9.0`–`v1.9.6`**（受保护回环桥接、无框 28px 顶栏状态条与按钮下方居中悬浮窗 + `/de-slop` 精修）、**`v1.9.7`**（`1.9.7-capsule.1` 毫秒级切对话实时同步与 `isAbortedStep()` 误报断尾修复），以及 **`v1.9.8`**（6 包 `ais c h` 静态审计检出 **43 项缺陷（20 P1 + 23 P2）全量清零**，拆出 `cdp_agent_bridge_helpers.mjs` 与 `cdp_port_info.mjs` 并扩容 `radar_helpers.mjs`），同步 **`102`** 个宿主文件并热重载挂载 **`1.9.8-swap.1`** + **`1.9.8-capsule.1`** + **`1.9.8-bridge.1`** + **`decorator v2`**。
2. **高水位红线预警（严守 `< 20,480 B`，以下文件改前必拆）**：
   - `scripts/selftest_radar.mjs` (`19,980 B`)、`sidecars/panel/app.js` (`19,969 B`)、`sidecars/panel/cdp_topbar_capsule.mjs` (`19,909 B`)、`sidecars/panel/cdp_default_swap.mjs` (`19,749 B`)、`scripts/selftest_agent_bridge.mjs` (`19,583 B`)、`sidecars/panel/main.mjs` (`19,386 B`)（原高水位的 `cdp_agent_bridge.mjs`、`cdp_cleaner.mjs`、`radar_engine.mjs`、`radar_classifier.mjs` 均已拆降至 `< 18.7 KB`）。

---

## 二、Antigravity `v2.43.1` 底层协议与二进制一手实证全集

以下结论全部经 `language_server.exe`（`C:\Users\Administrator\AppData\Local\Programs\Antigravity\resources\bin\language_server.exe`）、运行中前端 `/main.js` 与真机 RPC 实测验证，切勿重复踩坑：

### 1. 桌面端真实 RPC 通信通道（WebSocket 主通道 + Fetch 回退）
- Antigravity 桌面端默认（`w5e() === true`）走 **`ws://127.0.0.1:<port>/connect-websocket`**（前端 `class occ`），**而非 `window.fetch`**（仅 `?useWebSocket=false` 才退回 `fetch`）。
- **发送帧格式**：纯 JSON `{ streamId, type: "start", procedure: "/exa.language_server_pb.LanguageServerService/<Method>", stream: false, headers: { "Content-Type": ["application/json"], ... }, payload: { ... } }`。
- **响应帧格式**（`occ` 的 `onmessage`）：单次 Unary RPC 依次推送 `type: "headers"` → `type: "data"`（真正响应体在 **`msg.payload`**）→ `type: "end"`（`statusCode`/`error`）。监听 `StartCascade` 响应拿 `cascadeId` 时，**绝不能在首帧 `headers` 就删除 `streamId`**，须等到提取出 `cascadeId` 或收到 `type: "end"/"error"` 再清理。
- **同源校验陷阱**：页面 `location.origin` 是 `http://127.0.0.1:<port>`，而 `ws.url` 协议是 `ws://`，因此 `new URL(ws.url).origin !== location.origin`；WebSocket 同源判定必须校验 **`parsed.host === location.host` 且协议为 `ws:`/`wss:`**。

### 2. 服务端安全拦截器与 `StartCascade` / `SendUserCascadeMessage` 权限边界
- **`remoteInputSanitizerInterceptor` 仅拦远程，不拦本机桌面 localhost**：`interceptor.inspectCascadeConfig` / `inspectCustomAgentSpec` / `isBuiltinOnlyCustomAgentSpec` 只挂在远程输入消毒拦截器上；`config.stripPromptSectionCustomization` 只在子代理查找（`InvokeSubagentHandler.findAgentByName`）触发，不管主代理。
- **最核心的本机权限差异（`v1.7.1` 基石）**：
  - **`StartCascade`**（本机桌面端）：**允许**传 `customAgentSpec.customAgent`（含 `excludeDefaultComponents`、`toolNames`、`preInvocationHooks`、`systemPromptSections`、`agents`、`skills`），且会**持久化写入该会话的服务端元数据**。
  - **`SendUserCascadeMessage`**（本机桌面端）：**禁止**传 `customAgentSpec.customAgent`（会报 `500: CustomAgentSpec is only allowed to specify builtin_agent...`）；**但允许**：
    1. 剥离（不传）`customAgentSpec` → 后端自动沿用 `StartCascade` 存入的 `customAgent` 精简底座；
    2. 传 `cascadeConfig.plannerConfig.declarativeMixinConfig` → 后端在 `ResolveRequestAgentConfig` 末尾通过 `MergeConfigsDedup` 合并生效（**注意：`declarativeMixinConfig` 会覆盖 `tools`/`promptSections`，必须传完整副本**）；
    3. 传 `cascadeConfig.plannerConfig.promptSectionCustomizationConfig`（`removePromptSections` / `replacePromptSections` / `addPromptSections` / `appendPromptSections`）→ 对 `builtinAgent.defaultAgent` 会话真实生效，但在 `customAgent` 底座会话里传 `replacePromptSections(identity)` 会因找不到 `identity` 段报错，**严禁混用**。
- **`customAgent` 模式下的裸 `GetSlashCommands` 坑**：前端在 `StartCascade` 建完会话后发裸 `GetSlashCommands({ cascadeId })`（缺 `cascadeConfig.plannerConfig.planModel`）会报 `500: plan model not specified`，需在 CDP 自动兜底补齐最近观测到的 `planModel`（默认 `MODEL_PLACEHOLDER_M535`）。

### 3. 官方默认主代理 (`DefaultAgentConfig`) 真实构成与工具裁剪实证
- **14 个真实 `PromptSection`（总计 `39,055` 字符，来自真机 `GetCascadeTrajectory`）**：
  - 安全可删（8 段，约 `14.4K`）：`artifacts` (3,805)、`featured_plugins` (4,860)、`slash_commands` (1,528)、`communication_style` (1,229)、`guidelines` (1,094)、`messaging` (876)、`work_efficiently` (564)、`conversation_transcript` (494)。
  - 须精简替换（3 段，约 `20.3K`）：`identity` (295)、`subagents` (9,023)、`skills` (11,616，混含 14 个官方长技能与用户自定义技能)。
  - 须保留骨架（3+1 段）：`user_rules` (2,310，原生加载 `~/.gemini/config/AGENTS.md`)、`user_information` (973)、`mcp_servers` (388)，以及开启折叠 Orchestrator 时动态挂载的 `plan_execute_protocol` (2,330)。
- **工具列表裁剪实证**：
  - 官方默认主代理共 **18 个内置工具**（开 `planExecute` 为 **19 个**，多 `enter_plan_mode`）；其中 7 个冗余工具为 `swarm`、`run_workflow`、`schedule`、`search_marketplace`、`list_plugin_accounts`、`define_subagent`、`manage_subagents`。
  - 实测 `customizationConfig.toolNames`（Proto Merge 取并集）及单次请求 `experiments` / `forceEnableExperimentsWithVariants`（`disable-tool-*`，后端 `buildDefaultAgent` 只读全局 FeatureProvider）均**无法**在 `builtinAgent.defaultAgent` 上删工具。
  - 唯一零二进制修改且真能删掉那 7 个冗余工具的方法，就是 **`StartCascade` 注入 `customAgentSpec.customAgent`**（实测首轮工具 `18 → 11`、`inputTokens` `10,547 → 5,963`）。

### 4. 自定义主代理 (`agentScript`) 三大缺失与折叠 `Orchestrator` 真相
- **自定义主代理缺失 `/compact` 与内置子代理根因**：`ParseAgentScriptItemFromMarkdown` 不挂载 `preInvocationHooks: [{ name: "context_summary", builtin: true }]`（`slashcommands.init.func2` 强校验此项才放行 `/compact`），也不填 `customizationDiscovery.agents.builtinAgentNames`（`CalculateAllowedSubagents` 仅对非 `DeclarativeMixinConfig` 回退放行默认内置子代理）。
- **自定义主代理缺失折叠 `Orchestrator` 根因**：前端门控 `Sc = sc && !xb && !Ab && !mc && !ITc(Yc) && !ITc(fd)` 一旦检测到自定义 `agentScript`（`ITc` 为真），就隐藏折叠式 `Orchestrator` 二级菜单（`Neon`/`Carbon`/`Claude Opus 5.5` + 思考深度 + 设置里自定义执行器），退回平铺露出两个云端固定路由 `Orchestrator (Neon)` (`MODEL_PLACEHOLDER_M537` / `gemini-pro-orchestrator-neon`) 与 `Orchestrator (Carbon)` (`MODEL_PLACEHOLDER_M667` / `gemini-pro-orchestrator`，云端自动卸载常规步骤给 Helium）。
- **折叠 `Orchestrator`（本地双阶段 `Plan & Execute`）完整契约（`v1.7.1` 突破）**：
  - 不需要退回 19 工具的 `builtinAgent.defaultAgent`！在 `customAgent` 精简底座上，ORC 轮次只需剥离 `customAgentSpec` 并通过 `cascadeConfig.plannerConfig.declarativeMixinConfig` 传入完整工具集 + **`enter_plan_mode` & `exit_plan_mode`** + **`promptSections: [{ custom: ... }, { builtinName: "plan_execute_protocol" }]`**（注意 proto 字段名是 **`builtinName`** 而非 `builtin.name`！）+ **`preInvocationHooks: [context_summary, plan_mode_review]`** + **`preToolHooks: [plan_mode_gate]`**。
  - 真机实测验证：`M527`（规划器）→ 调用 `exit_plan_mode` 交棒 → `M558`（执行器，仅 `12` 工具 + `System Prompt` + `plan_execute_protocol`，彻底零多余 7 工具！）双阶段无缝跑通。

### 5. `v1.8.0` / `v1.8.1` 中途热换核、MCP/技能热挂载与子代理/雷达新实证
- **中途热换核**：`SendUserCascadeMessage` 传 `cascadeConfig.plannerConfig.declarativeMixinConfig` 可在同一会话中途完整热替换 `System Prompt` 并增删/清零内置工具（代价：当轮 Prefix Cache 重算一次，历史保留）。
- **中途实时挂/卸 MCP 与技能**：挂载 MCP 须走 `customizationDiscoveryConfig.mcp.servers` + `toolConfig.mcp: { forceDisable: false, nonBlockingTurnLoad: false }` + `promptSections: [..., { builtinName: 'mcp_servers' }]`（自动拉起并注入原生 `call_mcp_tool`/`list_resources`/`read_resource` 与 `<mcp_servers>` 懒加载索引；**严禁在 `declarativeMixinConfig.tools` 手写 `call_mcp_tool`/`mcp_loader`**）；卸载传 `forceDisable: true` + `servers: []`；技能走 `customizationDiscoveryConfig.skills.skillsPaths` + `{ builtinName: 'skills' }`。
- **`declarativeMixinConfig` 覆盖子代理名单陷阱（`v1.8.1` 根治）**：任何携带 `declarativeMixinConfig` 的请求（含折叠 ORC）都会覆盖 `staticConfig.agents`；只要目标内核含 `invoke_subagent`，`mount_compiler.mjs` 必须无条件附带 `customizationDiscoveryConfig.agents`（4 个内置子代理），否则报 `not found or not allowed`。
- **Radar 后台系统通知结构**：`CORTEX_STEP_TYPE_SYSTEM_MESSAGE` 在 `task_notification`/`agentMessage` 时正文在 `sm.message`/`sm.agentMessage.content`（非 `sm.systemMessage`）；已由 `radar_probe.mjs` 提取并标记 `isSystemNotice`，连同换核 `sysChars` 跳变（`>= 180`）一并豁免防假阳性。

### 6. 对话自动命名中英文飘移调研归档（暂存未立项）
- **根因**：`language_server.exe` 偏移 `0x516c4ee`（`conversation_title.go`）硬编码纯英文 Prompt（`Respond with ONLY a short conversation title (3-5 words, title-cased, no prefix)...`），不读系统提示词、`AGENTS.md` 或 `RP Studio` 注入；`config.json` 无标题语言设置。抽样 45 条顶层对话中 37 条纯英文（纯中文短句 `<=20` 字 8/8 全变英文）。
- **合规改造方案（待用户拍板）**：本地监听新建会话标题生成后，用免 Key 翻译或本地规则翻译为中文，再调宿主原生 `POST http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/UpdateConversation`（及 `UpdateConversationAnnotations`）覆写标题。

---

## 三、`v1.6.3`–`v1.8.1` 架构与四类会话自动分流规则

1. **三层链式共存（`cdp_cleaner.mjs` 注入并严格 `destroy()` 还原）**：
   - `antigravity-zh.mjs` → `cdp_agent_bridge.mjs`（`1.9.8-bridge.1`，自定义 `agentScript`）→ `cdp_default_swap.mjs`（`1.9.8-swap.1`，官方默认主代理 + `swapBundle` 多会话分流），协同 `cdp_topbar_capsule.mjs`（`1.9.8-capsule.1`，毫秒级实时同步顶栏状态条与居中悬浮窗）。
2. **`defaultAgentSwapTarget` + `session_mounts.json` 通用选芯与热挂载**：
   - 全局默认芯 `defaultAgentSwapTarget`（默认 `""`）+ 会话级覆写 `session_mounts.json`（只存 `kernel`/`mcpIds`/`skillIds` 与开关，零凭据）；`mount_compiler.mjs` 白名单编译 `customAgentSpec`、`singleMixinConfig`、`orcMixinConfig`、`discoveryConfig`（含 `agents` 保护）、`mcpToolConfig` 与脱敏快照。
   - **AI 自挂载**：`ctl.mjs mount` 支持 AI 查询/挂载；开启 `aiAutoContinueEnabled` 后由 `cdp_auto_continue.mjs` 在 `IDLE` 时原子核销续跑 ticket（链上限 `2`）。
3. **四类会话精准分流表**：

| 会话类型 | `StartCascade` 处理 | 单模型 `SendUserCascadeMessage` | 切折叠 `Orchestrator` 轮次 | 手机端表现 |
| :--- | :--- | :--- | :--- | :--- |
| **新官方默认会话（换芯开启）** | 注入 `customAgentSpec.customAgent` 并记入 `swappedConvs` + `sessionStorage` | 剥离 `customAgentSpec` → 复用精简底座（`233` 为 **11 工具 / ~5.9k t**） | 剥离 `customAgentSpec` + 注入 `orcMixinConfig`（**12 工具/阶段** + `plan_execute_protocol`，零多余 7 工具），切回单模型自动复原 | 桌面建好后手机续聊**永久保留**精简底座、`/compact` 与 4 内置子代理；手机从零新建落标准默认代理 |
| **换芯前已建的旧官方默认会话** | — | 保留 `customAgentSpec` + 注入 `orcPromptCustomization`（提示词 `39K → ~3.3K`） | 保留 `customAgentSpec` + 注入 `orcPromptCustomization`（保留 `plan_execute_protocol`） | 正常退回原生默认主代理 |
| **自定义 `agentScript` 会话（如手动切 `233`/`rp-pure`）** | 识别 `agentScriptItem` 记入 `customConvs` 并原样透传 | 100% 旁路放行，交 `cdp_agent_bridge.mjs` 补 `/compact` 与子代理 | 前端原生屏蔽，云端固定路由正常透传 | 桌面启动后手机续聊保持该代理（手机发消息不经桌面 CDP） |
| **换芯关闭 (`defaultAgentSwapTarget === ""`)** | 原样透传 | 原样透传 | 原样透传（历史 `swappedConvs` 裸 `GetSlashCommands` 仍兜底补 `planModel`） | 原生体验 |

---

## 四、实战开发、逆向、`/team` 派活与验收工作流

### 1. `/team` 外包协作铁律（见 `~/.agents/team.md`）
- **分层分工**：读代码/检索 → `gemini h h`；常规动手写码 → `gemini n h`；复杂架构攻关/排障 → `gemini c h`；范围明确的全包终审 → `ais c h`（用完换 `ais n xh`）；**不派 `AS`/`as2` 除非用户指定**。
- **首选无 MCP `-f` 打包直跑（25–55 秒极速回包）**：`--mcp` 在 Gemini Web 上偶发首轮 `thought_chars=0` 空转至 600s 超时；能本地提取一手证据（`<= 150 KB`）时，直接打成干净包发无 MCP `-f` 并发（上限 6 路）最快最稳。
- **主代理落盘前必查 6 项常见外部补丁陷阱**：
  1. WS 帧字段必须是 `procedure` + `type: "start"`，响应帧是 `type: "data"`（`payload`）+ `type: "end"`（勿在 `headers` 误删 `streamId`）；
  2. `ws://` 同源必须比对 `host`（不可用 `url.origin === location.origin`）；
  3. 包装 `fetch` 须保存原引用 `nextFetch`（勿 `.bind(w)` 导致 `destroy()` 引用还原失败）；
  4. 闭包序列化脚本 `buildClient*Script` 末尾勿带分号（防止 `new Function('return (' + script + ')')` 报 `SyntaxError`）；
  5. `listStudioAgents()` 返回键为 `builtinTemplates` / `customAgents` / `externalAgents`；
  6. 测试脚本 `check()` 必须 `await fn()` 且测试全部隔离 `RP_STUDIO_DATA_DIR`、用完立即删除 `D:\AI\workspaces\scratch\` 临时文件。

### 2. 零污染真机 RPC 实测与 Go 二进制快速分析技巧
- **真机零污染实测**：本机进程环境变量自带 `ANTIGRAVITY_LS_ADDRESS` 与 `ANTIGRAVITY_CSRF_TOKEN`（严禁打印明文！）。测 `StartCascade` / `SendUserCascadeMessage` / `GetCascadeTrajectory` 一律选最轻模型 `MODEL_PLACEHOLDER_M527`（`Gemini Hydrogen Low`）和 `MODEL_PLACEHOLDER_M558`（`Gemini Helium Low`），并在 `finally` 中必调 `LanguageServerService/DeleteCascadeTrajectory` 删净测试会话。
- **免 `objdump` 提取 Go 调用图**：`language_server.exe` 为 stripped PE64，可直接用 `D:\AI\runtimes\python312\python.exe` 搜索 Go 1.20+ `.gopclntab` 魔数 `\xf1\xff\xff\xff\x00\x00\x01\x08`，以 `.text` VA（`image_base + 0x1000`）作为 `textStart` 解析全部函数名，再扫 `0xE8` 相对 `CALL` 指令 1 秒还原任意函数调用链。

### 3. 改码 → 门禁 → 同步 → 真机验收标准闭环
```powershell
Set-Location "D:\AI\workspaces\gemini-rp-studio"
& "D:\AI\runtimes\node\node.exe" .\scripts\selftest.mjs
if ($LASTEXITCODE -ne 0) { throw "selftest failed" }
& "D:\AI\runtimes\node\node.exe" .\scripts\sync_host.mjs
& "D:\AI\runtimes\node\node.exe" .\scripts\sync_host.mjs --check
if ($LASTEXITCODE -ne 0) { throw "sync check failed" }
agy plugin validate --strict .
agy plugin validate --strict "C:\Users\Administrator\.gemini\config\plugins\gemini-rp-studio"
```
- 改完后端 `sidecars/panel/*.mjs` 后递增 `plugin.json` `version` 并 `sync_host.mjs`，Antigravity 会自动无感热重启 Sidecar；随后通过 `cdp_cleaner.mjs` 的 `evaluateOverCdpWebSocket` 核验主窗口 `window.__rpStudioDefaultSwap.getStats()` 与 `window.__rpStudioAgentBridge.getStats()` 版本号与计数。

---

## 五、交接给下一对话的待办事项（按优先级）

1. **沟通偏好**：极简大白话汇报，只给重点，不堆砌术语或长表。
2. **可选增强（待用户拍板）**：① 手机 WebRTC 新建会话（`trajectoryMetadata.remoteControlDetails`）回电脑续聊时自动接管为全局默认芯 `233`；② 对话英文标题自动转中文；③ `floating_bridge.mjs` 去除 iframe URL `?token=` 加固。
3. **高水位拆解红线**：修改 `cdp_agent_bridge.mjs`、`main.mjs`、`cdp_default_swap.mjs`、`app.js`、`selftest_radar.mjs`、`cdp_topbar_capsule.mjs` 前务必先拆子模块。
