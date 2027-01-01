# 主代理与初始上下文工坊 (`Agent Studio` · `v1.5.2`) 架构与使用指南

本模块为 `gemini-rp-studio` 新增**官方声明式自定义主代理工厂**与**初始上下文全景盘点**，完全基于 Antigravity `2.43.1` 原生 `~/.gemini/config/agents/*.md` 自动发现机制实现，零二进制改动、零反代劫持。

---

## 一、核心能力与安全红线

1. **初始上下文全景盘点 (`scripts/context_catalog.mjs` + `scripts/context_inventory.mjs`)**：
   - 自动扫描本机 `~/.gemini/config/` 与全部已安装插件，分类展示 **7 大初始上下文来源**（宿主不可剥离底座、官方默认系统块、18 个内置工具 Schema、全局/插件 MCP 服务器、常驻 Rules、按需 Skills 摘要、Hooks）的作用与估算 Token。
   - **严格脱敏**：所有 HTTP API 返回值（`/api/context-inventory`、`/api/agents`）与 `markdownPreview` 彻底剥离 `mcp_config.json` 中的 `env` 与 `headers` 明文值，仅展示布尔标记 `hasSecretEnv`。
2. **自定义主代理与模式工坊 (`scripts/agent_factory.mjs`)**：
   - 支持自由配置 `excludeDefaultComponents`、`inheritCustomizations`、`inheritMcp`、`subagent`、`model`（`inherit|flash_lite|flash|pro`）、`linkedProfile`（`tech|keep|rp_lite|rp_full`）、`tools`、`mcpServers`、`rules`、`skills`、`hooks`、`plugins` 与初始系统提示词正文。
   - **跨禁用态单挂 MCP**：允许全局保持禁用某重型 MCP（如 `rea` 288 工具、`gws-drive` 18 工具）以节省日常上下文，同时在专用自定义主代理中单独勾选启用；后端写 `~/.gemini/config/agents/<name>.md` 时直接从本地原始配置读取 `env`/`headers` 并展开 `${PLUGIN_ROOT}` / `${PLUGIN_DATA}` 占位符，以 `0o600` 权限原子落盘。
   - **防误删保护**：所有工坊生成的代理均写入 `# managed-by: rp-studio-agent-factory` 标记并登记至 `PLUGIN_DATA/custom_agents.json`；内置模板（`rp-pure` / `rp-worldbook`）与用户手工外部代理均为只读，拒绝覆盖或删除，仅支持「克隆改版」。
3. **动态顶部一键启动栏 (`sidecars/panel/cdp_agent_launcher.mjs` + `agent_api.mjs`)**：
   - 新建并保存自定义主代理后，面板左上角启动栏自动出现 `⚡ <name> ~<tokens>t` 按钮，点击即通过 CDP 无刷新切至 `/?customSubagent=<name>` 新建对话页，并按绑定的 `linkedProfile` 自动处理 RP 档位联动。
4. **CLI 与多模态雷达联动**：
   - 终端可执行 `node ./scripts/ctl.mjs inventory`（加 `--json` 输出结构化盘点）与 `node ./scripts/ctl.mjs agent <任意自定义主代理名>`；
   - `radar_engine.mjs` + `radar_classifier.mjs` 新增 `hasMedia` 识别，上传图片/多模态附件的轮次自动标记 `media_exempt` 豁免纯文本步进差分，杜绝假阳性 `+701` 警报。

---

## 二、模块清单与隔离测试变量

| 文件 | 职责 |
| :--- | :--- |
| `scripts/context_catalog.mjs` | 18 工具目录、默认系统块、宿主固定底座、路径解析与后端原始 MCP 目录采集 |
| `scripts/context_inventory.mjs` | 脱敏全景盘点 `collectContextInventory()` 与实时预算计算器 `estimateAgentContextBudget()` |
| `scripts/agent_context_attach.mjs` | Windows `~/` 路径序列化/展开、`excludeDefaultComponents` 可逆托管 `<user_rules>`/`<skills>` 内联块与原子写盘 |
| `scripts/agent_factory.mjs` | YAML 序列化/解析、`~/.gemini/config/agents/*.md` 原子写盘、托管索引 CRUD 与启动列表 |
| `sidecars/panel/agent_api.mjs` | `/api/context-inventory`、`/api/agents`、动态 `/api/launch-agent` 与 1.5s 短 TTL 缓存 |
| `sidecars/panel/agent_inventory_ui.js` | 经典 IIFE：DOM 辅助、预算条、动态顶栏渲染、「初始上下文全景」与表单控件工厂 |
| `sidecars/panel/agent_studio_ui.js` | 经典 IIFE：第 4 标签页「自定义主代理工坊」状态机、`loadSeq` 防乱序与 `aria-busy` 防连点 |
| `sidecars/panel/agent_studio.css` | 4 列单排 `.tab-bar`、预算分段条、勾选芯片网格与顶栏自定义胶囊样式 |
| `scripts/selftest_agents.mjs` | 5 组正反向隔离自检（脱敏防泄密、官方 `agy plugin validate --strict`、防误删、多模态雷达豁免、Windows `~/` 路径与可逆内联往返） |

**测试隔离环境变量**（自检自动配置，绝不污染正式目录）：`RP_STUDIO_DATA_DIR`、`RP_STUDIO_GEMINI_DIR`、`RP_STUDIO_AGENTS_DIR`。
