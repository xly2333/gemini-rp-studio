# Gemini RP Studio 交接与零上下文 AI 接手台账 (`HANDOFF.md`)

> **最后更新**：2026-12-31 · **版本**：`v1.2.1`（实装宿主流式 `Intl.Segmenter` 跨 `SPAN` 分片零延迟隐身 v2 + 默认单会话独立隔离防跨对话串台，`16/16` 正反向自检与三端 `--strict` 校验全绿）。
> **接手首读顺序**：① 本文件 `HANDOFF.md` → ② [`docs/ENGINEERING_RULES.md`](docs/ENGINEERING_RULES.md) → ③ [`docs/HOST_CONTRACTS_AND_ARCHITECTURE.md`](docs/HOST_CONTRACTS_AND_ARCHITECTURE.md) → ④ [`docs/RADAR_AND_HOOKS_REFERENCE.md`](docs/RADAR_AND_HOOKS_REFERENCE.md) · 调研基线见 [`docs/RESEARCH_GEMINI4_AND_COMMUNITY.md`](docs/RESEARCH_GEMINI4_AND_COMMUNITY.md) 与 [`docs/decisions-injection-radar.md`](docs/decisions-injection-radar.md)。

---

## 零、其他 AI 零上下文直接接手速查（开工前必读 4 条铁律）

1. **严禁在仓库根目录创建 `AGENTS.md` / `GEMINI.md` 或 `rules/`**：
   - 本仓库根目录即 Antigravity 原生插件包（含 `plugin.json`）。根目录放 `AGENTS.md` 会被 `agy plugin validate --strict` 判为警告失败；放入 `rules/AGENTS.md` 则会作为全局常驻规则注入用户所有开发会话，破坏 `Tech` 模式 **0 Token 零打扰**承诺。开发规约统一写在 [`docs/ENGINEERING_RULES.md`](docs/ENGINEERING_RULES.md)。
2. **20 KB (`20,480 B`) 单文件硬门禁与当前高水位预警**：
   - 全仓文件受 `.git/hooks/pre-commit` 与 `scripts/selftest.mjs` 双重校验，必须为 **无 BOM UTF-8 + 纯 LF (`\n`) + `< 20,480 B`**，且禁建 `.github/workflows/`（本机静默 PAT 无 `workflow` scope）。
   - **高水位文件预警**：`scripts/core_state.mjs` 当前已达 **`20,226 B`**（仅余 254 B），`sidecars/panel/radar_classifier.mjs` (`18.1 KB`)、`sidecars/panel/cdp_cleaner.mjs` (`18.0 KB`)。**后续新增任何状态或清洗功能，必须拆分为独立新模块（如 `scripts/state_*.mjs`）导入，严禁往 `core_state.mjs` 继续堆代码**。
3. **三目录拓扑与测试物理隔离**：
   - 改代码在工作区 `D:\AI\workspaces\gemini-rp-studio`；改完必须运行 `node ./scripts/sync_host.mjs` 镜像同步至宿主运行目录 `C:\Users\Administrator\.gemini\config\plugins\gemini-rp-studio`；
   - 用户真实运行配置与校准密钥位于外部 `C:\Users\Administrator\.gemini\antigravity\plugin_data\gemini-rp-studio\`（`state.json`、`sessions.json`、`radar_secret.json`、`prompts/`）；**任何测试必须设置 `RP_STUDIO_DATA_DIR=<临时目录>`，严禁触碰正式 `PLUGIN_DATA`**。
4. **Sidecar 修改后的生效方式**：
   - 前端静态资产（`index.html`、`styles.css`、`app.js`、`radar_ui.js`）每次请求均实时读盘且 `Cache-Control: no-store`，重开右侧面板或刷新 `plugin://` `iframe.src` 即刻生效；
   - 若修改了后端常驻文件（`main.mjs`、`radar_*.mjs`、`cdp_cleaner.mjs`），同步至宿主目录后若右侧面板当前处于收起休眠态，下次点开面板即自动拉起新进程；若面板正处于打开运行态，变更 `plugin.json`（如版本号）或关闭面板再重开即由宿主重启新后端。

---

## 一、仓库、目录与核心模块职责/时限总表

| 模块路径 | 核心职责 | 关键时限 / 容量 / 门控参数 |
| :--- | :--- | :--- |
| `hooks.json` + `scripts/pre_invoke.mjs` | 模型调用前 `PreInvocation` 差量注入钩子 | 钩子超时 **`5s`**；仅 `invocationNum === 0` 执行；同会话 16 位 SHA-256 指纹未变 **`< 5ms`** 秒退 `{}` |
| `scripts/core_state.mjs` | 跨进程 `PLUGIN_DATA` 对齐、词库拼装、原子写盘与排他锁 | `.lock` `O_EXCL` 排他锁（每次退避 `12ms` × 20 次，**`3s`** 陈旧死锁自动回收）；`renameSync` 5 次退避重试；会话指纹 LRU 上限 **`200`** 条；自动对冲徽章有效期 **`10min`** |
| `scripts/session_scope.mjs` | 单会话独立状态隔离（默认 `session`）与空白新对话页单次领用（`conv_states.json`） | 默认未配置对话恒为 `Tech` 0 注入；空白页预置 TTL **`30min`**（仅 `initialNumSteps <= 3` 新会话单次领用）；会话池 LRU **`200`** 条 |
| `scripts/ctl.mjs` + `skills/{rp,spacer}/` | `/rp`、`/spacer` 斜杠技能与终端统一 CLI 控制器 | 自动读取宿主 `ANTIGRAVITY_CONVERSATION_ID` / `--conv <uuid>` / `--new-chat` / `--global` |
| `sidecars/panel/main.mjs` | `sidecar_sdk` 右侧面板 HTTP/API 服务与跨站防护 | 拦截 `sec-fetch-site: cross-site`（`403`）；按 `X-RP-Conv-Id` / `Referer` / Body 路由单会话状态与雷达快照 |
| `sidecars/panel/{dom_cleaner.mjs,cdp_cleaner.mjs}` | 免改 `app.asar` 的本地 CDP 流式跨 `SPAN` 实时 `@@` 隐身 v2 与干净复制 | 适配宿主 `Intl.Segmenter` 逐字 `<span>` 流式分片跨节点清洗（保留 React `<span>` 壳节点防卸载报错，自动热替换旧版 v1）；每 **`3s`** 轮询 + **`800ms`** 超时 + **`15s`** 负缓存 |
| `sidecars/panel/radar_log_scanner.mjs` | 第一层雷达：`language_server.log` 与 CLI 日志只读字节尾扫 | 冷启动最多截取末尾 **`256 KB`**，单次最多读 **`512 KB`**，环形事件池 **`120`** 条，支持 `inode` 与截断轮转归零；当前步严格归属窗 **`[startedAt - 1s, completedAt + 3s]`** |
| `sidecars/panel/radar_secret.mjs` | 可选免费 AI Studio Key `0600` 隔离存储与 `:countTokens` | 密钥存 `PLUGIN_DATA/radar_secret.json`（前端仅收 `***尾号`）；按 `dataDirHash + convId + stepIdx + textHash` 内存 LRU 缓存 **`64`** 条；外网请求 **`1.5s`** 超时回退本地估算 |
| `sidecars/panel/radar_classifier.mjs` + `radar_engine.mjs` | 第二层雷达：五重干扰剔除步进差分与分级自动对冲调度 | 每 **`4s`** 单飞锁（`refreshInFlight`）扫描；宿主时间信封基线初始 **`34t`**（`[20..48]` 动态平滑）；`Tech` 态绝对豁免；单步去重池 **`512`** 条，会话跟踪池 **`200`** 条 |
| `sidecars/panel/{index.html,styles.css,app.js,radar_ui.js}` | `plugin://` 协议兼容的四档 `@container` 自适应工作台 | 经典脚本 + `/preload.js` + `X-Sidecar-Token`；每 **`4s`** 轮询配单调 `mutationSeq` 防旧快照闪回；容器断点 `<480px` / `480px` / `680px` / `1060px` |
| `scripts/{selftest.mjs,selftest_radar.mjs,sync_host.mjs}` | 零依赖 `14/14` 正反向自检与双目录 SHA-256 镜像同步器 | 全程强制使用临时 `RP_STUDIO_DATA_DIR` 隔离 |

---

## 二、版本里程碑与关键提交历史（`main` 分支）

| 提交 | 核心变更与解决的问题 |
| :--- | :--- |
| `b215f32` | `v1.0.0` 初始交付：三态工作流、0–3 档中文插桩、`softMetaphor`、16 位指纹 `PreInvocation` 钩子、四档 `@container` 自适应面板、CDP `:54517` 实时隐身与干净复制、`/rp` 与 `/spacer` 斜杠技能 |
| `e839055` | 修复宿主 `plugin://` 自定义协议下面板失灵：移除丢失 query `Referer` 触发 `401` 的 `<script type="module">`，改用 `/preload.js` + 经典 IIFE 脚本，并在 `cdp_cleaner` 显式跳过 `plugin://` |
| `1403081` | 面板首开零阻塞：将快捷方式检测升级为异步 `execFile`，前端显式携带 `X-Sidecar-Token` |
| `6e8b252` | 工作区标准化收口：建立 `HANDOFF.md`、`docs/ENGINEERING_RULES.md`、`docs/HOST_CONTRACTS_AND_ARCHITECTURE.md`、`selftest.mjs` 与 `sync_host.mjs` |
| `c423920` | `v1.1.0` 实装双层 `Injection Radar`（`language_server.log` 增量尾扫 + 账单步进差分 + 可选 Key `:countTokens` 校准 + `Tech` 豁免分级自动对冲）并完整归档 `BV1SUsh6TEoK` 与 628 条社区调研文档 |
| `7dcf4a9` | 修复面板 CSS `[hidden]` 被 `.radar-mitigation-bar { display: flex }` 覆盖显示空边框的视觉缺陷 |
| `cb11854` | 完成三卷 `Carbon + High` 全仓对抗审计加固：补齐 `.lock` 跨进程排他锁、Sidecar 跨站 `403` 防护、前端 `mutationSeq` 防轮询闪回、`__ANTIGRAVITY_SIDECAR_CONFIG__` 令牌提取、跨目录缓存隔离与日志 `inode` 轮转清理（`14/14` 自检全绿） |
| `v1.2.1` | 根治两大实战痛点：① 新增 `dom_cleaner.mjs` v2 跨行内 `SPAN` 连续流剥离（自包含序列化闭包），解决宿主 `Intl.Segmenter` 流式逐字拆标点导致整段输出完才隐藏 `@@` 的延迟；② 新增 `session_scope.mjs` 默认开启单会话独立隔离（`conv_states.json` + 面板作用域开关 + `?conversationId=` 路由），开启 RP 仅对当前会话生效，绝不污染其它对话（`16/16` 自检全绿） |

---

## 三、标准修改、验收与发布一键闭环命令

在 `D:\AI\workspaces\gemini-rp-studio` 下按顺序执行（PowerShell 5.1 禁 `&&`）：

```powershell
# 1. 运行内置 14/14 全量防回归与雷达正反向反证自检（自动检查 <20KB / 无 BOM / 纯 LF）
node ./scripts/selftest.mjs
if ($LASTEXITCODE -ne 0) { throw 'selftest failed' }

# 2. 将工作区镜像同步至本机宿主目录并逐文件核对 SHA-256 一致性
node ./scripts/sync_host.mjs
node ./scripts/sync_host.mjs --check
if ($LASTEXITCODE -ne 0) { throw 'host sync mismatch' }

# 3. 运行官方严格模式插件静态校验（必须 0 errors, 0 warnings）
agy plugin validate --strict "D:\AI\workspaces\gemini-rp-studio"
agy plugin validate --strict "C:\Users\Administrator\.gemini\config\plugins\gemini-rp-studio"

# 4. 查看或复位本机真实运行状态
node ./scripts/ctl.mjs status
node ./scripts/ctl.mjs profile tech
node ./scripts/ctl.mjs spacer 0

# 5. 提交并通过本机 GCM 静默推送至 GitHub（需用户确认后执行 push）
$env:GIT_TERMINAL_PROMPT = '0'; $env:GCM_INTERACTIVE = 'never'
& "D:\AI\runtimes\git\cmd\git.exe" push origin main
agy plugin validate --strict "https://github.com/xly2333/gemini-rp-studio"
```

---

## 四、回滚与故障应急

- **切回 0 干扰纯开发态**：面板点 `Tech` + `Spacer 0`，或对话内输入 `/rp tech` 与 `/spacer 0`。
- **停用整个插件**：在客户端打开 `customization://gemini-rp-studio` 一键关闭（实时生效）。
- **清空所有运行时状态、校准密钥与微调词库**：删除 `C:\Users\Administrator\.gemini\antigravity\plugin_data\gemini-rp-studio\` 目录（下次运行自动按出厂默认重建）。
