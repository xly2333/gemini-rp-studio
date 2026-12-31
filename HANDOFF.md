# Gemini RP Studio 交接与零上下文 AI 接手台账 (`HANDOFF.md`)

> **最后更新**：2026-12-31 · **版本**：`v1.3.0`（完成第二轮三卷 `Carbon + High` 全仓审查闭环：根治全部 6 项并发/解析/边界隐患并实装 5 项高价值创作与隔离能力，`20/20` 正反向自检与三端 `--strict` 校验全绿）。
> **接手首读顺序**：① 本文件 `HANDOFF.md` → ② [`docs/ENGINEERING_RULES.md`](docs/ENGINEERING_RULES.md) → ③ [`docs/HOST_CONTRACTS_AND_ARCHITECTURE.md`](docs/HOST_CONTRACTS_AND_ARCHITECTURE.md) → ④ [`docs/RADAR_AND_HOOKS_REFERENCE.md`](docs/RADAR_AND_HOOKS_REFERENCE.md) · 调研基线见 [`docs/RESEARCH_GEMINI4_AND_COMMUNITY.md`](docs/RESEARCH_GEMINI4_AND_COMMUNITY.md) 与 [`docs/decisions-injection-radar.md`](docs/decisions-injection-radar.md)。

---

## 零、其他 AI 零上下文直接接手速查（开工前必读 4 条铁律）

1. **严禁在仓库根目录创建 `AGENTS.md` / `GEMINI.md` 或 `rules/`**：
   - 本仓库根目录即 Antigravity 原生插件包（含 `plugin.json`）。根目录放 `AGENTS.md` 会被 `agy plugin validate --strict` 判为警告失败；放入 `rules/AGENTS.md` 则会作为全局常驻规则注入用户所有开发会话，破坏 `Tech` 模式 **0 Token 零打扰**承诺。开发规约统一写在 [`docs/ENGINEERING_RULES.md`](docs/ENGINEERING_RULES.md)。
2. **20 KB (`20,480 B`) 单文件硬门禁与当前水位分布**：
   - 全仓文件受 `.git/hooks/pre-commit`（拦截 `>=20480 B`、UTF-8 BOM、CRLF 与凭证前缀）与 `scripts/selftest.mjs` 双重校验，必须为 **无 BOM UTF-8 + 纯 LF (`\n`) + `< 20,480 B`**，且禁建 `.github/workflows/`（本机静默 PAT 无 `workflow` scope）。
   - 当前最高水位：`scripts/selftest_radar.mjs` (`19,981 B`)、`scripts/core_state.mjs` (`18,565 B`，已拆分出 `state_io.mjs` 与 `lore_and_presets.mjs`)、`sidecars/panel/index.html` (`18.3 KB`)、`sidecars/panel/app.js` (`18.2 KB`)。新增大型功能请保持单职责独立子模块。
3. **三目录拓扑与测试物理隔离**：
   - 改代码在工作区 `D:\AI\workspaces\gemini-rp-studio`；改完必须运行 `node ./scripts/sync_host.mjs` 原子镜像同步至宿主目录 `C:\Users\Administrator\.gemini\config\plugins\gemini-rp-studio`；
   - 用户真实运行数据位于外部 `C:\Users\Administrator\.gemini\antigravity\plugin_data\gemini-rp-studio\`（`state.json`、`conv_states.json`、`sessions.json`、`lore.json`、`radar_secret.json`、`prompts/`）；**任何测试必须显式设置 `RP_STUDIO_DATA_DIR=<临时目录>`，严禁触碰正式 `PLUGIN_DATA`**。
4. **Sidecar 在线热重载规则**：
   - 前端静态资源每次请求实时读盘且 `Cache-Control: no-store`；
   - 修改后端 `sidecars/panel/*.mjs` 后，同步宿主并递增 `plugin.json` 的 `version` 字段，Antigravity 插件监视器会自动在新端口无感热重启 Sidecar 服务并重挂 `plugin://` 面板（严禁无过滤强杀 `node.exe`）。

---

## 一、全模块职责与关键时限/容量总表

| 模块路径 | 核心职责 | 关键时限 / 容量 / 门控参数 |
| :--- | :--- | :--- |
| `hooks.json` + `scripts/pre_invoke.mjs` | 模型调用前 `PreInvocation` 差量注入、代码仓自动护栏与设定便签拼装 | 钩子超时 **`5s`**；仅 `invocationNum === 0` 执行；同会话 16 位指纹未变 **`< 5ms`** 秒退 `{}`；识别 `package.json`/`pyproject.toml` 等代码仓默认保护为 `Tech` 0 注入 |
| `scripts/state_io.mjs` + `scripts/core_state.mjs` | 跨进程 `PLUGIN_DATA` 对齐、PID 存活排他锁、词库拼装与实时语法校验 | `.lock` 含 `{pid, at}`（`3.5s` 且原 PID 已退出或 `15s` 超限自动回收）；会话指纹 LRU **`200`** 条；自定义词库上限 **`16 KB`** + 越狱词/`/+` 粘连检测 |
| `scripts/session_scope.mjs` | 单会话独立状态隔离（默认 `session`）与空白页单次预置（`conv_states.json`） | 会话 `delimiter` 严格隔离不回写全局；零双文件嵌套锁；空白页预置 TTL **`30min`**（仅显式 `initialNumSteps <= 3` 新会话单次领用） |
| `scripts/lore_and_presets.mjs` | 会话级剧情设定便签（`<lore_state>`）与预设克隆 / JSON 导入导出 / 会话重置 | 单会话便签上限 **`4,000` 字符**（LRU **`200`** 条）；支持 `reanchor`（省流）/ `always` / `off`；导出严格剔除任何密钥 |
| `scripts/ctl.mjs` + `skills/{rp,spacer}/` | `/rp`、`/spacer` 斜杠技能与终端统一 CLI 控制器 | 自动读取宿主 `ANTIGRAVITY_CONVERSATION_ID` / `--conv` / `--new-chat` / `--global`；支持 `lore`、`clone`、`reset`、`export`、`import` |
| `sidecars/panel/{http_security.mjs,main.mjs}` | `sidecar_sdk` 右侧面板 HTTP/API 服务、跨站 `403` 防护与容错解析 | `parseBody` 兼容 JSON/查询串且限制 **`<= 128 KB`**；`runShortcutHelper` 单飞锁（`8s` 超时） |
| `sidecars/panel/{dom_cleaner.mjs,cdp_cleaner.mjs}` | 本地 CDP 流式跨 `SPAN` 实时 `@@` 隐身 v3 + 混排富文本干净复制 | 跨 `Intl.Segmenter` 逐字 `<span>` 行内流零延迟剥离（保留 React `<span>` 壳节点，自包含闭包热替换旧版）；`onCopy` 同步保留 `text/html` 标签与行内 `<code>a@@b</code>` |
| `sidecars/panel/radar_log_scanner.mjs` | 第一层雷达：`language_server.log` 与 CLI 日志 `StringDecoder` 流式尾扫 | `StringDecoder('utf8')` 防多字节中文跨切片乱码；剔除 `> 7d` 陈旧日志；当前步严格归属窗 **`[startedAt - 1s, completedAt + 3s]`** |
| `sidecars/panel/radar_secret.mjs` | 可选免费 AI Studio Key `0600` 原子隔离存储与 `:countTokens` | 原子写盘 + `0600`；内存 LRU **`128`** 条；外网 **`1.5s`** 超时无缝回退本地估算 |
| `sidecars/panel/{radar_classifier.mjs,radar_engine.mjs}` | 第二层雷达：步进差分、按会话分桶单飞锁与近 10 轮残差历史条 | `inFlightByKey` 按 `convId` 隔离防串台；`historyByConv` 保留每会话近 **`10`** 轮残差；`Tech` 态绝对豁免改档 |
| `sidecars/panel/{index.html,styles.css,app.js,radar_ui.js,workbench_ui.js}` | 四档 `@container` 自适应三标签工作台 | `apiCall` **`8.5s`** 超时；顶层标准 CSS 变量；三标签（实时预览 / 词库微调带实时校验 / 便签与预设克隆导入导出） |
| `scripts/{selftest.mjs,selftest_dom_and_http.mjs,selftest_radar.mjs,sync_host.mjs}` | 零依赖 `20/20` 正反向自检套件与原子 SHA-256 宿主镜像同步器 | 全程强制使用临时 `RP_STUDIO_DATA_DIR` 物理隔离 |

---

## 二、版本里程碑与关键提交历史（`main` 分支）

| 提交 / 版本 | 核心变更与解决的问题 |
| :--- | :--- |
| `b215f32` (`v1.0.0`) | 初始交付：三态工作流、0–3 档中文插桩、`softMetaphor`、16 位指纹 `PreInvocation` 钩子、四档 `@container` 面板、CDP 实时隐身与 `/rp` `/spacer` 技能 |
| `e839055` / `1403081` | 适配宿主 `plugin://` 自定义协议（`/preload.js` + IIFE + `X-Sidecar-Token` + 异步 `execFile`），解决首开 `401` 与主线程阻塞 |
| `c423920` / `cb11854` (`v1.1.0`) | 实装双层 `Injection Radar` 风控雷达并完成首轮 `Carbon + High` 全仓审计加固（`14/14` 自检全绿） |
| `7d92a95` (`v1.2.1`) | 根治流式 `Intl.Segmenter` 逐字拆 `SPAN` 延迟隐藏问题（`dom_cleaner` v2）并实装默认单会话独立隔离（`session_scope.mjs`） |
| `v1.3.0` (当前) | 完成第二轮 `Carbon + High` 全量审查闭环：拆出 `state_io.mjs` / `lore_and_presets.mjs` / `http_security.mjs` / `workbench_ui.js`；修复 `parseBody` 容错、分会话单飞锁、无嵌套双文件锁、UTF-8 多字节流式日志解码与富文本 `onCopy`（`dom_cleaner` v3）；新增代码仓自动防误触护栏（`codeRepoGuard`）、会话 `<lore_state>` 设定便签、预设克隆/JSON 导入导出、词库实时分词校验与雷达近 10 轮残差历史条（`20/20` 自检全绿） |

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
