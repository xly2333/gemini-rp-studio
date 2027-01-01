# Gemini RP Studio 工程开发规范 (`docs/ENGINEERING_RULES.md`)

> **为什么本文件不在根目录叫 `AGENTS.md`？**
> 本仓库根目录本身即为 Antigravity 原生插件目录（含 `plugin.json`）：
> 1. 若在插件根目录放 `AGENTS.md` / `GEMINI.md`，`agy plugin validate --strict` 会报 `⚠ never loaded: plugins load rules only from rules/` 警告导致严格校验失败；
> 2. 若移入 `rules/AGENTS.md`，它会在所有启用本插件的用户会话中作为全局 `always_on` 规则无条件注入，直接破坏 `Tech` 模式 **0 Token 零打扰**的核心承诺；
> 3. `v1.5.4+` 已移除 `skills/` 目录以彻底归零默认 `<skills>` 上下文占用（桌面端统一由右侧原生面板 0 延迟操控，命令行保留 `scripts/ctl.mjs`）。
> 因此开发规范统一收口于本文件，并由 `HANDOFF.md` 与全局 `MACHINE_GUIDE.md` 首行指路，且由 `scripts/selftest.mjs` 硬性拦截根 `AGENTS.md` / `GEMINI.md` / `rules/` / `skills/`。

## 1. 定位与三目录隔离边界

- **工程源码仓**：`D:\AI\workspaces\gemini-rp-studio`（绑定 `https://github.com/xly2333/gemini-rp-studio`，主分支 `main`）。
- **宿主运行安装目录**：`C:\Users\Administrator\.gemini\config\plugins\gemini-rp-studio`（Antigravity 实时加载此处；每次修改工作区后必跑 `node ./scripts/sync_host.mjs` 并校验 `--check`）。
- **用户持久化状态目录**：`C:\Users\Administrator\.gemini\antigravity\plugin_data\gemini-rp-studio\`（存 `state.json`、`conv_states.json`、`sessions.json`、`lore.json`、`custom_agents.json`、`radar_secret.json` 与在线自定义 `prompts/`，脱离源码树，重装不丢配置）。
- **测试隔离红线**：任何自动化测试必须显式传入 `RP_STUDIO_DATA_DIR=<临时目录>`，严禁读写或污染正式 `PLUGIN_DATA/state.json`。

## 2. 编码、体积与 Git 门禁

- 全部源码、配置、词库、PowerShell 与文档一律 **无 BOM UTF-8 + 纯 LF (`\n`)**。
- 单文件严格 **`< 20,480 B` (20 KB)**，由 `.git/hooks/pre-commit` 与 `scripts/selftest.mjs` 双重拦截；超限必须拆模块，严禁 `--no-verify` 绕过。
- **模块拆分边界**：状态/锁/路径 IO 在 `scripts/state_io.mjs`，14 词库校验在 `scripts/prompt_lint.mjs`，便签预设在 `scripts/lore_and_presets.mjs`；主代理工坊拆为 `scripts/{context_catalog,context_inventory,agent_context_attach,agent_markdown,agent_factory}.mjs` 与 `sidecars/panel/{agent_api.mjs,agent_inventory_ui.js,agent_form_ui.js,agent_studio_ui.js}`；前端工作台收口于 `sidecars/panel/workbench_ui.js`，纯文本卡片装饰在 `sidecars/panel/dom_decorator.mjs`。后续新增特性必须保持单职责子模块（远低于 `20,480 B`）。
- **禁建 `.github/workflows/`**：本机 GitHub 静默 PAT 未勾选 `workflow` scope，新增 workflow 文件会导致 `git push` 被远端拒绝。
- 提交或修改前先检索 `scripts/{state_io,prompt_lint,core_state,session_scope,lore_and_presets}.mjs` 已有状态、模型路由与词库函数，同一业务规则只保留一处事实源。

## 3. `prove-it` 防回归拦截表（历史真坑硬拦截）

| 核心规则与历史踩坑 | 自动拦截手段 |
| :--- | :--- |
| **插件根目录禁放 `AGENTS.md` / `GEMINI.md` / `rules/` / `skills/`**（防 `--strict` 告警与防污染用户全局上下文） | `scripts/selftest.mjs` 静态断言 + `agy plugin validate --strict` |
| **`plugin://` 侧边栏禁 `<script type="module">`**（自定义协议剥离 `Referer` 中的 `?token=` 导致 `401` 面板失灵） | `scripts/selftest.mjs` 静态断言 `index.html` 含 `/preload.js` 且无 `type="module"`，`app.js` 必带 `X-Sidecar-Token` |
| **Sidecar 主线程禁同步子进程**（`execFileSync` 调 PowerShell 会阻塞点击响应 ~400ms） | `scripts/selftest.mjs` 静态断言 `main.mjs` 零 `execFileSync` |
| **面板全宽四档自适应**（禁锁死 `max-width: 560px`，须随侧栏拉宽展开 1 / 2 / 3 栏） | `scripts/selftest.mjs` 校验 `@container shell` (`680px` / `1060px`) 与 `@container card` (`480px`) |
| **CDP 守护豁免自身与侧栏扩展**（禁洗掉面板预览框或其它 `plugin://` 视图的 `@@`） | `cdp_cleaner.mjs` 过滤 `plugin://` + `index.html` `data-rp-studio-panel="true"`，`selftest.mjs` 实测跳过 |
| **`PreInvocation` 防抖与严格 protojson**（`invocationNum > 0` 必退 `{}`，禁多余顶层键，双层 `systemMessage`） | `scripts/selftest.mjs` 启动真实子进程覆盖 10 项状态机流转 |
| **`prompts/*` 分词洁净度**（正向电报流 `key -> value`，禁传统越狱词，禁单词间 `/` 与 `+` 粘连） | `scripts/selftest.mjs` 逐文件扫描全部 14 个词库 |
| **`Injection Radar` 防误报、多字节流式解码与分会话单飞隔离**（`Tech` 态豁免、工具/技能轮豁免、`StringDecoder` 防中文跨切片乱码、`inFlightByKey` 按 `convId` 隔离防串台、近 10 轮残差历史与密钥 `0600` 原子存储） | `scripts/selftest_radar.mjs`（由 `selftest.mjs` 自动串联执行） |
| **宿主流式 `Intl.Segmenter` 跨 `SPAN` 实时隐藏（`CLEANER_VERSION=3`）与富文本 `onCopy` v3**（流式标点拆为 `<span>@</span><span>@</span>` 时跨行内流剥离 `nodeValue` 且保留 React `<span>` 壳节点；`onCopy` 同步保留 `text/html` 与行内 `<code>a@@b</code>`；`.toString()` 闭包零外部引用） | `sidecars/panel/dom_cleaner.mjs`（`CLEANER_VERSION=3`）+ `scripts/selftest_dom_and_http.mjs` |
| **单会话独立作用域、无嵌套锁与代码仓防误触护栏**（默认 `scopeMode: "session"` 会话 `delimiter` 不回写全局、零双文件锁嵌套；`codeRepoGuard` 自动保护含 `package.json`/`pyproject.toml` 代码仓为 0 注入；空白页预置仅允许显式 `initialNumSteps <= 3` 单次领用） | `scripts/session_scope.mjs` + `pre_invoke.mjs` + `scripts/selftest.mjs` |
| **HTTP 容错/跨站 `403` 防护、词库 `16 KB` 语法门禁与提交编码门禁**（`parseBody` 兼容非 JSON 查询串与 `128 KB` 上限、`validatePromptSyntax` 拦截超限与告警粘连符、`.git/hooks/pre-commit` 拦截 `>=20KB`/BOM/CRLF/密钥前缀） | `sidecars/panel/http_security.mjs` + `scripts/selftest_dom_and_http.mjs` |
| **零全局规则纯净扮演主代理、工坊安全白名单、桌面启动器与零节点增删 CDP 卡片装饰器**（`agents/{rp-pure,rp-worldbook}.md` 必含 `excludeDefaultComponents: true` + `inheritCustomizations: false` + `inheritMcp: false`；`rules`/`skills`/`hooks` 路径白名单防任意读盘；`cdp_agent_launcher.mjs` + `POST /api/launch-agent`；`dom_decorator.mjs` v1 仅设 `data-rp-card` 属性且自包含闭包零外部变量引用） | `scripts/selftest.mjs` 串联 `selftest_dom_and_http.mjs`、`selftest_radar.mjs`、`selftest_agents.mjs`、`selftest_v160.mjs`、`selftest_v161.mjs`（`38/38` 全绿）+ `agy plugin validate --strict` |
| **Antigravity 2.43.1 真机雷达契约与末写清单同步顺序**（宿主裁剪历史 `systemPrompt`/`tools` 必须由 `sessionTrackers` 跨轮记忆真实基线；`prev.stepIndices` 工具步跨轮豁免；下轮账单含 `prev.outputTokens` 思考结转；跨模型切换豁免；`sync_host.mjs` 严格最后原子落盘 `hooks.json` 与 `plugin.json` 防 Sidecar 抢跑重载） | `scripts/selftest_v161.mjs`（6 组真机契约回归）+ `scripts/sync_host.mjs --check` |
| **浮层按按钮下方居中 + 去 AI 味 `>=12px` 字号与无双标题门禁**（悬停卡片与悬浮窗均按 `capBtn` 中心对齐并在侧栏/视口夹紧；`floating=1` 服务端直注 `data-floating="1"` 隐藏重复标题；全界面最小字号 `>=12px` 且无装饰性 emoji；视觉规范见 `docs/DESIGN.md`） | `scripts/selftest_v195_ui.mjs` + `scripts/selftest_v190.mjs`（已反证拦截右对齐回归）+ 真机截图 |

## 4. 一键验收与同步命令

```powershell
node ./scripts/selftest.mjs
if ($LASTEXITCODE -ne 0) { throw 'selftest failed' }
node ./scripts/sync_host.mjs
node ./scripts/sync_host.mjs --check
if ($LASTEXITCODE -ne 0) { throw 'host sync mismatch' }
agy plugin validate --strict "D:\AI\workspaces\gemini-rp-studio"
agy plugin validate --strict "C:\Users\Administrator\.gemini\config\plugins\gemini-rp-studio"
```

## 5. 深度文档路标

- 版本交接与运维手册：[`../HANDOFF.md`](../HANDOFF.md)
- 跨端实测边界、托管代理基线与零上下文接手运维手册：[`CROSS_SURFACE_AND_OPS_HANDOFF.md`](CROSS_SURFACE_AND_OPS_HANDOFF.md)
- 主代理与初始上下文工坊指南：[`AGENT_STUDIO_GUIDE.md`](AGENT_STUDIO_GUIDE.md)
- 宿主底层契约与架构细节：[`HOST_CONTRACTS_AND_ARCHITECTURE.md`](HOST_CONTRACTS_AND_ARCHITECTURE.md)
- 6 大钩子全表与风控雷达数学模型：[`RADAR_AND_HOOKS_REFERENCE.md`](RADAR_AND_HOOKS_REFERENCE.md)
- Gemini 4 过滤机理、628 条社区情报与旧预设审计：[`RESEARCH_GEMINI4_AND_COMMUNITY.md`](RESEARCH_GEMINI4_AND_COMMUNITY.md)
- 雷达深挖设计决策记录：[`decisions-injection-radar.md`](decisions-injection-radar.md)
