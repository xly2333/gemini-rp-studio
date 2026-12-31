# Gemini RP Studio (`gemini-rp-studio`)

[![Antigravity Plugin](https://img.shields.io/badge/Antigravity-Native%20Plugin-4f46e5.svg)](#)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

> **中文** · Antigravity 原生插件，提供三态工作流隔离（`tech` / `rp_lite` / `rp_full`）、0/1/2/3 档中文防断尾词元分隔（CJK Spacer）、基于 16 位 SHA-256 会话增量指纹的 `PreInvocation` Hook、响应式 `@container` Sidecar 辅助控制面板、无侵入本地 CDP DOM 清洗与纯净复制，以及 `/rp`、`/spacer` 斜杠技能。
>
> **English** · A native Antigravity plugin providing tri-state workflow isolation (`tech` / `rp_lite` / `rp_full`), a 4-level CJK token-boundary spacer (`0..3`), a 16-char SHA-256 session-delta `PreInvocation` hook state machine, a responsive `@container` Sidecar auxiliary control panel built on `sidecar_sdk`, a non-invasive local CDP DOM delimiter cleaner & clean-copy handler, and `/rp` + `/spacer` slash skills.

---

## 核心特性 / Key Features

1. **三态工作流隔离 / Tri-State Workflow Isolation (`tech` / `rp_lite` / `rp_full`)**
   - `tech`：默认纯开发工程态，在 `spacerMode = 0` 时实现零写入、零注入、零上下文打扰；从创作态切回时自动注入 `<sys_override>` 恢复标准工程助手行为。
   - `rp_lite`：轻量剧情模拟态，仅加载基础协议与核心导演模块（支持低成本叠加 `softMetaphor`）。
   - `rp_full`：完整叙事仿真态，支持按需开关 `pacingAutonomy`、`omniPhysics`、`proseDedup`、`softMetaphor`、`headerBar`、`preflightCot`，以及人称视角（`hybrid` / `3rd` / `2nd` / `1st`）与正向虚构定性锚点位置（`system` / `user` / `off`）。

2. **4 档中文防断尾分隔 / 4-Level CJK Token-Boundary Spacer (`0..3`)**
   - 支持关闭（`0`）及每 1 / 2 / 3 个中文字符插入自定义 1–6 位纯标点分隔符（默认 `@@`，自动避让代码块、HTML 标签、URL、Markdown 语法与标点）。
   - 切回 `0` 档时自动注入撤销规则，恢复纯净连续中文输出。

3. **`PreInvocation` 16 位 SHA-256 会话增量状态机 / Session-Delta `PreInvocation` Hook**
   - 仅在每轮用户首条消息（`invocationNum === 0`）触发，工具回调阶段一律直接透传。
   - 对当前有效配置与词库内容计算 16 位 SHA-256 语义指纹（`computeConfigHash`），并按 `conversationId` 持久化至独立插件数据目录；指纹未变时跳过重复注入，最大程度保护 KV / Prompt Cache。
   - 支持 `reanchor` 递增序号强制在下一次发言重新锚定上下文。

4. **响应式 Sidecar 辅助面板 / Responsive `@container` Sidecar Panel**
   - 基于 `sidecar_sdk` 挂载至 `SIDECAR_UI_ENTRYPOINT_AUX_PANE`（`sidecars/panel/`），采用 CSS `@container` 容器查询自适应侧栏宽度。
   - 提供实时 Token 估算、注入载荷预览、内置词库覆写与一键重置，以及本地 CDP 清洗器状态监控。

5. **无侵入本地 CDP DOM 清洗与纯净复制 / Non-Invasive Local CDP DOM Cleaner & Clean-Copy**
   - `sidecars/panel/cdp_cleaner.mjs` 自动连接本地 DevTools 端口，在渲染层实时剔除展示文本中的分隔符并拦截复制事件，确保阅读与剪贴板输出均为无分隔符的纯净中文。
   - 附带 Windows 快捷方式开启/还原脚本（`scripts/enable_cdp_shortcut.ps1`）及备用 ASAR 补丁脚本（`scripts/patch_asar_fallback.mjs`）。

6. **斜杠技能 / Slash Skills (`/rp`, `/spacer`)**
   - 内置 `skills/rp/SKILL.md` 与 `skills/spacer/SKILL.md`，可在对话中直接快速切换模式、子模块、防断尾档位或查看状态。

---

## 目录结构 / Directory Layout

```text
gemini-rp-studio/
├── plugin.json                    # Antigravity 插件清单 / Plugin manifest
├── hooks.json                     # PreInvocation Hook 声明 / Hook definition
├── assets/
│   └── logo.svg                   # 插件图标 / Plugin icon
├── prompts/                       # 内置模块化提示词词库 / Built-in prompt modules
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
│   ├── core_state.mjs             # 状态持久化、词库拼装与 16 位 SHA-256 指纹核心
│   ├── pre_invoke.mjs             # PreInvocation 会话增量状态机入口
│   ├── ctl.mjs                    # 命令行控制工具 / CLI controller
│   ├── enable_cdp_shortcut.ps1    # Windows CDP 启动参数快捷方式助手
│   └── patch_asar_fallback.mjs    # 备用 ASAR 清洗补丁脚本
├── sidecars/
│   └── panel/                     # sidecar_sdk 响应式辅助面板与 CDP 守护进程
│       ├── sidecar.json
│       ├── main.mjs
│       ├── cdp_cleaner.mjs
│       ├── index.html
│       ├── styles.css
│       └── app.js
└── skills/
    ├── rp/SKILL.md                # /rp 斜杠技能
    └── spacer/SKILL.md            # /spacer 斜杠技能
```

---

## 安装方式 / Installation

将本仓库克隆或复制到 Antigravity 原生插件目录 `~/.gemini/config/plugins/gemini-rp-studio`：

Clone or copy this repository into `~/.gemini/config/plugins/gemini-rp-studio`:

```bash
# macOS / Linux
git clone https://github.com/xly2333/gemini-rp-studio.git ~/.gemini/config/plugins/gemini-rp-studio
```

```powershell
# Windows (PowerShell)
git clone https://github.com/xly2333/gemini-rp-studio.git "$env:USERPROFILE\.gemini\config\plugins\gemini-rp-studio"
```

重启或重新加载 Antigravity 插件后，即可在侧边辅助栏打开 **RP Studio** 面板，或在对话中使用 `/rp`、`/spacer` 技能。

> 运行时状态文件（`state.json`、`sessions.json`、自定义覆写词库）默认存储在 Antigravity 插件数据目录（`PLUGIN_DATA` / `~/.gemini/antigravity/plugin_data/gemini-rp-studio`，无宿主环境时回退至 `.data/`），升级或重装插件不会丢失用户配置。

---

## CLI 常用命令 / CLI Reference

在插件根目录下通过 Node.js 运行 `scripts/ctl.mjs`（支持附加 `--json` 输出结构化结果）：

Run `scripts/ctl.mjs` from the plugin root (append `--json` for machine-readable output):

```bash
# 查看当前模式、激活模块与估算 Token / Show current status
node ./scripts/ctl.mjs status
node ./scripts/ctl.mjs status --json

# 切换工作流模式 / Switch workflow profile (tech | rp_lite | rp_full)
node ./scripts/ctl.mjs profile tech
node ./scripts/ctl.mjs profile rp_lite
node ./scripts/ctl.mjs profile rp_full

# 设置 CJK 防断尾档位 (0..3) 与可选标点分隔符 / Configure CJK spacer
node ./scripts/ctl.mjs spacer 0
node ./scripts/ctl.mjs spacer 2 @@
node ./scripts/ctl.mjs spacer 3 %%

# 开关子模块或面板项 / Toggle submodules or root flags
# Modules: pacingAutonomy | omniPhysics | proseDedup | softMetaphor | headerBar | preflightCot
# Root flags: badge (showInlineBadge) | cdp (cdpCleanerEnabled)
node ./scripts/ctl.mjs toggle softMetaphor on
node ./scripts/ctl.mjs toggle headerBar off
node ./scripts/ctl.mjs toggle cdp on

# 设置叙事人称与正向定性锚点位置 / Set POV & policy anchor role
node ./scripts/ctl.mjs pov hybrid        # hybrid | 3rd | 2nd | 1st
node ./scripts/ctl.mjs anchor system     # system | user | off

# 强制递增重锚序号（下轮对话重新注入）/ Force re-anchor on next turn
node ./scripts/ctl.mjs reanchor
```

---

## 严格校验 / Strict Plugin Validation

使用 Antigravity CLI 的严格模式校验插件清单、Hooks、Skills 与 Sidecar 配置：

Validate the plugin manifest, hooks, skills, and sidecar configuration with strict mode:

```bash
agy plugin validate --strict /path/to/gemini-rp-studio
```

Windows 示例 / Windows example:

```powershell
& "$env:LOCALAPPDATA\agy\bin\agy.exe" plugin validate --strict "$env:USERPROFILE\.gemini\config\plugins\gemini-rp-studio"
```

预期输出 `✔ Validation passed` 且退出码为 `0`（0 errors, 0 warnings）。

---

## License

[MIT](LICENSE) © 2026 xly2333
