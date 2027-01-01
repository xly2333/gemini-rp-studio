# 主代理与初始上下文工坊 (`Agent Studio` · `v1.6.0`) 架构与宿主契约指南

本模块为 `gemini-rp-studio` 提供**内置零全局规则纯净扮演主代理**（`rp-pure` / `rp-worldbook`）、**初始上下文全景盘点**与**官方声明式自定义主代理工厂**，完全基于 Antigravity `2.43.1` 原生 `~/.gemini/config/agents/*.md` 发现机制实现，零二进制改动、零反代劫持。

---

## 一、核心能力与安全红线

1. **初始上下文全景盘点 (`scripts/context_catalog.mjs` + `scripts/context_inventory.mjs`)**：
   - 自动扫描本机 `~/.gemini/config/` 与全部已安装插件，分类展示 **7 大初始上下文来源**（宿主不可剥离底座、官方默认系统块、18 个内置工具 Schema、全局/插件 MCP 服务器、常驻 Rules、按需 Skills 摘要、Hooks）的作用与估算 Token。
   - **严格脱敏与路径白名单（`v1.6.0` 加固）**：所有 HTTP API 返回值（`/api/context-inventory`、`/api/agents`）彻底剥离 `mcp_config.json` 中的 `env`、`headers` 及敏感 `url`/`args` 凭据；`normalizeAgentInput` 将 `rules`、`skills`、`hooks` 严格限制在盘点白名单内，且读盘内联前二次做 `lstatSync`/`realpathSync` 防符号链接越界，杜绝任意本地文件读取。
2. **自定义主代理与模式工坊 (`scripts/agent_factory.mjs` + `scripts/agent_markdown.mjs` + `scripts/agent_context_attach.mjs`)**：
   - 支持自由配置 `excludeDefaultComponents`、`inheritCustomizations`、`inheritMcp`、`subagent`、`model`、`linkedProfile`、`tools`、`mcpServers`、`rules`、`skills`、`hooks`、`plugins` 与系统提示词正文。
   - **跨禁用态单挂 MCP**：允许全局禁用重型 MCP（如 `rea`、`gws-drive`），仅在专用自定义主代理中单独勾选启用；后端以 `0o600` 权限本地装配 `env`/`headers` 并展开 `${PLUGIN_ROOT}` / `${PLUGIN_DATA}`，`yamlScalar` 对保留字符/数字/日期统一双引号转义防语法损坏或类型篡改。
   - **Windows 路径安全与可逆托管内联**：frontmatter 路径统一规范为 `~/` 规避 Windows 盘符 `NTFS` 解析故障；开启 `excludeDefaultComponents: true` 剥离默认系统块时，将所选规则（24 KB 截断 + CommonMark 围栏状态机 H1 降级）与技能摘要（支持 YAML 块标量）装配至尾部可逆托管块，并对内联文本中可能冲突的定界符与闭合 XML 标签做安全隔离。
   - **磁盘托管标记权威与防误删**：仅认 frontmatter 内独立整行 `# managed-by: rp-studio-agent-factory`；即使 `custom_agents.json` 索引陈旧，亦绝不覆盖或删除用户手工外部代理；内置模板与 `main` 禁止被外部文件同名碰撞劫持；前端删除固定按 `selectedId` 提交并要求二次确认。
3. **动态顶部一键启动栏 (`sidecars/panel/cdp_agent_launcher.mjs` + `agent_api.mjs`)**：
   - 公开稳定版 Antigravity `2.43.1` 中 `agentScriptsFeature.showSelector` 为 `false`（隐藏了 `+` 菜单的智能体选择项），但新建对话路由 `/` 原生保留 `?customSubagent=<name>`，且 TanStack `BrowserHistory` 包装的 `window.history.pushState` 可无刷新挂载 `selected-agent-chip`（传 `main` 恢复默认主智能体）。
   - `agent_api.mjs` 暴露 `getCachedLaunchableAgents()`（1.5s 短 TTL，保存/删除代理时立即失效）供 `main.mjs` 复用，避免每 4 秒轮询同步扫盘；切 `tech` 或暂存自定义代理时同步清理 `pendingNewConvLore` 并重置 `forceReanchorSeq`/`lastMitigation`。

---

## 二、宿主底层实测边界（Antigravity `2.43.1`）

1. **`rp-pure` 轨迹 `gen_metadata` 实测（首轮 `450 Tokens`）与 3 项宿主强制保留机制**：
   - **100% 剥离（0 字符残留）**：全部默认编程系统提示词、全局 `AGENTS.md`、25+ 个 `<skills>`、全部 `<mcp_servers>` 与 17 个工具；`systemPrompt` 仅剩 `rp-pure.md` 的 `<Narrative Simulation Foundation>`。
   - **宿主底层强制保留的 3 项**：① 保底工具 `manage_task` Schema（约 `180t`，无文件/终端权限）；② 每轮用户消息外层 `<USER_REQUEST>` + `<ADDITIONAL_METADATA>` 本地时间信封（约 `30–80t`）；③ 通道层本地 Sonar / 云端前置与流式安全扫描器。
2. **`GetSlashCommands` 与前端 `/` 下拉补全菜单实测结论**：
   - 宿主 `GetAgentScripts` 将自定义主代理 frontmatter 中的 `skills:` 条目统一编译为 `agentRelative`，但 `2.43.1` 的 `GetSlashCommands` RPC 漏传了 `AgentBasePath`，导致在 `inheritCustomizations: false` 时 `skills:` 全部在 `discovery.go:1159` 报 `AgentBasePath is not set` 而无法注册进前端 `/` 下拉菜单（仅影响前端补全展示，模型侧仍可通过托管内联块正常识别）。
   - **推荐配置**：若希望自定义主代理在输入框打 `/` 时弹出用户自定义技能，请开启 **`inheritCustomizations: true`** 并保持 **`excludeDefaultComponents: true`** + **`inheritMcp: false`**——实测 `/` 菜单立即恢复全部用户自定义技能，同时仍 100% 剔除官方 14 个内置长技能、默认 ~6,200t 系统块与全部 MCP；且 `excludeDefaultComponents: true` 下工坊会将 `skills` 存为 `# rp-studio-skills:` 注释以消除宿主 `AgentBasePath` 报错噪音。
3. **无全局默认主代理与手机端（Remote Control 网页 / 官方原生 App）边界**：
   - Antigravity 的 `config.json` **不支持**将自定义主代理设为全局默认；所有空白新对话默认均走官方主代理。
   - **手机浏览器 Remote Control** 与 **官方原生 Antigravity Mobile App（Android 14+ / iOS 26+）** 均无新建对话切换自定义主代理入口，且均不支持渲染桌面 Sidecar 面板；但因主代理在会话发首条消息时永久绑定，在电脑端用 `RP Studio` 点选自定义主代理（如 `233`）发一句开场后，手机浏览器或官方 App 连 Remote Control 即可无缝续聊并全程保持该主代理配置（详见 [`CROSS_SURFACE_AND_OPS_HANDOFF.md`](CROSS_SURFACE_AND_OPS_HANDOFF.md)）。

---

## 三、模块清单与隔离测试变量

| 文件 | 职责 |
| :--- | :--- |
| `agents/{rp-pure,rp-worldbook}.md` | 内置零全局规则纯净叙事主代理（`rp-pure` 零工具，`rp-worldbook` 仅文件读写） |
| `scripts/context_catalog.mjs` | 18 工具目录、默认系统块、YAML 块标量技能解析与后端原始 MCP 采集 |
| `scripts/context_inventory.mjs` | 脱敏全景盘点 `collectContextInventory()` 与实时预算计算器 |
| `scripts/agent_context_attach.mjs` | Windows `~/` 路径规范化、CommonMark H1 降级、防冲突可逆内联块与安全 `yamlScalar` |
| `scripts/agent_markdown.mjs` | `renderAgentMarkdown`、`parseAgentMarkdown`（去 BOM / 灵活列表）与 `hasFrontmatterManagedMarker` |
| `scripts/agent_factory.mjs` | 路径白名单校验、磁盘权威防覆盖/误删、`custom_agents.json` 索引 CRUD 与启动映射 |
| `sidecars/panel/agent_api.mjs` | `/api/context-inventory`、`/api/agents`、动态 `/api/launch-agent` 与 `getCachedLaunchableAgents` 缓存 |
| `sidecars/panel/agent_inventory_ui.js` | 经典 IIFE：DOM 辅助、对齐后端的 Token 估算、预算条、顶栏与全景视图 |
| `sidecars/panel/agent_form_ui.js` | 经典 IIFE：主代理表单区块渲染、二次确认防误删与实时计数胶囊 |
| `sidecars/panel/agent_studio_ui.js` | 经典 IIFE：第 4 标签页状态机、`loadSeq` 防乱序、首载失败重试与表单并发锁 |
| `sidecars/panel/agent_studio.css` | 4 列单排（窄栏 2×2 折行）`.tab-bar`、预算分段条与工坊表单样式 |
| `scripts/selftest_agents.mjs` | 主代理工坊正反向隔离自检套件（含 P0 路径白名单、防误删、多模态豁免与 Windows 往返） |

**测试隔离环境变量**（绝不污染正式目录）：`RP_STUDIO_HOME_DIR`、`RP_STUDIO_DATA_DIR`、`RP_STUDIO_GEMINI_DIR`、`RP_STUDIO_AGENTS_DIR`。
