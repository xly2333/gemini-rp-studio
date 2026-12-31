# Gemini RP Studio (`gemini-rp-studio`)

[![Antigravity Plugin](https://img.shields.io/badge/Antigravity-Native%20Plugin-4f46e5.svg)](#)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

> **中文** · Antigravity 原生创作、工程隔离与**主代理上下文工坊**套件（`v1.5.0`）：提供**零全局规则纯净扮演主代理**（`rp-pure` / `rp-worldbook`，首轮降至 **`450 Tokens`**）与第 4 标签页**「主代理与初始上下文工坊」**（全量脱敏盘点本机 MCP/工具/Rules/Skills/默认系统块，自由勾选生成 `~/.gemini/config/agents/*.md`、支持跨禁用态单挂 MCP、实时 Token 预算条与顶栏动态一键无刷新启动）、三态工作流切换（`tech` / `rp_lite` / `rp_full`）、`Carbon/Neon` 双文风、0–3 档中文防断尾插桩、16 位 SHA-256 差量 `PreInvocation` 钩子、免改 `app.asar` 的本地 CDP 实时 `@@` 隐身 v3 + 卡片美化 v1，以及双层 `Injection Radar` 风控雷达（含多模态发图豁免）。
>
> **English** · A native Antigravity workflow isolation, creative simulation & **Primary Agent Context Studio** suite (`v1.5.0`) featuring **zero-global-rule custom primary agents** (`rp-pure` & `rp-worldbook`, cutting first-turn input from ~15k+ to **450 tokens**), an interactive **Agent Studio** tab (redacted context inventory, visual `~/.gemini/config/agents/*.md` builder with per-agent MCP/tools/rules/skills/hooks toggles, live token budget meter & dynamic CDP launcher), tri-state profiles, `Carbon/Neon` dual prose, 4-level CJK spacer, delta `PreInvocation` hook, CDP cleaner v3 + card decorator v1, and Dual-Layer `Injection Radar` (with multimodal media exemption).

---

## 核心特性 / Key Features

0. **零全局规则纯净扮演主代理 + 主代理与初始上下文工坊 (`agents/*.md` & Tab 4 `Agent Studio`)**
   - 直接点击右侧面板顶部的 **`🤖 rp-pure`**、**`📖 worldbook`** 或任意新建的 **`⚡ <自定义主代理>`** 按钮（或运行 `ctl.mjs agent <名称>` / `agy --agent <名称>`），零白屏切至新建对话页并挂上 `🤖 <名称>` 标签（点 **`↩ 默认主代理`** 恢复标准编码主智能体）。
   - **主代理工坊 & 初始上下文全景（Tab 4）**：全量脱敏盘点本机影响首轮上下文的 7 大类组件（宿主底座、默认系统块、18 工具、MCP、Rules、Skills、Hooks），可视化新建/克隆/编辑 `~/.gemini/config/agents/<名称>.md`，自由组合工具/Rules/Skills/Hooks 与跨禁用态单挂 MCP（`env`/`headers` 仅后端 `0o600` 本地装配、绝不传给前端），实时预算条呈现首轮 Token 构成。
   - **`rp-pure`**：零工具、零全局 `AGENTS.md`、零 MCP、剔除默认编程提示词，首轮实测仅 **`450 Tokens`**；**`rp-worldbook`**：隔离全局规则与 MCP，仅保留文件读写与 `/rp` `/spacer`。

1. **三态工作流隔离 + `Carbon/Neon` 模型自适应双文风 + 代码仓护栏 (`tech` / `rp_lite` / `rp_full`)**
   - 默认开启 **`仅本对话`（`scopeMode: "session"`）**：在某个跑团/小说窗口开启 RP 或自定义分隔符仅对该会话生效，其它写代码窗口与新开对话恒为 `Tech` **0 注入**；内置 **`codeRepoGuard`** 在检测到 `package.json`、`pyproject.toml` 等软件工程目录时自动保护为 `Tech` 0 注入（放行纯小说 `.md` 目录）。
   - `rp_lite`：注入第三人称外部叙事镜头 + 代码/工具产物纯净护盾（`artifact shield`）+ 正向虚构声明（约 160–220 Tokens）。
   - `rp_full`：支持 **`proseVariant`（`Auto` / `Realism` / `Novel`）**——`Auto` 模式下结合 `RadarEngine` 捕获的真实底层模型 ID，遇到 `Neon` 自动挂载宽松大气的 `mod_prose_novel.txt`，遇到 `Carbon/Argon` 自动挂载冷峻紧凑的 `mod_prose_dedup.txt`；内置 `dialogueAgency`（30%–50% 对白交织动作节拍与方法派性格摩擦）、`Hybrid POV` 纯被动体感边界、可选 `cjkAntiCliche`（中文高频网文套话正向替换）与 `innerThought`（末尾单行 `[💭 角色: 潜台词]`）。

2. **软过审「文学隐喻 / 成年锚定」 / Soft Literary Metaphor Guard (`softMetaphor`)**
   - 独立开关（`rp_lite` 与 `rp_full` 均生效）：将全体角色锚定为 20+ 成年人，引导高敏描写转向体感、呼吸、重量与文学意象，不开插桩即可低成本降低外审误触发。

3. **4 档中文防断尾插桩 + 自动撤销 / 4-Level CJK Spacer (`0..3`)**
   - 支持 `0`（关闭）、`1`（单字高压）、`2`（双字主力）、`3`（三字轻度）及自定义 1–6 位标点分隔符（默认 `@@`，可选 `%%` 等），自动避让代码块、URL、HTML 与 Markdown 标签。
   - 从 `1/2/3` 切回 `0` 档时自动补发一次停止插桩 `<print>` 指令，打断上下文模仿惯性。

4. **会话差量指纹与强制重锚 / Session-Delta `PreInvocation` Hook & Force Re-anchor**
   - 严格防抖：仅在每轮用户首条消息（`invocationNum === 0`）评估，工具回调阶段一律秒退 `{}`。
   - 以 `conversationId` 记录 16 位 SHA-256 配置+词库指纹（LRU 保留最近 200 个会话）：配置未变时 `<5ms` 直接输出 `{}`，杜绝提示词滚雪球并最大化保留 KV 缓存；支持「强制重锚」按钮在长对话文风稀释时下一轮重新注入完整规则。
   - 支持切换尾部正向虚构声明位置：`system`（合并至系统消息末尾并展示单行 `user_markdown` 状态条）、`user`（作为独立 `userMessage` 贴底注入）或 `off`。

5. **四档 `@container` 自适应三标签工作台（含实时词库防踩坑校验、`<lore_state>` 剧情便签与预设克隆）**
   - 基于宿主内置 `sidecar_sdk`（零第三方 npm 依赖），原生适配 `plugin://` 自定义协议与 `light-dark()` 明暗主题，随侧边栏宽度展开为 1 / 2 / 3 栏全景工作台。
   - **三标签工作台**：① 实时组装预览；② 在线词库微调（实时检测 `/`、`+` 粘连符、越狱敏感词与 Token 增减差值）；③ 会话 `<lore_state>` 设定/伏笔便签（支持省流“仅重锚时刷入”）及一键「克隆到下一条新对话」、预设 JSON 导入导出与会话记忆重置。

6. **免改 `app.asar` 的本地 CDP 流式跨 `SPAN` 实时隐身 v3 + 混排富文本干净复制 + 零冲突纯文本卡片美化 v1**
   - 适配 Antigravity `Intl.Segmenter` 流式逐字 `<span>` 分片动画，跨行内节点流零延迟剥离 `@@` 且不破坏 React 虚拟 DOM 卸载；拦截 `copy` 事件同步保留 `text/html` 富文本样式与行内 `<code>a@@b</code>`。
   - `dom_decorator.mjs` v1 无需模型输出任何污染历史轨迹的 HTML/CSS，直接在前端将 `[日期 | 时间 | 地点 | 天气 °C]` 状态栏与 `[💭 角色: 潜台词]` 渲染为胶囊顶栏与斜体潜台词卡片（仅设置 `data-rp-card` 属性，零节点增删）。

7. **双层隐式注入与宿主风控雷达（含近 10 轮残差历史条） / Dual-Layer `Injection Radar`**
   - **第一层（本地静默风控捕获）**：`StringDecoder` 多字节安全尾扫宿主 `language_server.log`，实时捕获 `sir_flash_lite`、`severe_internal_risks_agy`（Sonar）与 `agy_tool_safety` 事件，严格按当前步骤时间窗门控防止多窗口串台。
   - **第二层（相邻账单步进差分 + 可选 Key `:countTokens` 校准 + 近 10 轮历史条）**：同源读取云端精确 `responseOutputTokens` 与输入账单增量 $\Delta P$，展示单会话近 10 轮残差迷你历史条，实时识别 `+0`、`+55`、`+419 / +701`、流式断尾与思考配额假截断，并在非 `Tech` 模式下按单会话单步去重自动对冲。

---

## 目录结构 / Directory Layout

```text
gemini-rp-studio/
├── plugin.json                              # 插件清单 / Plugin manifest
├── hooks.json                               # 根目录 PreInvocation 钩子配置
├── HANDOFF.md                               # 版本交接、踩坑台账与运维手册
├── docs/
│   ├── ENGINEERING_RULES.md                 # 开发规范与防回归拦截表
│   ├── AGENT_STUDIO_GUIDE.md                # v1.5.0 主代理与初始上下文工坊架构指南
│   ├── HOST_CONTRACTS_AND_ARCHITECTURE.md   # Antigravity 2.43.1 底层宿主契约深度参考
│   ├── RADAR_AND_HOOKS_REFERENCE.md         # 6 大钩子全表与双层风控雷达数学模型
│   ├── RESEARCH_GEMINI4_AND_COMMUNITY.md    # Gemini 4 三道防线、628 条社区情报与旧预设审计
│   └── decisions-injection-radar.md         # /grill 深挖架构决策记录
├── agents/                                  # 零全局规则纯净扮演主代理 (excludeDefaultComponents + inheritCustomizations:false)
│   ├── rp-pure.md                           # 0 工具 / 0 全局规则 / 0 MCP 纯净叙事代理
│   └── rp-worldbook.md                      # 仅带本地文件读写与 /rp /spacer 技能的世界书扮演代理
├── assets/
│   └── logo.svg
├── prompts/                                 # 14 个纯英文正向电报流词库（禁 / 与 + 单词粘连）
│   ├── sys_protocol.txt
│   ├── dm_core.txt
│   ├── mod_pacing_autonomy.txt
│   ├── mod_omni_physics.txt
│   ├── mod_dialogue_agency.txt
│   ├── mod_prose_dedup.txt
│   ├── mod_prose_novel.txt
│   ├── mod_cjk_anti_cliche.txt
│   ├── mod_soft_metaphor.txt
│   ├── mod_pov.json
│   ├── mod_header.txt
│   ├── mod_inner_thought.txt
│   ├── mod_preflight_cot.txt
│   └── policy_anchor.txt
├── scripts/
│   ├── state_io.mjs                         # 持久化路径对齐、带 PID 检测的排他锁与原子 JSON 读写
│   ├── prompt_lint.mjs                      # 14 词库清单、实时电报流语法校验与 Token 估算
│   ├── core_state.mjs                       # 状态归一化、Carbon/Neon 模型感知拼装与指纹核心
│   ├── session_scope.mjs                    # 单会话独立隔离（默认 session）与空白页单次领用引擎
│   ├── lore_and_presets.mjs                 # 会话 <lore_state> 设定便签、预设克隆/导入导出与记忆重置
│   ├── pre_invoke.mjs                       # PreInvocation 差量状态机与代码仓自动护栏
│   ├── ctl.mjs                              # CLI 统一控制器（支持 --conv / --new-chat / --global）
│   ├── context_catalog.mjs                  # 本机 18 工具/系统块常量表与后端原始 MCP 采集器
│   ├── context_inventory.mjs                # 脱敏初始上下文全景盘点与实时 Token 预算计算器
│   ├── agent_factory.mjs                    # ~/.gemini/config/agents/*.md 安全编译与托管 CRUD 工厂
│   ├── selftest.mjs                         # 零依赖 12/12 核心状态机、纯净主代理与双文风自检入口
│   ├── selftest_dom_and_http.mjs            # 零依赖 7/7 DOM v3、卡片装饰器 v1、CDP 启动器与 HTTP 门禁自检
│   ├── selftest_radar.mjs                   # 零依赖 4/4 双层雷达、多字节日志与自动对冲自检套件
│   ├── selftest_agents.mjs                  # 零依赖 4/4 主代理工坊、防泄密与多模态雷达豁免自检（合计 27/27）
│   ├── sync_host.mjs                        # 工作区 -> 宿主插件目录原子镜像同步与 SHA-256 校验器
│   ├── enable_cdp_shortcut.ps1              # Windows 快捷方式开启/撤销 --remote-debugging-port=0
│   └── patch_asar_fallback.mjs              # 无调试端口环境下的可选离线原子 app.asar 补丁脚本
├── sidecars/
│   └── panel/
│       ├── sidecar.json
│       ├── cdp_agent_launcher.mjs           # 桌面主窗口 CDP pushState 无刷新主代理新对话导航器
│       ├── http_security.mjs                # 跨站 403 防护、载荷容错解析与会话 ID 提取纯函数
│       ├── main.mjs                         # SidecarApp 服务 + 后台 CDP 守护 + launch-agent/雷达/便签/预设路由
│       ├── dom_cleaner.mjs                  # 浏览器端跨 SPAN 流式实时隐身 v3 (CLEANER_VERSION=3) 与富文本干净复制引擎
│       ├── dom_decorator.mjs                # 浏览器端零节点冲突纯文本状态栏/潜台词卡片装饰器 v1
│       ├── cdp_cleaner.mjs                  # CDP 端口探测与多分隔符/装饰器单趟同步守护进程
│       ├── radar_log_scanner.mjs            # language_server.log StringDecoder 流式增量尾扫器
│       ├── radar_secret.mjs                 # 可选校准 Key 0600 原子隔离存储与单步缓存 :countTokens
│       ├── radar_classifier.mjs             # 五重干扰剔除步进差分纯函数分类与对冲规划器
│       ├── radar_engine.mjs                 # 分会话单飞采样、近 10 轮残差历史与自动对冲调度器
│       ├── radar_ui.js                      # 面板五态雷达卡片与近 10 轮残差历史条前端模块
│       ├── workbench_ui.js                  # 词库实时语法校验、设定便签与预设克隆/导入导出模块
│       ├── agent_api.mjs                    # /api/context-inventory、/api/agents 与动态 /api/launch-agent 路由
│       ├── agent_inventory_ui.js            # 初始上下文全景视图、预算条与动态顶栏经典 IIFE 模块
│       ├── agent_studio_ui.js               # 第 4 标签页自定义主代理工坊经典 IIFE 模块
│       ├── agent_studio.css                 # 4 列 Tab、预算条与主代理工坊独立样式表
│       ├── index.html
│       ├── styles.css
│       └── app.js
└── skills/
    ├── rp/SKILL.md                          # /rp 斜杠技能
    └── spacer/SKILL.md                      # /spacer 斜杠技能
```

---

## 安装与快速上手 / Installation & Quick Start

### 1. 安装 / Install

```powershell
# Windows (PowerShell)
git clone https://github.com/xly2333/gemini-rp-studio.git "$env:USERPROFILE\.gemini\config\plugins\gemini-rp-studio"
```

```bash
# macOS / Linux
git clone https://github.com/xly2333/gemini-rp-studio.git ~/.gemini/config/plugins/gemini-rp-studio
```

若在 Windows 桌面端使用 `Spacer 1/2/3` 实时隐身功能，可运行一次快捷方式配置脚本（或在面板内一键点击开启）后重启客户端以启用本地 CDP 端口：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\.gemini\config\plugins\gemini-rp-studio\scripts\enable_cdp_shortcut.ps1"
```

### 2. 推荐互动叙事 / 类酒馆 (SillyTavern-like) 工作流
1. **一键开启纯净扮演新对话**：在右侧 **RP Studio** 面板点击 **`🤖 rp-pure`**（纯对话叙事，首轮仅 ~450t）或 **`📖 worldbook`**（需要读写本地 `world.md` / `save.md` 时使用）——主窗口会自动无刷新跳至新对话页并在输入框左下角挂上 `🤖 rp-pure` 胶囊，且自动预置好剧情态。
2. **微调档位**：文风保持 `Auto 自适应`（`Neon` 自动走宽松小说文风、`Carbon` 自动走紧凑写实），按需开启 `文学隐喻 / 成年锚定` 与 `Spacer 2 档`。
3. **皮下导演沟通 (OOC) 与报错回滚**：对话中发送 `(OOC: ...)` 可随时暂停扮演与导演讨论走向；若某轮触发外审截断，**请先删除/回滚报错那一轮消息**再调高 `Spacer` 重试。
4. **一键切回日常写代码**：点击面板上的 **`↩ 默认主代理`**，新建对话立即恢复为带全局 `AGENTS.md` 与全部 18 个开发工具的标准主智能体（`Tech` 0 注入）。

---

## CLI 与开发自检命令 / CLI & Verification

```bash
# 状态查询与日常单会话切换（默认自动识别当前会话或传 --conv <uuid>） / Daily CLI control
node ./scripts/ctl.mjs status
node ./scripts/ctl.mjs scope <session|global>
node ./scripts/ctl.mjs profile <tech|rp_lite|rp_full>
node ./scripts/ctl.mjs spacer <0|1|2|3> [delimiter]
node ./scripts/ctl.mjs toggle <pacingAutonomy|omniPhysics|dialogueAgency|proseDedup|cjkAntiCliche|softMetaphor|headerBar|innerThought|preflightCot|badge|cdp|decorator|autoMitigate|repoguard> [on|off]
node ./scripts/ctl.mjs prose <auto|realism|novel>
node ./scripts/ctl.mjs pov <hybrid|3rd|2nd|1st>
node ./scripts/ctl.mjs anchor <system|user|off>
node ./scripts/ctl.mjs reanchor
node ./scripts/ctl.mjs lore <show|clear|mode <reanchor|always|off>|文本内容>
node ./scripts/ctl.mjs inventory [--json]
node ./scripts/ctl.mjs agent <rp-pure|rp-worldbook|main|自定义主代理名>
node ./scripts/ctl.mjs clone
node ./scripts/ctl.mjs reset [--all]
node ./scripts/ctl.mjs export [preset.json]
node ./scripts/ctl.mjs import <preset.json>

# 内置全量防回归自检 / Built-in zero-dependency regression suite
node ./scripts/selftest.mjs

# 开发工作区同步到本机宿主目录并核对一致性 / Sync workspace to host plugin folder
node ./scripts/sync_host.mjs
node ./scripts/sync_host.mjs --check

# 官方插件严格静态校验 / Official strict plugin validation
agy plugin validate --strict .
```

---

## AI 零上下文接手与技术契约索引 / AI Handoff & Deep Docs

其他 AI 代理接手维护或二开本仓库时，请直接按以下顺序阅读（**注意：原生插件根目录禁放 `AGENTS.md`，开发红线位于 `docs/ENGINEERING_RULES.md`**）：

1. [`HANDOFF.md`](HANDOFF.md) — 零上下文接手 4 条铁律（`<20 KB` 模块边界与水位表）、全模块职责与超时/容量参数总表、提交演进史与一键验收命令。
2. [`docs/ENGINEERING_RULES.md`](docs/ENGINEERING_RULES.md) — 硬性开发红线、三目录隔离拓扑与 `27/27` 防回归门禁清单。
3. [`docs/AGENT_STUDIO_GUIDE.md`](docs/AGENT_STUDIO_GUIDE.md) — `v1.5.0` 主代理与初始上下文工坊架构、脱敏边界与隔离环境变量说明。
4. [`docs/HOST_CONTRACTS_AND_ARCHITECTURE.md`](docs/HOST_CONTRACTS_AND_ARCHITECTURE.md) — Antigravity `v2.43.1` 宿主底层契约（`protojson`、`plugin://` 鉴权、`app.asar` 与 CDP 探活规范）。
5. [`docs/RADAR_AND_HOOKS_REFERENCE.md`](docs/RADAR_AND_HOOKS_REFERENCE.md) — 6 大生命周期钩子全表、`language_server.log` 本地审查捕获与相邻账单步进差分（$\Delta P - \Delta E$）数学模型。
6. [`docs/RESEARCH_GEMINI4_AND_COMMUNITY.md`](docs/RESEARCH_GEMINI4_AND_COMMUNITY.md) & [`docs/decisions-injection-radar.md`](docs/decisions-injection-radar.md) — Gemini 4 三道防线调研基线、628 条社区实测情报与 `/grill` 架构决策记录。

---

## License

[MIT](LICENSE) © 2026–2027 xly2333
