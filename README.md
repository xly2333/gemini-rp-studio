# Gemini RP Studio (`gemini-rp-studio`)

[![Antigravity Plugin](https://img.shields.io/badge/Antigravity-Native%20Plugin-4f46e5.svg)](#)
[![Version](https://img.shields.io/badge/Version-v1.9.8-0ea5e9.svg)](#)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

> **中文** · Google Antigravity 原生创作隔离、**默认主代理原壳换芯与热挂载**、**主代理与初始上下文工坊**及双层风控雷达套件（`v1.9.8`）：全量修复 6 包静态审计 **43 项缺陷（20 P1 + 23 P2）**；零全局规则纯净扮演主代理（`rp-pure` 首轮仅 **`~450t`**）、官方默认主代理双分支换芯与单对话中途热换核/MCP&技能热挂载、毫秒级实时同步的无框 28px 顶栏状态条与按钮下方居中悬浮窗、三态工作流单会话隔离、`Carbon/Neon` 双文风、0–3 档中文插桩、`PreInvocation` 差量钩子、CDP 隐身 v3 + 卡片美化 v2 及双层 `Injection Radar`（**`76/76`** 自检全绿）。
>
> **English** · Native Antigravity workflow isolation, **default-agent kernel swap & hot-mount**, **Primary Agent & Context Studio**, real-time borderless topbar status bar with centered floating popover, and Dual-Layer `Injection Radar` (`v1.9.8`, all **43** static-audit findings resolved, **76/76** self-tests green). Features `rp-pure` (~450t), dual-branch swap (single-model + folded Orchestrator), runtime MCP/skills hot-mounting, tri-state session isolation, `Carbon/Neon` dual prose, 4-level CJK spacer, delta `PreInvocation` hook, CDP cleaner v3, and DOM decorator v2.

---

## 核心功能总览

### 1. 纯净扮演主代理 + 主代理与初始上下文工坊（Tab 4 `Agent Studio`）
- **内置纯净主代理**：
  - **`rp-pure`**：零全局 `AGENTS.md`、零 MCP、零工具 Schema、剔除默认编程系统块，首轮仅 **`~450 Tokens`**。
  - **`rp-worldbook`**：隔离全局开发规则与 MCP，仅保留 `read_file` / `write_file` / `edit_file`，适合读写本地世界书与存档。
- **首屏内核换芯与工坊启动入口**：在首屏「内核换芯与热挂载」卡片配置全局默认芯或单对话热换（已下线旧顶栏一键 `🤖 rp-pure` 启动栏）；第 4 标签页「主代理工坊」仍保留无刷新切代理与恢复默认主代理入口（终端备用 `ctl.mjs agent <名称>`）。
- **初始上下文全景与可视化主代理工坊**：
  - 全量脱敏盘点本机影响首轮上下文的 7 大类组件（宿主底座、默认系统块、18 个内置工具、MCP、Rules、Skills、Hooks），附实时 Token 预算条。
  - 可视化新建 / 克隆 / 编辑 / 删除 `~/.gemini/config/agents/<名称>.md`，自由勾选工具、Rules、Skills、Hooks，并支持**跨全局禁用态单挂 MCP**（`env`/`headers` 凭据仅在后端 `0o600` 本地落盘，前端全程脱敏）。
  - **Windows 路径安全与可逆托管装配（`v1.5.2+`）**：frontmatter 路径自动转为 `~/` 规避 Windows 盘符 `NTFS` 解析故障；开启 `excludeDefaultComponents: true` 剥离默认编程块时，自动将勾选的规则全文（24 KB 按行截断 + 一级标题自动降级防切裂 XML）与技能摘要（支持 YAML 多行块标量）装配进可逆托管块，二次编辑与删索引后均可无损往返。

### 2. 三态工作流隔离 + `Carbon/Neon` 自适应双文风 + 代码仓护栏
- **单会话隔离（默认 `scopeMode: "session"`）**：某个剧情窗口开启 RP 或改分隔符仅作用于当前会话；其它写代码窗口与新开对话恒为 `Tech` **0 注入**。
- **代码仓自动护栏（`codeRepoGuard`）**：检测到 `package.json`、`pyproject.toml`、`Cargo.toml` 等软件工程目录时自动保护为 `Tech` 0 注入，放行纯小说 `.md` 目录。
- **三态模式**：
  - `tech`（默认开发态）：0 注入、0 额外 Token；从剧情态切回时自动下发一次恢复客观技术助手指令。
  - `rp_lite`（轻量剧情态）：第三人称外部叙事镜头 + 产物纯净护盾（`artifact shield`）+ 正向虚构声明（约 160–220 Tokens）。
  - `rp_full`（完整模拟态）：按需叠加单节拍防抢戏、反全知与物理边界、30%–50% 对白动作交织与方法派摩擦（`dialogueAgency`）、`Hybrid POV` 纯被动体感边界、中文高频套话正向替换（`cjkAntiCliche`）、时间地点天气状态栏（`headerBar`）、末尾单行潜台词（`innerThought`）与 `<50t` 极简回溯 CoT。
- **`Carbon/Neon` 双文风引擎（`proseVariant`）**：`Auto` 模式下结合雷达探测到的真实底层模型 ID，遇到 `Neon` 自动切宽松小说文风（`mod_prose_novel.txt`），遇到 `Carbon/Argon` 自动走紧凑五感写实（`mod_prose_dedup.txt`），亦支持手动锁定。

### 3. 软过审「文学隐喻 / 成年锚定」与底部正向声明切换
- **文学隐喻开关（`softMetaphor`）**：`rp_lite` / `rp_full` 均可用，将全体角色锚定为 20+ 成年人，高敏场景转向体感温度、呼吸、节奏与文学意象，零插桩损耗降低外审误触发。
- **正向声明位置（`anchorRole`）**：支持 `system`（合并在系统消息末尾并配合 `user_markdown` 显示极简状态条）、`user`（作为独立 `userMessage` 贴底）或 `off`。

### 4. 四档中文防断尾插桩 + 自动撤销（`Spacer 0 / 1 / 2 / 3`）
- 支持 `0`（关闭）、`1`（单字高压兜底）、`2`（双字主力平衡）、`3`（三字轻度打散）及自定义 1–6 位标点分隔符（默认 `@@`，可选 `%%`、`~~` 等），自动避让代码块、URL、HTML 与 Markdown 标记。
- 从 `1/2/3` 切回 `0` 档时自动补发一次撤销插桩 `<print>` 指令，打破上下文模仿惯性。

### 5. 会话差量指纹 `PreInvocation` 钩子与强制重锚
- 严格防抖：仅在每轮用户首条消息（`invocationNum === 0`）触发，工具回调阶段一律秒退 `{}`。
- 以 `conversationId` 记录 16 位 SHA-256 配置 + 词库指纹（LRU 保留 200 会话）：配置不变时 `<5ms` 直接返回 `{}`，杜绝提示词滚雪球并最大化复用 KV 缓存。
- 长对话文风稀释时点击面板**「强制重锚」**，下一轮自动重发完整规则与便签。

### 6. 四档 `@container` 自适应四标签工作台（Sidecar `AUX_PANE`）
- 零第三方 npm 依赖（基于内置 `sidecar_sdk`），原生适配 `plugin://` 协议与 `light-dark()` 明暗主题，随侧边栏宽度自适应 1 / 2 / 3 栏布局。
- **4 大工作台标签**：① 实时组装预览与 Token 估算；② 14 词库在线微调（实时检测 `/`、`+` 粘连、敏感越狱词与 Token 增减差值）；③ 会话 `<lore_state>` 设定/伏笔便签（支持省流“仅重锚时刷入”）、克隆到下一新对话、预设 JSON 导入导出与记忆重置；④ 主代理与初始上下文工坊。

### 7. 免改 `app.asar` 本地 CDP 实时隐身 v3 + 富文本干净复制 + 卡片美化 v1
- **流式零延迟 `@@` 隐身 v3**：适配 Antigravity `Intl.Segmenter` 逐字 `<span>` 分片动画，跨行内文本节点实时剥离分隔符且绝不破坏 React 虚拟 DOM，自动跳过 `PRE`/`CODE`/`TEXTAREA`/`INPUT`/可编辑区。
- **富文本干净复制**：拦截页面 `copy` 事件，在剥离正文中分隔符的同时完整保留 `text/html` 格式与行内 `<code>a@@b</code>`。
- **零冲突纯文本卡片美化 v1**：模型无需输出污染历史轨迹的 HTML/CSS，前端仅通过 `data-rp-card` 属性将 `[日期 | 时间 | 地点 | 天气 °C]` 与 `[💭 角色: 潜台词]` 渲染为胶囊顶栏与斜体潜台词卡片。
- 附 Windows 快捷方式一键开启/撤销 `--remote-debugging-port=0` 脚本与可选离线 `app.asar` 兜底脚本。

### 8. 双层隐式注入与风控雷达（`Injection Radar`）
- **第一层（宿主本地日志捕获）**：`StringDecoder` 多字节安全尾扫 `language_server.log`，按当前步时间窗捕获 `sir_flash_lite`、`severe_internal_risks_agy`（Sonar）与 `agy_tool_safety` 事件，杜绝多窗口串台。
- **第二层（账单步进差分 + 多模态/跨轮工具/切模型豁免 + 自动对冲）**：同源对比相邻轮次真实云端输入账单 $\Delta P$ 与净新增量（精确扣除 `prev.outputTokens` 含思考结转、按会话记忆真实 `systemPromptChars`/`toolsCount` 规避宿主历史裁剪、跨轮覆盖 `prev.stepIndices` 工具步并自动豁免跨模型切换、后台系统通知、`sysChars` 跳变与图片多模态 `media_exempt`；支持可选免费 AI Studio Key `:countTokens` 精确校准，密钥 `0o600` 隔离），展示近 10 轮残差历史条并在非 `Tech` 模式下按单会话单步去重自动对冲。

### 9. 默认核原壳换芯、中途热挂载与顶栏实时悬浮窗（`v1.7`–`v1.9.7`）
- **通用双分支换芯**：面板任选全局默认芯（如 `233`），新官方对话自动注入精简 `customAgent` 底座并保留 `/compact` 与 4 内置子代理；切折叠 `Orchestrator` 时仅补回 `enter_plan_mode`/`exit_plan_mode` 与 `plan_execute_protocol`（12 工具双阶段，零多余 7 工具）。
- **单对话中途热换核与热挂载**：支持为当前会话独立换核并实时挂载/卸载 MCP 与技能（`session_mounts.json` 零凭据），同时提供 `ctl.mjs mount` AI 自挂载与可选自动续跑队列。
- **实时同步顶栏状态条与居中悬浮窗**：28px 无框状态条（`1.9.7-capsule.1`）主动监听路由切换并走受控白名单零凭据 `POST /api/capsule` 快路径（实测 **2.6–4.6 ms**，新对话防串台、防过期推送闪回），点击居中展开 `460px` 悬浮窗（`docs/DESIGN.md`）；雷达同步修复 `ASK_QUESTION`/工具步取消误报断尾。

---

## 目录结构（`98` 仓文件 / 全部 `< 20 KB`）

```text
gemini-rp-studio/
├── plugin.json                              # 插件清单 (v1.9.7)
├── hooks.json                               # 根目录 PreInvocation 钩子配置
├── HANDOFF.md                               # 版本交接、踩坑台账与运维手册
├── docs/
│   ├── ENGINEERING_RULES.md                 # 开发规范与防回归拦截表
│   ├── CROSS_SURFACE_AND_OPS_HANDOFF.md     # 手机端/官方 App 边界、托管代理基线与 AI 接手运维手册
│   ├── AGENT_STUDIO_GUIDE.md                # 主代理与初始上下文工坊架构与宿主实测指南
│   ├── HOST_CONTRACTS_AND_ARCHITECTURE.md   # Antigravity 2.43.1 宿主底层契约参考
│   ├── RADAR_AND_HOOKS_REFERENCE.md         # 6 大钩子全表与双层风控雷达数学模型
│   ├── RESEARCH_GEMINI4_AND_COMMUNITY.md    # Gemini 4 三道防线与社区调研基线
│   └── decisions-injection-radar.md         # /grill 架构决策记录
├── agents/                                  # 内置零全局规则纯净扮演主代理
│   ├── rp-pure.md                           # 0 工具 / 0 全局规则 / 0 MCP 纯净叙事代理
│   └── rp-worldbook.md                      # 仅保留本地文件读写工具的世界书代理
├── assets/logo.svg
├── prompts/                                 # 14 个正向电报流词库（禁 / 与 + 粘连）
├── scripts/
│   ├── state_io.mjs                         # 跨进程路径对齐、防 ABA 排他锁与分级安全 JSON/文本原子写
│   ├── prompt_lint.mjs                      # 14 词库清单、实时语法校验与 Token 估算
│   ├── core_state.mjs                       # 状态归一化、Carbon/Neon 拼装与 SHA-256 指纹
│   ├── session_scope.mjs                    # 单会话隔离、真实模型记忆与空白页单次领用
│   ├── lore_and_presets.mjs                 # <lore_state> 便签、预设克隆/导入导出与重置
│   ├── pre_invoke.mjs                       # PreInvocation 差量状态机与两阶段代码仓防偷领护栏
│   ├── ctl.mjs                              # 终端/脚本统一 CLI 控制器
│   ├── context_catalog.mjs                  # 18 工具/系统块表、YAML 块标量技能解析与 MCP 采集
│   ├── context_inventory.mjs                # 脱敏初始上下文全景盘点与实时 Token 预算计算
│   ├── agent_context_attach.mjs             # Windows ~/ 路径、CommonMark H1 降级、防冲突托管块与安全 yamlScalar
│   ├── agent_markdown.mjs                   # agents/*.md YAML 渲染/去 BOM 解析与 frontmatter 托管标记校验
│   ├── agent_factory.mjs                    # 路径白名单校验、~/.gemini/config/agents/*.md 工厂与 CRUD
│   ├── selftest*.mjs                        # 零依赖 67/67 全量正反向自检套件
│   ├── sync_host.mjs                        # 工作区 -> 宿主目录 97 文件差异原子同步（末写 plugin.json 防重载竞态）
│   ├── enable_cdp_shortcut.ps1              # Windows UTF-8 快捷方式开启/撤销调试端口脚本
│   └── patch_asar_fallback.mjs              # Node 24 兼容锁定版 @electron/asar 可选离线补丁脚本
└── sidecars/panel/                          # 右侧原生 Sidecar 工作台、CDP 守护与双层雷达
    ├── sidecar.json / main.mjs / http_security.mjs / capsule_api.mjs / floating_bridge.mjs
    ├── cdp_cleaner.mjs / dom_cleaner.mjs / dom_decorator.mjs / cdp_agent_launcher.mjs
    ├── cdp_topbar_capsule.mjs / cdp_topbar_capsule_runtime.mjs / cdp_topbar_capsule_assets.mjs
    ├── radar_log_scanner.mjs / radar_secret.mjs / radar_helpers.mjs / radar_classifier.mjs / radar_probe.mjs / radar_engine.mjs
    ├── agent_api.mjs / agent_inventory_ui.js / agent_form_ui.js / agent_studio_ui.js / agent_studio.css
    └── index.html / styles.css / app.js / radar_ui.js / workbench_ui.js
```

---

## 安装与快速上手

### 1. 安装

```powershell
# Windows (PowerShell)
git clone https://github.com/xly2333/gemini-rp-studio.git "$env:USERPROFILE\.gemini\config\plugins\gemini-rp-studio"
```

```bash
# macOS / Linux
git clone https://github.com/xly2333/gemini-rp-studio.git ~/.gemini/config/plugins/gemini-rp-studio
```

如需在 Windows 桌面端启用 `Spacer 1/2/3` 实时隐身、卡片美化与一键无刷新主代理切换，可运行一次快捷方式脚本（或在面板内点击开启）后重启 Antigravity：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\.gemini\config\plugins\gemini-rp-studio\scripts\enable_cdp_shortcut.ps1"
```

### 2. 推荐类酒馆互动叙事工作流
1. **一键开启纯净扮演**：点击右侧 **RP Studio** 面板顶部 **`🤖 rp-pure`**（纯对话 ~450t）或 **`📖 worldbook`**（需读写本地设定集/存档），无刷新跳至新对话并自动预置剧情模式。
2. **按需微调**：文风默认 `Auto 自适应`（`Neon` 走宽松小说、`Carbon` 走紧凑写实），按需开 `文学隐喻`、`Spacer 2 档` 与 `<lore_state>` 设定便签。
3. **OOC 与报错回滚**：发送 `(OOC: ...)` 随时暂停剧情和导演讨论走向；若雷达报警或触发外审断尾，**先删除报错楼层**再调整档位重试。
4. **定制专属开发/研究主代理**：切到面板第 4 标签页 **「主代理工坊」**，按需裁剪默认系统块、工具、MCP、规则与技能，一键生成并顶栏直达。
5. **一键回切开发**：点 **`↩ 默认主代理`** 立即恢复带全局规则与完整工具链的标准开发主智能体（`Tech` 0 注入）。
6. **手机端 Remote Control / 官方 App 跨端续聊**：手机端通过 WebRTC 直连绕过桌面 CDP 且新建对话不走换芯；电脑建好默认换芯对话后，手机端**直接续聊原对话**即可永久保留精简底座（请勿在手机端「复制对话」，`ForkConversation` 不复制换芯配置）。

---

## CLI 与全量自检命令

```bash
# 状态查询与日常单会话控制（支持 --conv <uuid> / --new-chat / --global / --json）
node ./scripts/ctl.mjs status
node ./scripts/ctl.mjs profile <tech|rp_lite|rp_full>
node ./scripts/ctl.mjs spacer <0|1|2|3> [delimiter]
node ./scripts/ctl.mjs scope <session|global>
node ./scripts/ctl.mjs toggle <pacing|omni|dialogue|prose|cliche|soft|header|thought|cot|badge|cdp|decorator|autoMitigate|repoguard> [on|off]
node ./scripts/ctl.mjs prose <auto|realism|novel>
node ./scripts/ctl.mjs pov <hybrid|3rd|2nd|1st>
node ./scripts/ctl.mjs anchor <system|user|off>
node ./scripts/ctl.mjs reanchor
node ./scripts/ctl.mjs lore <show|clear|mode <reanchor|always|off>|设定文本>
node ./scripts/ctl.mjs inventory [--json]
node ./scripts/ctl.mjs agent <rp-pure|rp-worldbook|main|自定义主代理名>
node ./scripts/ctl.mjs mount <status|kernel|add|remove|clear>
node ./scripts/ctl.mjs clone
node ./scripts/ctl.mjs reset [--all]
node ./scripts/ctl.mjs export [preset.json]
node ./scripts/ctl.mjs import <preset.json>

# 零依赖 67/67 全量防回归自检（隔离临时目录，绝不触碰正式数据）
node ./scripts/selftest.mjs

# 工作区同步至本机宿主插件目录并校验 SHA-256 一致性
node ./scripts/sync_host.mjs
node ./scripts/sync_host.mjs --check

# 官方插件严格静态校验
agy plugin validate --strict .
```

---

## AI 零上下文接手文档索引

> 注意：原生插件根目录**严禁**放 `AGENTS.md` / `GEMINI.md` / `rules/`，工程红线统一置于 `docs/ENGINEERING_RULES.md`。

1. [`HANDOFF.md`](HANDOFF.md) — 零上下文接手 5 条铁律、`<20 KB` 文件水位、全模块职责总表与验收闭环命令。
2. [`docs/DEFAULT_AGENT_SWAP_AND_HOST_INTERNALS.md`](docs/DEFAULT_AGENT_SWAP_AND_HOST_INTERNALS.md) — 默认核原壳换芯、热挂载与 `v2.43.1` 底层协议实证。
3. [`docs/ENGINEERING_RULES.md`](docs/ENGINEERING_RULES.md) — 开发红线、三目录隔离拓扑与 `67/67` 防回归门禁清单。
4. [`docs/CROSS_SURFACE_AND_OPS_HANDOFF.md`](docs/CROSS_SURFACE_AND_OPS_HANDOFF.md) — 跨端边界、WebRTC/`ForkConversation` 实证、`233` 基线与派活运维手册。
5. [`docs/DESIGN.md`](docs/DESIGN.md) — 顶栏状态条、悬浮窗与工作台 `/de-slop` 视觉规范。
6. [`docs/AGENT_STUDIO_GUIDE.md`](docs/AGENT_STUDIO_GUIDE.md) — 主代理与初始上下文工坊架构与 Windows `~/` 可逆装配机制。
7. [`docs/HOST_CONTRACTS_AND_ARCHITECTURE.md`](docs/HOST_CONTRACTS_AND_ARCHITECTURE.md) & [`docs/RADAR_AND_HOOKS_REFERENCE.md`](docs/RADAR_AND_HOOKS_REFERENCE.md) — 宿主底层契约、6 大钩子与雷达数学模型。
8. [`docs/RESEARCH_GEMINI4_AND_COMMUNITY.md`](docs/RESEARCH_GEMINI4_AND_COMMUNITY.md) & [`docs/decisions-injection-radar.md`](docs/decisions-injection-radar.md) — Gemini 4 三道防线调研与 `/grill` 决策记录。

---

## License

[MIT](LICENSE) © 2026–2027 xly2333
