# Gemini RP Studio 交接与零上下文 AI 接手台账 (`HANDOFF.md`)

> **最后更新**：2027-01-02 · **版本**：`v1.9.8`（`103` 仓文件 / 同步 `102` 宿主文件；全仓 6 包 `ais c h` 静态审计检出的 **43 项缺陷（20 P1 + 23 P2）全部修复闭环**；拆出 `cdp_agent_bridge_helpers.mjs`、`cdp_port_info.mjs` 并扩容 `radar_helpers.mjs`；升级 `1.9.8-swap.1` / `1.9.8-bridge.1` / `1.9.8-capsule.1` / `decorator v2`；**`76/76`** 自检全绿）。
> **接手首读顺序**：① 本文件 `HANDOFF.md` → ② [`docs/DEFAULT_AGENT_SWAP_AND_HOST_INTERNALS.md`](docs/DEFAULT_AGENT_SWAP_AND_HOST_INTERNALS.md)（`v1.6.3`–`v1.8.1` 全量底层实证、动态热挂载与实战工作流）→ ③ [`docs/ENGINEERING_RULES.md`](docs/ENGINEERING_RULES.md) → ④ [`docs/CROSS_SURFACE_AND_OPS_HANDOFF.md`](docs/CROSS_SURFACE_AND_OPS_HANDOFF.md) → ⑤ [`docs/AGENT_STUDIO_GUIDE.md`](docs/AGENT_STUDIO_GUIDE.md) → ⑥ [`docs/HOST_CONTRACTS_AND_ARCHITECTURE.md`](docs/HOST_CONTRACTS_AND_ARCHITECTURE.md) → ⑦ [`docs/RADAR_AND_HOOKS_REFERENCE.md`](docs/RADAR_AND_HOOKS_REFERENCE.md)。

---

## 零、其他 AI 零上下文直接接手速查（开工前必读 4 条铁律）

1. **严禁在仓库根目录创建 `AGENTS.md` / `GEMINI.md` 或 `rules/`**：
   - 本仓库根目录即 Antigravity 原生插件包（含 `plugin.json`）。根目录放 `AGENTS.md` 会被 `agy plugin validate --strict` 判为警告失败；放入 `rules/AGENTS.md` 则会作为全局常驻规则注入用户所有开发会话，破坏 `Tech` 模式 **0 Token 零打扰**承诺。开发规约统一写在 [`docs/ENGINEERING_RULES.md`](docs/ENGINEERING_RULES.md)。
2. **20 KB (`20,480 B`) 单文件硬门禁与当前水位分布**：
   - 全仓文件受 `.git/hooks/pre-commit`（拦截 `>=20480 B`、UTF-8 BOM、CRLF 与凭证前缀）与 `scripts/selftest.mjs` 双重校验，必须为 **无 BOM UTF-8 + 纯 LF (`\n`) + `< 20,480 B`**，且禁建 `.github/workflows/`（本机静默 PAT 无 `workflow` scope）。
   - 当前最高水位（`103` 仓文件全部 `< 20,480 B`）：`scripts/selftest_radar.mjs` (`19,980 B`)、`sidecars/panel/app.js` (`19,969 B`)、`sidecars/panel/cdp_topbar_capsule.mjs` (`19,909 B`)、`sidecars/panel/cdp_default_swap.mjs` (`19,749 B`)、`scripts/selftest_agent_bridge.mjs` (`19,583 B`)、`sidecars/panel/main.mjs` (`19,386 B`)（`cdp_agent_bridge.mjs`、`cdp_cleaner.mjs`、`radar_engine.mjs`、`radar_classifier.mjs` 均已拆降至 `< 18.7 KB`）；后续扩充前务必先拆新模块。
3. **三目录拓扑与测试物理隔离**：
   - 改代码在工作区 `D:\AI\workspaces\gemini-rp-studio`；改完必须运行 `node ./scripts/sync_host.mjs` 原子镜像同步至宿主目录 `C:\Users\Administrator\.gemini\config\plugins\gemini-rp-studio`；
   - 用户真实运行数据位于外部 `C:\Users\Administrator\.gemini\antigravity\plugin_data\gemini-rp-studio\`（`state.json`、`conv_states.json`、`session_mounts.json`、`sessions.json`、`lore.json`、`custom_agents.json`、`radar_secret.json`、`prompts/`）；**任何测试必须显式设置 `RP_STUDIO_DATA_DIR=<临时目录>`，严禁触碰正式 `PLUGIN_DATA`**。
4. **Sidecar 在线热重载规则**：
   - 前端静态资源每次请求实时读盘且 `Cache-Control: no-store`；
   - 修改后端 `sidecars/panel/*.mjs` 后，同步宿主并递增 `plugin.json` 的 `version` 字段，Antigravity 插件监视器会自动在新端口无感热重启 Sidecar 服务并重挂 `plugin://` 面板（严禁无过滤强杀 `node.exe`）。
5. **跨端边界、本机托管代理 `233` 与外部派活约定**：
   - 宿主无全局默认主代理设置，手机浏览器（Remote Control）与官方原生 Mobile App 均无主代理切换入口且不渲染桌面 Sidecar 面板，须电脑端先发首句绑定后手机续聊；手机端经 WebRTC 直连 `language_server.exe` 绕过桌面 CDP（且受 `remoteInputSanitizerInterceptor` 限制），手机新建对话首轮不走换芯，且 `ForkConversation` 不复制 `metadata.StaticConfig`，手机「复制对话」会丢失默认换芯 `233`，须直接续聊电脑端原对话。本机用户主力精简代理位于 `~/.gemini/config/agents/233.md`（不入仓，采用 `excludeDefaultComponents: true` + `inheritCustomizations: true` + `inheritMcp: false`）；后续大范围审查/实现按用户偏好优先派给 **`gemini c h`**（详规、高水位拆解路线与脱敏打包技巧均归档于 [`docs/CROSS_SURFACE_AND_OPS_HANDOFF.md`](docs/CROSS_SURFACE_AND_OPS_HANDOFF.md)）。

---

## 一、全模块职责与关键时限/容量总表

| 模块路径 | 核心职责 | 关键时限 / 容量 / 门控参数 |
| :--- | :--- | :--- |
| `agents/{rp-pure.md,rp-worldbook.md}` | 官方 Custom Primary Agents（零全局 `AGENTS.md`、零 MCP、裁剪默认编程系统提示词） | `mainAgent: true`、`excludeDefaultComponents: true`、`inheritCustomizations: false`、`inheritMcp: false`；`rp-pure` 零工具（省 `~14,500t`），`rp-worldbook` 仅保留 `read/write/edit_file` |
| `hooks.json` + `scripts/pre_invoke.mjs` | 模型调用前 `PreInvocation` 差量注入、真实模型文风路由、代码仓自动护栏与设定便签拼装 | 钩子超时 **`5s`**；仅 `invocationNum === 0` 执行；当 `modelName === "auto"` 时回退读取雷达探测的 `detectedModels[convId]`；同指纹 **`< 5ms`** 秒退 `{}` |
| `scripts/{state_io,prompt_lint,core_state}.mjs` | 跨进程 `PLUGIN_DATA` 对齐、PID 存活排他锁、14 词库模型感知拼装与语法校验 | `.lock` 含 `{pid, at}`；会话指纹 LRU **`200`** 条；`proseVariant` 支持 `auto`（`Neon` 走 `novel`，`Carbon/Argon` 走 `realism`）/ `realism` / `novel`；自定义词库上限 **`16 KB`** |
| `scripts/session_scope.mjs` | 单会话独立状态隔离（默认 `session`）、`detectedModels` 记忆与空白页单次预置 | 会话 `delimiter` 严格隔离不回写全局；同步宿主级 `cdpCleanerEnabled` 与 `uiDecoratorEnabled`；空白页预置 TTL **`30min`** |
| `scripts/lore_and_presets.mjs` | 会话级剧情设定便签（`<lore_state>`）与预设克隆 / JSON 导入导出 / 会话重置 | 单会话便签上限 **`4,000` 字符**（LRU **`200`** 条）；支持 `reanchor`（省流）/ `always` / `off`；导出严格剔除任何密钥 |
| `scripts/{session_mounts,ctl_mount,ctl}.mjs` | 多会话动态换核/MCP/技能挂载存储与终端/AI 自挂载 CLI（`mount list/status/kernel/add/remove/clear/hint/auto-continue`） | `session_mounts.json` 仅存 ID 与开关（零凭据）、LRU **`200`**、`pendingNewConv` TTL **`30min`**、`autoContinue` 原子核销且连续上限 **`2`** |
| `sidecars/panel/{http_security,main,mount_api,cdp_agent_launcher}.mjs` | `sidecar_sdk` 右侧面板 HTTP/API 服务、防跨站/413 校验、`GET/POST /api/mounts` 与工坊页 CDP 导航器 | `parseBody` 上限 `<= 128 KB`（抛 `413`）；挂载 API 严格校验白名单且仅返回脱敏快照 |
| `sidecars/panel/{dom_cleaner,dom_decorator,cdp_port_info,cdp_cleaner,cdp_agent_bridge_helpers,cdp_agent_bridge,default_swap_profile,mount_compiler,cdp_default_swap_builder,cdp_default_swap,cdp_auto_continue,swap_ui}.mjs/.js` | 隐身 v3 + 装饰 v2 + 仅限本地/回环 CDP 目标 + 桥接器 `1.9.8-bridge.1` + 换核热挂载 `1.9.8-swap.1` + 续跑幂等与 ORC 恢复 | `pendingNewConv` 客户端首轮绑定、`customAgentSpec` 免污染、原生 `aiSelfMountHint`、WS 全帧保序与入站捕获、`<available_mounts>` 保闭合、`bindSwapEvents` 幂等 |
| `sidecars/panel/{floating_bridge,capsule_api,cdp_topbar_capsule,cdp_topbar_capsule_runtime,cdp_topbar_capsule_assets}.mjs` + `docs/DESIGN.md` | 受保护回环悬浮桥、零扫盘 `POST /api/capsule`、无框 28px 顶栏状态条（`1.9.8-capsule.1`）主动路由监听/双阶段拉取/防闪回、按钮下方居中悬浮窗与 `/de-slop` 规范 | 跨站放行带 query token 的 iframe `GET /`、`/preload.js` 走 Referer、校验 80/443 默认端口、413 安全回包、`refreshRadar` 可中止；宽 `460px`、`deltaCenter = 0px` |
| `sidecars/panel/radar_log_scanner.mjs` | 第一层雷达：`language_server.log` 与 CLI 日志 `StringDecoder` 流式尾扫 | `nextRemainder <= 64 KB`、`bigint` 精确 `ino`、清理失效游标与 `pendingThreadModels` TTL、2s 合并同 monitor `llm_eval`+`runner_finished` 保留 `reason` |
| `sidecars/panel/radar_secret.mjs` | 可选免费 AI Studio Key `0600` 原子隔离存储与 `:countTokens` | 可打印 ASCII 正则校验、并发单飞合并、真 LRU `128` 条、失败短 TTL 负缓存（4xx 60s / 超时 30s）、外网 `1.5s` 超时无缝回退 |
| `sidecars/panel/{radar_helpers,radar_classifier,radar_probe,radar_engine}.mjs` | 第二层雷达：步进差分、`isAbortedStep()` 精准中断过滤、探针沙箱（含 `task_notification`/`agentMessage`）与自动对冲调度器 | 仅将 `ERROR_MESSAGE` 与 `PLANNER_RESPONSE`/`USER_INPUT` 取消/报错判为断尾；豁免 `ASK_QUESTION`/工具步取消、系统通知与换核 `sysChars` 跳变 |
| `sidecars/panel/{index.html,styles.css,app.js,radar_ui.js,workbench_ui.js}` | 四档 `@container` 自适应四标签工作台（已移除旧 `#pureLauncherBox`，`#kernelMountBox` 独立置于首屏「工作流模式」正下方） | 含 `loreDirty` 防轮询清草稿、`applySeq` 防乱序、`light-dark()` 令牌及 14 词库在线微调 |
| `scripts/{context_catalog,context_inventory,agent_context_attach,agent_markdown,agent_factory}.mjs` | 初始上下文脱敏盘点、路径白名单安全校验、Windows `~/` + 可逆托管内联与 `~/.gemini/config/agents/*.md` 工厂 | `rules`/`skills`/`hooks` 严守 `inventory` 白名单与防符号链接读盘；`yamlScalar` 严格引号防破坏/篡改凭据；磁盘托管标记权威防覆盖外部代理；`excludeDefaultComponents: true` 下 `skills` 存 `# rp-studio-skills` 注释消宿主日志噪音 |
| `sidecars/panel/{agent_api,agent_inventory_ui,agent_form_ui,agent_studio_ui,agent_studio.css}` | 第 4 标签页「主代理工坊 + 初始上下文全景」、热挂载芯片样式与 REST 接口 | 暴露 `getCachedLaunchableAgents`（1.5s TTL）；未知 `action` 返 `400`；删代理固定 `selectedId` + 二次确认 |
| `scripts/{selftest,selftest_dom_and_http,selftest_radar,selftest_agents,selftest_v160,selftest_v161,selftest_agent_bridge,selftest_default_swap,selftest_v180,selftest_v182,selftest_v190,selftest_v195_ui,selftest_v198_backend,selftest_v198_core,selftest_v198_ui,sync_host}.mjs` | 零依赖 **`76/76`** 正反向自检套件与 **`102`** 文件差异原子镜像同步器（先写资源与清单、后删旧文件与违禁目录） | 强制使用临时隔离目录，含 `v1.6.0`–`v1.9.8` 全套回归、`agy plugin validate --strict` 校验与 `SYNC_ENTRIES` 移除 `'skills'` |

---

## 二、版本里程碑与关键提交历史（`main` 分支）

| 提交 / 版本 | 核心变更与解决的问题 |
| :--- | :--- |
| `b215f32` (`v1.0.0`) | 初始交付：三态工作流、0–3 档中文插桩、`softMetaphor`、16 位指纹 `PreInvocation` 钩子、四档 `@container` 面板、CDP 实时隐身与 `/rp` `/spacer` 技能 |
| `e839055` / `1403081` | 适配宿主 `plugin://` 自定义协议（`/preload.js` + IIFE + `X-Sidecar-Token` + 异步 `execFile`），解决首开 `401` 与主线程阻塞 |
| `c423920` / `cb11854` (`v1.1.0`) | 实装双层 `Injection Radar` 风控雷达并完成首轮 `Carbon + High` 全仓审计加固（`14/14` 自检全绿） |
| `7d92a95` (`v1.2.1`) | 根治流式 `Intl.Segmenter` 逐字拆 `SPAN` 延迟隐藏问题（`dom_cleaner` v2）并实装默认单会话独立隔离（`session_scope.mjs`） |
| `9a3d826` (`v1.3.0`) | 第二轮 `Carbon + High` 全量审查闭环：拆出 `state_io.mjs` / `lore_and_presets.mjs` / `http_security.mjs` / `workbench_ui.js`；实装 `dom_cleaner` v3、`codeRepoGuard`、`<lore_state>` 便签、预设克隆导入导出、词库实时语法校验与近 10 轮残差历史条 |
| `418de23` (`v1.4.0`) | 实装官方零全局规则纯净主代理 `agents/rp-pure.md` 与 `agents/rp-worldbook.md`、`Carbon/Argon` vs `Neon` 自适应双文风、`dialogueAgency`、`cjkAntiCliche`、`innerThought` 与 `dom_decorator.mjs` v1 |
| `5922cd1` (`v1.4.1`) | 针对 `Antigravity 2.43.1 (stable)` 隐藏 `+` 菜单 `showSelector` 的实测特征，新增 `sidecars/panel/cdp_agent_launcher.mjs`、`POST /api/launch-agent`、面板一键启动栏与 `ctl.mjs agent` 命令 |
| `v1.5.0` | 实装「主代理与初始上下文工坊 (Agent Studio)」第 4 工作台 Tab（脱敏全景盘点 + 实时 Token 预算条 + 工具/MCP/Rules/Skills/Hooks 自由勾选 + 跨禁用态单挂 MCP 后端安全装配 + `~/.gemini/config/agents/*.md` 原生发现落盘 + 动态顶部启动栏）、`ctl.mjs inventory`、多模态发图雷达豁免 (`media_exempt`)，经两路 `Carbon + High` 并行重构审计与真浏览器双截图闭环（`27/27` 自检全绿） |
| `v1.5.2` | 根治 Windows 盘符路径（`C:/...`）触发宿主 `customization.go` / `discovery.go` 静默丢弃 `rules`/`skills` 与 `excludeDefaultComponents: true` 裁掉默认 `<user_rules>`/`<skills>` 模板及内联规则 `# ` 一级标题切裂 XML 的问题：拆出 `scripts/agent_context_attach.mjs`（`~/` 序列化、可逆托管内联块、`demoteMarkdownH1`、`# rp-studio-rules` 无索引恢复）、升级 `readSkillMeta` YAML 块标量解析并新增 `selftest_agents.mjs` 第 5 组回归（`28/28` 全绿） |
| `v1.5.3` | 中文化 `agents/rp-pure.md`、`agents/rp-worldbook.md` 描述及 `plugin.json` 摘要，并同步升级 GitHub 主页 `README.md` 全量功能介绍 |
| `v1.5.4` | 移除低效且占常驻 `<skills>` 上下文的 `skills/rp` 与 `skills/spacer` 斜杠技能及 `plugin.json` `suggestedPrompts`（桌面端统一用右侧面板 0 延迟 0 Token 操控，保留 `scripts/ctl.mjs` 终端备用），同步清理 `agents/rp-worldbook.md` 引用并在 `selftest.mjs` 与 `sync_host.mjs` 加固无 `skills/` 断言与目录清理 |
| `v1.6.0` | 3 路 Gemini 全仓安全与工程审计闭环清零：修复 P0 工坊路径白名单与凭据全脱敏、全部 16 项 P1 与 18 项 P2，拆出 `agent_markdown.mjs` / `radar_probe.mjs` / `agent_form_ui.js` 并新增 `selftest_v160.mjs`（`32/32` 全绿） |
| `v1.6.1` | 真机轨迹实证 + 3 路 Gemini Carbon 全仓复检修复：处理宿主历史 `generatorMetadata` 裁剪 `systemPrompt`/`tools`（`sessionTrackers` 跨轮记忆真实基线）、`prev.stepIndices` 跨轮工具步豁免、`prev.outputTokens` 思考结转计费与跨模型切换豁免；`sync_host.mjs` 严格最后落盘 `hooks.json`/`plugin.json` 消除热重载竞态；补齐 `/api/cdp-sync` 强制绕过负缓存、`/api/radar/mitigate` 严绑会话、`/api/agents` `413` 透传、`ctl.mjs` 环境变量清洗与前端防乱序 Toast；新增 `selftest_v161.mjs` 实现 `38/38` 自检全绿 |
| `v1.6.3` | 新增 CDP 双通道自定义主代理补齐桥接器 `sidecars/panel/cdp_agent_bridge.mjs`（WebSocket `/connect-websocket` + Fetch 双通道）与宿主级开关 `customAgentBridgeEnabled`，为自定义 Markdown 主代理补齐内置 `/compact` 与按 `invoke_subagent` 门控的内置子代理（`44/44` 自检全绿） |
| `v1.7.1` | 官方默认主代理「原壳换芯」通用双分支引擎（`default_swap_profile.mjs`、`cdp_default_swap.mjs`、`swap_ui.js`）+ 面板自由选芯下拉框 `defaultAgentSwapTarget`（**`51/51`** 全绿） |
| `v1.8.1` | 根治 Radar `#74` 后台系统通知/换核 `sysChars` 误报（`radar_helpers.mjs`）；实装多会话中途热换核、MCP/技能实时热挂载、`ctl.mjs mount` AI 自挂载与可选自动续跑队列（`session_mounts.mjs`、`mount_compiler.mjs`、`mount_api.mjs`、`cdp_default_swap_builder.mjs`、`cdp_default_swap.mjs` `1.8.0-swap.1`、`cdp_auto_continue.mjs`、`ctl_mount.mjs`）；修复 `declarativeMixinConfig` 下始终附带 `discoveryConfig.agents` 根治 ORC 内置子代理被拒；移除旧 `#pureLauncherBox` 并将 `#kernelMountBox` 上移至首屏「工作流模式」正下方；**`57/57`** 自检全绿 |
| `v1.9.0–v1.9.6` (`2a50eeb` / `8d84860`) | 非主线 `StartCascade`（含侧边提问）防误换芯修复（`1.9.2-swap.1`）；新增受保护回环桥接悬浮窗（`floating_bridge.mjs`）、无框 28px 顶栏状态条（`cdp_topbar_capsule.mjs` `1.9.5-capsule.1`）；按钮下方居中夹紧（`deltaCenter = 0px`）、服务端注入 `data-floating="1"` 消双标题与 `/de-slop` 精修（`docs/DESIGN.md`）；**`64/64`** 自检全绿 |
| `v1.9.7` (`1c82648`) | 拆出 `capsule_api.mjs` 与 `cdp_topbar_capsule_runtime.mjs`：顶栏胶囊 `1.9.7-capsule.1` 毫秒级同步（2.6–4.6 ms），新增 `isAbortedStep()` 根治 `#333` 误报；**`67/67`** 全绿 |
| `v1.9.8` (当前) | 6 包 `ais c h` 静态审计检出 **43 项缺陷（20 P1 + 23 P2）全部清零**：`p1`（`pendingNewConv` 客户端首轮绑定、`customAgentSpec` 免污染、原生 `aiSelfMountHint`、续跑 `ticketId` 幂等与 ORC 恢复、提示词预算保闭合、`set_conv_mounts` 数组校验、`convBaseHash` 持久化、WS 淘汰清理）；`p2`（CDP 目标限本地/回环并拆 `cdp_port_info.mjs`、桥接器拆 `cdp_agent_bridge_helpers.mjs` 修 WS 全帧保序/入站捕获/退避/热升级解包顺序、装饰器 v2 消 $O(N^2)$ 与豁免 `TEXTAREA`/`INPUT`）；`p3`（跨站 iframe 导航、`/preload.js` Referer、悬浮窗禁回退默认会话、80/443 Origin 校验、HTTP 413、`convId:""` 纠偏与二阶段 `abort`）；`p4`（`radar_helpers.mjs` 承载窗口与追踪纯函数，修 `-1` 清幂等、同轮重扫幂等、第 2 轮起硬拦截、开放窗口、日志快进、手动对冲态保留与并发 `model` 键）；`p5`（原型键拦截、`pre_invoke` 双向代码仓护栏与 `global` Lore、启动保 Lore、`--header=`/`-H` 内联脱敏、`sync_host` 去 `skills`、`ctl_mount` 校验、代理磁盘权威、Windows `withFileLock` 重试、`buildUnpackArgs`）；`p6`（`textarea.value` 修复、`__rpReqMut` 序号拦截、Lore 在途防丢、聚焦重建不跳首项与 `bindSwapEvents` 幂等）；新增 `v1.9.8` 3 套专项回归，**`76/76`** 全绿 |

---

## 三、标准修改、验收与发布一键闭环命令

```powershell
Set-Location "D:\AI\workspaces\gemini-rp-studio"
node ./scripts/selftest.mjs
if ($LASTEXITCODE -ne 0) { throw 'selftest failed' }
node ./scripts/sync_host.mjs
node ./scripts/sync_host.mjs --check
if ($LASTEXITCODE -ne 0) { throw 'host sync mismatch' }
agy plugin validate --strict "D:\AI\workspaces\gemini-rp-studio"
agy plugin validate --strict "C:\Users\Administrator\.gemini\config\plugins\gemini-rp-studio"
```
