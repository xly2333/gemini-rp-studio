# Gemini RP Studio 交接与运维台账 (`HANDOFF.md`)

> **最后更新**：2026-12-31 · **状态**：`v1.1.0`（新增双层 `Injection Radar` 隐式注入与宿主风控雷达 + 全量一手调研归档），本地与宿主安装目录 100% 同步。
> **文档导航**：[`docs/ENGINEERING_RULES.md`](docs/ENGINEERING_RULES.md) · [`docs/HOST_CONTRACTS_AND_ARCHITECTURE.md`](docs/HOST_CONTRACTS_AND_ARCHITECTURE.md) · [`docs/RADAR_AND_HOOKS_REFERENCE.md`](docs/RADAR_AND_HOOKS_REFERENCE.md) · [`docs/RESEARCH_GEMINI4_AND_COMMUNITY.md`](docs/RESEARCH_GEMINI4_AND_COMMUNITY.md) · [`docs/decisions-injection-radar.md`](docs/decisions-injection-radar.md)

---

## 一、仓库、目录与持久化映射

| 角色 | 路径 / 地址 | 说明 |
| :--- | :--- | :--- |
| **GitHub 远端仓库** | `https://github.com/xly2333/gemini-rp-studio` | `Public`（MIT 协议，主分支 `main`，支持 `agy plugin validate/install` 直连校验） |
| **本地开发工作区** | `D:\AI\workspaces\gemini-rp-studio` | Git 主仓，含 `.git/hooks/pre-commit`（20 KB + 密钥门禁）、`selftest.mjs`、`sync_host.mjs` |
| **宿主插件安装目录** | `C:\Users\Administrator\.gemini\config\plugins\gemini-rp-studio` | Antigravity 实时加载目录（由 `node ./scripts/sync_host.mjs` 一键镜像同步） |
| **用户持久化数据目录** | `C:\Users\Administrator\.gemini\antigravity\plugin_data\gemini-rp-studio` | 存放 `state.json`、`sessions.json`（200 会话 LRU）、可选 `radar_secret.json`（`0600` 校准密钥）与自定义 `prompts/`，重装不丢 |

---

## 二、版本里程碑与关键修复记录

| 提交 | 核心变更与解决的问题 |
| :--- | :--- |
| `b215f32` | 初始完整交付：三态工作流（`tech`/`rp_lite`/`rp_full`）、0–3 档中文插桩、`softMetaphor` 软过审、16 位 SHA-256 会话差量 `PreInvocation` 钩子、四档 `@container` 自适应右侧面板、本地 CDP `:54517` 实时 `@@` 隐身与干净复制守护、`/rp` 与 `/spacer` 斜杠技能 |
| `e839055` | **修复宿主 `plugin://` 协议下面板按钮失灵**：移除 `index.html` 中在 `plugin://` 自定义协议下因丢失 `Referer` `?token=` 而报 `401` 的 `<script type="module">`，改用 `/preload.js` + 经典 IIFE `<script src="/app.js">`，并在 `cdp_cleaner.mjs` 显式豁免 `plugin://` 目标 |
| `1403081` | **消除面板首开点击延迟与增强令牌兼容**：将 `main.mjs` 中 `powershell.exe` 快捷方式检测从阻塞式 `execFileSync` 升级为异步 `execFile`，并在 `app.js` 显式附带 `X-Sidecar-Token` 请求头 |
| `6e8b252` | 工作区标准化收口：新增 `HANDOFF.md`、`docs/ENGINEERING_RULES.md`、`docs/HOST_CONTRACTS_AND_ARCHITECTURE.md`、`scripts/selftest.mjs` 与 `scripts/sync_host.mjs` |
| `HEAD`（`v1.1.0`） | **实装双层 `Injection Radar`（隐式注入与宿主风控雷达）并归档全部一手调研**：新增 `radar_log_scanner.mjs`（`language_server.log` 字节偏移增量扫描 + 时间窗门控）、`radar_secret.mjs`（可选免费 AI Studio Key `:countTokens` 单步缓存校准）、`radar_engine.mjs`（五重干扰剔除账单步进差分 + `Tech` 豁免单步去重分级自动对冲）、`radar_ui.js` 及 `selftest_radar.mjs`，完整收录 `BV1SUsh6TEoK` 与 628 条社区实测报告 |

---

## 三、核心踩坑结论速查（详见 `docs/HOST_CONTRACTS_AND_ARCHITECTURE.md`）

1. **右侧栏 `plugin://` 协议禁 ES Module 外链脚本**：宿主 `plugin://gemini-rp-studio--panel-<port>/?token=...` 依赖 `Referer` 或 `X-Sidecar-Token` 鉴权；`<script type="module" src="/app.js">` 在自定义 scheme 下不带 query Referer 会必现 `401 Unauthorized`。必须用经典 `<script>` + `/preload.js`。
2. **跨进程 `PLUGIN_DATA` 环境变量不对称**：宿主仅给 Hook 注入 `PLUGIN_DATA`，给 Sidecar 注入的是 `ANTIGRAVITY_EXECUTABLE_DATA_DIR`，CLI 则两者皆无。统一由 `core_state.mjs` 的 `resolveDataDir()` 通过 `tmpdir` 作用域指针与目录反推对齐到 `~/.gemini/antigravity/plugin_data/gemini-rp-studio`。
3. **CDP `/json/version` 识别与自豁免**：Antigravity 2.43.1 的 `/json/version` 中 `Antigravity` 字样在 `User-Agent` 而非 `Browser` 字段；枚举 `/json/list` 时必须跳过 `data:`、`devtools://` 与 `plugin://` 侧栏扩展，配合 `data-rp-studio-panel="true"` 防止误洗自身预览框。
4. **`PreInvocation` 防抖与严格 protojson**：`invocationNum > 0`（工具回调后模型续写）必须直接输出 `{}`；`stdout` 顶层仅允许 `injectSteps` 与可选 `terminationBehavior`，且 `systemMessage` 必须是双层嵌套对象。
5. **外审报错必先回滚**：若某轮触发外审截断或拒答，必须先在聊天界面删除/回滚报错那一轮消息再开 `Spacer 2/1` 或 `softMetaphor` 重试，切勿带着拒答记录继续追问。

---

## 四、日常运维、自检与发布命令

在 `D:\AI\workspaces\gemini-rp-studio` 下执行：

```powershell
# 1. 运行内置全量防回归自检（隔离临时目录，不改正式 state.json）
node ./scripts/selftest.mjs

# 2. 将工作区改动同步至本机宿主插件目录并校验 SHA-256 一致性
node ./scripts/sync_host.mjs
node ./scripts/sync_host.mjs --check

# 3. 运行官方严格插件校验（必须 0 errors, 0 warnings）
agy plugin validate --strict "D:\AI\workspaces\gemini-rp-studio"
agy plugin validate --strict "C:\Users\Administrator\.gemini\config\plugins\gemini-rp-studio"

# 4. 查看或复位当前真实运行档位（例如试玩后切回纯开发零打扰态）
node ./scripts/ctl.mjs status
node ./scripts/ctl.mjs profile tech
node ./scripts/ctl.mjs spacer 0

# 5. 检查 / 开启 / 撤销桌面快捷方式 --remote-debugging-port=0
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ./scripts/enable_cdp_shortcut.ps1 -StatusOnly
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ./scripts/enable_cdp_shortcut.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File ./scripts/enable_cdp_shortcut.ps1 -Undo

# 6. 静默推送至 GitHub
$env:GIT_TERMINAL_PROMPT = '0'; $env:GCM_INTERACTIVE = 'never'
& "D:\AI\runtimes\git\cmd\git.exe" push origin main
```

---

## 五、回滚与停用指南

- **临时切回纯客观工程态（不停用插件）**：面板点选 `Tech` + `Spacer 0`，或在任意对话输入 `/rp tech` 与 `/spacer 0`（0 注入、0 额外 Token）。
- **停用或启用整个插件**：在 Antigravity 打开 `customization://gemini-rp-studio` 页面一键关闭/开启（实时生效）。
- **重置全部自定义状态与词库**：删除 `C:\Users\Administrator\.gemini\antigravity\plugin_data\gemini-rp-studio\` 目录（或在面板「在线词库微调」点击「全部重置」并切回 `Tech`）。
