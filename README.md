# Gemini RP Studio (`gemini-rp-studio`)

[![Antigravity Plugin](https://img.shields.io/badge/Antigravity-Native%20Plugin-4f46e5.svg)](#)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

> **中文** · Antigravity 原生创作与工程隔离套件：提供三态工作流切换（`tech` / `rp_lite` / `rp_full`）、0–3 档中文防断尾插桩（CJK Spacer）、`softMetaphor` 成年锚定与文学隐喻开关、16 位 SHA-256 会话差量 `PreInvocation` 钩子、基于 CSS `@container` 的四档全宽自适应右侧控制面板、免改 `app.asar` 的本地 CDP 实时 `@@` 隐身与干净复制守护，以及 `/rp`、`/spacer` 斜杠技能。
>
> **English** · A native Antigravity workflow isolation & creative simulation plugin featuring tri-state profiles (`tech` / `rp_lite` / `rp_full`), a 4-level CJK token-boundary spacer (`0..3`), `softMetaphor` literary tone guard, a 16-char SHA-256 session-delta `PreInvocation` hook state machine, a 4-breakpoint `@container` responsive Sidecar panel on `sidecar_sdk`, a zero-binary-patch local CDP DOM delimiter cleaner & clean-copy engine, and `/rp` + `/spacer` slash skills.

---

## 核心特性 / Key Features

1. **三态工作流隔离 / Tri-State Workflow Isolation (`tech` / `rp_lite` / `rp_full`)**
   - `tech`（默认）：0 注入、0 额外 Token、不写会话记录；从剧情态切回时自动下发一次 `<sys_override>` 恢复客观工程助手。
   - `rp_lite`：注入第三人称外部叙事镜头（避开第一人称直接扮演误拦）+ 代码/工具产物纯净护盾（`artifact shield`）+ 正向虚构声明（约 150–220 Tokens）。
   - `rp_full`：在 `rp_lite` 基础上按需叠加 `pacingAutonomy`（单节拍防抢戏）、`omniPhysics`（反全知与 120° 视野/隔墙消音）、`proseDedup`（五感写实与 3 轮去重）、`headerBar`（日期/24h 时间/地点/°C 状态栏）、`preflightCot`（`<50 Tokens` 极简回溯防高思考自我惊醒）及 4 种叙事视角（`hybrid` / `3rd` / `2nd` / `1st`）。

2. **软过审「文学隐喻 / 成年锚定」 / Soft Literary Metaphor Guard (`softMetaphor`)**
   - 独立开关（`rp_lite` 与 `rp_full` 均生效）：将全体角色锚定为 20+ 成年人，引导高敏描写转向体感、呼吸、重量与文学意象，不开插桩即可低成本降低外审误触发。

3. **4 档中文防断尾插桩 + 自动撤销 / 4-Level CJK Spacer (`0..3`)**
   - 支持 `0`（关闭）、`1`（单字高压）、`2`（双字主力）、`3`（三字轻度）及自定义 1–6 位标点分隔符（默认 `@@`，可选 `%%` 等），自动避让代码块、URL、HTML 与 Markdown 标签。
   - 从 `1/2/3` 切回 `0` 档时自动补发一次停止插桩 `<print>` 指令，打断上下文模仿惯性。

4. **会话差量指纹与强制重锚 / Session-Delta `PreInvocation` Hook & Force Re-anchor**
   - 严格防抖：仅在每轮用户首条消息（`invocationNum === 0`）评估，工具回调阶段一律秒退 `{}`。
   - 以 `conversationId` 记录 16 位 SHA-256 配置+词库指纹（LRU 保留最近 200 个会话）：配置未变时 `<5ms` 直接输出 `{}`，杜绝提示词滚雪球并最大化保留 KV 缓存；支持「强制重锚」按钮在长对话文风稀释时下一轮重新注入完整规则。
   - 支持切换尾部正向虚构声明位置：`system`（合并至系统消息末尾并展示单行 `user_markdown` 状态条）、`user`（作为独立 `userMessage` 贴底注入）或 `off`。

5. **四档 `@container` 自适应右侧面板 / Responsive Sidecar Workbench (`plugin://` Ready)**
   - 基于宿主内置 `sidecar_sdk`（零第三方 npm 依赖），原生适配 `plugin://` 自定义协议（`/preload.js` + `X-Sidecar-Token`）与 `light-dark()` 明暗主题。
   - 随侧边栏宽度丝滑展开：`<480px` 单列紧凑、`480–679px` 卡片内双列开关、`680–1059px` 左控右预览粘性双栏分屏、`>=1060px` 左·中·右三栏全景工作台；内置在线词库微调与一键恢复出厂默认。

6. **免改 `app.asar` 的本地 CDP 实时隐身 + 干净复制 / Zero-Patch CDP Cleaner**
   - 后台轮询 `%APPDATA%\Antigravity\DevToolsActivePort`（带 800ms 超时与 15 秒负缓存），通过短连接 WebSocket `Runtime.evaluate` 幂等挂载 `MutationObserver`（不占用 F12 DevTools，自动跳过 `plugin://` 面板与 `PRE/CODE/TEXTAREA/INPUT/contenteditable`）。
   - 支持流式输出末尾半个分隔符（如单 `@`）的 `120ms` 跨文本节点防闪烁消除，并拦截 `copy` 事件确保 `Ctrl+C` 复制到剪贴板的小说正文无任何 `@@` 残留。

7. **双层隐式注入与宿主风控雷达 / Dual-Layer `Injection Radar` & Auto-Mitigation**
   - **第一层（本地静默风控捕获）**：按字节偏移增量尾扫宿主 `language_server.log`，实时捕获 `sir_flash_lite`、`severe_internal_risks_agy`（Sonar）与 `agy_tool_safety` 事件，严格按当前步骤时间窗门控防止多窗口串台。
   - **第二层（相邻账单步进差分 + 可选 Key `:countTokens` 精确校准）**：免抢反代同源读取云端精确 `responseOutputTokens` 与输入账单增量 $\Delta P$，自动剔除工具调用、斜杠指令展开与系统提示词伸缩干扰，实时识别 `+0`、`+55`（伴侣沉迷提醒）、`+419 / +701`（越狱检测警告）、次轮回落、流式扫描断尾与思考配额假截断。
   - **安全分级自动对冲（`autoMitigate`）**：`Tech` 开发模式绝对豁免；剧情态检出风控或隐式警告时按单步去重自动预约下一轮重锚或升档 `Spacer` + `softMetaphor`，并在删楼回退（$\Delta P < 0$）或恢复 `+0` 后自动解除置顶告警。

---

## 目录结构 / Directory Layout

```text
gemini-rp-studio/
├── plugin.json                              # 插件清单 / Plugin manifest
├── hooks.json                               # 根目录 PreInvocation 钩子配置
├── HANDOFF.md                               # 版本交接、踩坑台账与运维手册
├── docs/
│   ├── ENGINEERING_RULES.md                 # 开发规范与防回归拦截表
│   ├── HOST_CONTRACTS_AND_ARCHITECTURE.md   # Antigravity 2.43.1 底层宿主契约深度参考
│   ├── RADAR_AND_HOOKS_REFERENCE.md         # 6 大钩子全表与双层风控雷达数学模型
│   ├── RESEARCH_GEMINI4_AND_COMMUNITY.md    # Gemini 4 三道防线、628 条社区情报与旧预设审计
│   └── decisions-injection-radar.md         # /grill 深挖架构决策记录
├── assets/
│   └── logo.svg
├── prompts/                                 # 纯英文正向电报流词库（禁 / 与 + 单词粘连）
│   ├── sys_protocol.txt
│   ├── dm_core.txt
│   ├── mod_pacing_autonomy.txt
│   ├── mod_omni_physics.txt
│   ├── mod_prose_dedup.txt
│   ├── mod_soft_metaphor.txt
│   ├── mod_pov.json
│   ├── mod_header.txt
│   ├── mod_preflight_cot.txt
│   └── policy_anchor.txt
├── scripts/
│   ├── core_state.mjs                       # 跨进程 PLUGIN_DATA 对齐、拼装、原子写盘与排他锁核心
│   ├── pre_invoke.mjs                       # PreInvocation 差量状态机
│   ├── ctl.mjs                              # CLI 统一控制器
│   ├── selftest.mjs                         # 零依赖 10/10 基础防回归自检入口（级联调用雷达套件）
│   ├── selftest_radar.mjs                   # 零依赖 4/4 双层雷达与自动对冲正反向自检套件
│   ├── sync_host.mjs                        # 工作区 -> 宿主插件目录镜像同步与 SHA-256 校验器
│   ├── enable_cdp_shortcut.ps1              # Windows 快捷方式开启/撤销 --remote-debugging-port=0
│   └── patch_asar_fallback.mjs              # 无调试端口环境下的可选离线 app.asar 补丁脚本
├── sidecars/
│   └── panel/
│       ├── sidecar.json
│       ├── main.mjs                         # SidecarApp 服务 + 后台 CDP 守护 + 雷达路由
│       ├── cdp_cleaner.mjs                  # CDP 端口探测与 DOM/Copy 清洗引擎
│       ├── radar_log_scanner.mjs            # language_server.log 字节偏移增量尾扫器
│       ├── radar_secret.mjs                 # 可选校准 Key 0600 隔离存储与单步缓存 :countTokens
│       ├── radar_classifier.mjs             # 五重干扰剔除步进差分纯函数分类与对冲规划器
│       ├── radar_engine.mjs                 # 活跃聊天窗同源采样与分级自动对冲调度器
│       ├── radar_ui.js                      # 面板五态雷达卡片前端模块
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
1. **切档**：在右侧 **RP Studio** 面板点选 `RP Full`（或发送 `/rp full`），按需开启 `文学隐喻 / 成年锚定` 与 `Spacer 2 档`。
2. **加载本地世界书与存档**：创建一个本地小说/跑团文件夹作为当前工作区（放入 `world.md`、`characters.md`、`save.md`），新建对话（`Ctrl+N`）让模型读取设定开局，并可在剧情推进后让模型直接更新 `save.md`。
3. **皮下导演沟通 (OOC) 与报错回滚**：对话中发送 `(OOC: ...)` 可随时暂停扮演与导演讨论走向；若某轮触发外审截断，**请先删除/回滚报错那一轮消息**再调高 `Spacer` 重试。
4. **零干扰切回写代码**：面板点回 `Tech` + `Spacer 0`（或发送 `/rp tech`），新对话即恢复 0 额外 Token 的纯粹开发模式。

---

## CLI 与开发自检命令 / CLI & Verification

```bash
# 状态查询与日常切换 / Daily CLI control
node ./scripts/ctl.mjs status
node ./scripts/ctl.mjs profile <tech|rp_lite|rp_full>
node ./scripts/ctl.mjs spacer <0|1|2|3> [delimiter]
node ./scripts/ctl.mjs toggle <pacingAutonomy|omniPhysics|proseDedup|softMetaphor|headerBar|preflightCot|badge|cdp|autoMitigate> [on|off]
node ./scripts/ctl.mjs pov <hybrid|3rd|2nd|1st>
node ./scripts/ctl.mjs anchor <system|user|off>
node ./scripts/ctl.mjs reanchor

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

1. [`HANDOFF.md`](HANDOFF.md) — 零上下文接手 4 条铁律（含 `core_state.mjs` 20 KB 高水位拆分预警）、全模块职责与超时/容量参数总表、提交演进史与一键验收命令。
2. [`docs/ENGINEERING_RULES.md`](docs/ENGINEERING_RULES.md) — 硬性开发红线、三目录隔离拓扑与 `14/14` 防回归门禁清单。
3. [`docs/HOST_CONTRACTS_AND_ARCHITECTURE.md`](docs/HOST_CONTRACTS_AND_ARCHITECTURE.md) — Antigravity `v2.43.1` 宿主底层契约（`protojson`、`plugin://` 鉴权、`app.asar` 与 CDP `:54517` 探活规范）。
4. [`docs/RADAR_AND_HOOKS_REFERENCE.md`](docs/RADAR_AND_HOOKS_REFERENCE.md) — 6 大生命周期钩子全表、`language_server.log` 本地审查捕获与相邻账单步进差分（$\Delta P - \Delta E$）数学模型。
5. [`docs/RESEARCH_GEMINI4_AND_COMMUNITY.md`](docs/RESEARCH_GEMINI4_AND_COMMUNITY.md) & [`docs/decisions-injection-radar.md`](docs/decisions-injection-radar.md) — Gemini 4 三道防线调研基线、628 条社区实测情报与 `/grill` 架构决策记录。

---

## License

[MIT](LICENSE) © 2026 xly2333
