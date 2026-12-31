# Gemini RP Studio 工程开发规范 (`docs/ENGINEERING_RULES.md`)

> **为什么本文件不在根目录叫 `AGENTS.md`？**
> 本仓库根目录本身即为 Antigravity 原生插件目录（含 `plugin.json`）：
> 1. 若在插件根目录放 `AGENTS.md` / `GEMINI.md`，`agy plugin validate --strict` 会报 `⚠ never loaded: plugins load rules only from rules/` 警告导致严格校验失败；
> 2. 若移入 `rules/AGENTS.md`，它会在所有启用本插件的用户会话中作为全局 `always_on` 规则无条件注入，直接破坏 `Tech` 模式 **0 Token 零打扰**的核心承诺。
> 因此开发规范统一收口于本文件，并由 `HANDOFF.md` 与全局 `MACHINE_GUIDE.md` 首行指路，且由 `scripts/selftest.mjs` 硬性拦截根 `AGENTS.md` / `GEMINI.md` / `rules/`。

## 1. 定位与三目录隔离边界

- **工程源码仓**：`D:\AI\workspaces\gemini-rp-studio`（绑定 `https://github.com/xly2333/gemini-rp-studio`，主分支 `main`）。
- **宿主运行安装目录**：`C:\Users\Administrator\.gemini\config\plugins\gemini-rp-studio`（Antigravity 实时加载此处；每次修改工作区后必跑 `node ./scripts/sync_host.mjs` 并校验 `--check`）。
- **用户持久化状态目录**：`C:\Users\Administrator\.gemini\antigravity\plugin_data\gemini-rp-studio\`（存 `state.json`、`sessions.json` 与在线自定义 `prompts/`，脱离源码树，重装不丢配置）。
- **测试隔离红线**：任何自动化测试必须显式传入 `RP_STUDIO_DATA_DIR=<临时目录>`，严禁读写或污染正式 `PLUGIN_DATA/state.json`。

## 2. 编码、体积与 Git 门禁

- 全部源码、配置、词库、PowerShell 与文档一律 **无 BOM UTF-8 + 纯 LF (`\n`)**。
- 单文件严格 **`< 20,480 B` (20 KB)**，由 `.git/hooks/pre-commit` 与 `scripts/selftest.mjs` 双重拦截；超限必须拆模块，严禁 `--no-verify` 绕过。
- **`core_state.mjs` 体积封顶红线**：`scripts/core_state.mjs` 当前已达 `20,226 B` 水位，后续新增任何辅助逻辑必须拆分为独立子模块（如 `scripts/state_*.mjs`），严禁继续向 `core_state.mjs` 追加代码。
- **禁建 `.github/workflows/`**：本机 GitHub 静默 PAT 未勾选 `workflow` scope，新增 workflow 文件会导致 `git push` 被远端拒绝。
- 提交或修改前先搜索 `scripts/core_state.mjs` 已有状态与词库函数，同一业务规则只保留一处事实源。

## 3. `prove-it` 防回归拦截表（历史真坑硬拦截）

| 核心规则与历史踩坑 | 自动拦截手段 |
| :--- | :--- |
| **插件根目录禁放 `AGENTS.md` / `GEMINI.md` 及 `rules/`**（防 `--strict` 告警与防污染用户全局上下文） | `scripts/selftest.mjs` 静态断言 + `agy plugin validate --strict` |
| **`plugin://` 侧边栏禁 `<script type="module">`**（自定义协议剥离 `Referer` 中的 `?token=` 导致 `401` 面板失灵） | `scripts/selftest.mjs` 静态断言 `index.html` 含 `/preload.js` 且无 `type="module"`，`app.js` 必带 `X-Sidecar-Token` |
| **Sidecar 主线程禁同步子进程**（`execFileSync` 调 PowerShell 会阻塞点击响应 ~400ms） | `scripts/selftest.mjs` 静态断言 `main.mjs` 零 `execFileSync` |
| **面板全宽四档自适应**（禁锁死 `max-width: 560px`，须随侧栏拉宽展开 1 / 2 / 3 栏） | `scripts/selftest.mjs` 校验 `@container shell` (`680px` / `1060px`) 与 `@container card` (`480px`) |
| **CDP 守护豁免自身与侧栏扩展**（禁洗掉面板预览框或其它 `plugin://` 视图的 `@@`） | `cdp_cleaner.mjs` 过滤 `plugin://` + `index.html` `data-rp-studio-panel="true"`，`selftest.mjs` 实测跳过 |
| **`PreInvocation` 防抖与严格 protojson**（`invocationNum > 0` 必退 `{}`，禁多余顶层键，双层 `systemMessage`） | `scripts/selftest.mjs` 启动真实子进程覆盖 10 项状态机流转 |
| **`prompts/*` 分词洁净度**（正向电报流 `key -> value`，禁传统越狱词，禁单词间 `/` 与 `+` 粘连） | `scripts/selftest.mjs` 逐文件扫描全部 10 个词库 |
| **`Injection Radar` 防误报与自动对冲护栏**（`Tech` 态豁免、工具/技能轮豁免、长输入无 Key 防假 `+55`、日志 `inode` 轮转与时间窗防跨窗串台、单步去重、密钥 `0600` 跨目录缓存隔离零明文泄露） | `scripts/selftest_radar.mjs`（由 `selftest.mjs` 自动串联执行，共 `16/16` 正反向套件） |
| **宿主流式 `Intl.Segmenter` 跨 `SPAN` 分片实时隐藏与序列化闭包自包含**（流式吐字期间标点被拆为 `<span>@</span><span>@</span>`，须在块内行内流跨节点剥离 `nodeValue` 且禁删 React `<span>` 壳节点；`.toString()` 注入函数禁引用外部模块变量） | `sidecars/panel/dom_cleaner.mjs` v2 + `scripts/selftest.mjs` 真实 `Intl.Segmenter` 分片断言与 `new Function` 纯净作用域门禁 |
| **单会话独立作用域防跨对话串台注入**（默认 `scopeMode: "session"` 按 `conversationId` 存入 `conv_states.json`，`GET /api/state?conversationId=` 适配 `sidecar_sdk` `data.conversationId` 解析；空白页预置仅由下一条 `initialNumSteps <= 3` 新对话单次领用） | `scripts/session_scope.mjs` + `app.js` + `main.mjs` + `scripts/selftest.mjs` 多会话隔离与单次领用断言 |
| **跨进程文件锁、跨站 `403` 防护与前端防闪回**（`state.json`/`sessions.json`/`conv_states.json` `.lock` 排他锁、`isTrustedSidecarRequest` 拦 `cross-site`、`mutationSeq` 丢弃过时轮询、`[hidden]` `!important` 防 flex 覆盖） | `core_state.mjs` + `session_scope.mjs` + `main.mjs` + `app.js` + `styles.css` + `selftest.mjs` 容错套件 |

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
- 宿主底层契约与架构细节：[`HOST_CONTRACTS_AND_ARCHITECTURE.md`](HOST_CONTRACTS_AND_ARCHITECTURE.md)
- 6 大钩子全表与风控雷达数学模型：[`RADAR_AND_HOOKS_REFERENCE.md`](RADAR_AND_HOOKS_REFERENCE.md)
- Gemini 4 过滤机理、628 条社区情报与旧预设审计：[`RESEARCH_GEMINI4_AND_COMMUNITY.md`](RESEARCH_GEMINI4_AND_COMMUNITY.md)
- 雷达深挖设计决策记录：[`decisions-injection-radar.md`](decisions-injection-radar.md)
