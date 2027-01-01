---
name: rp
description: 通过 ctl.mjs 切换 RP Studio 工作流模式（tech/lite/full）、单会话或全局作用域、纯净或自定义主代理、文风、子模块开关、剧情便签、强制重锚与初始上下文盘点。
---

在 `gemini-rp-studio` 插件目录内通过 `node` 调用 `scripts/ctl.mjs`，**务必带上 `<user_information>` 中的 `--conv <Conversation ID>`**，确保变更默认仅作用于当前会话：
- `/rp tech` | `/rp lite` | `/rp full` → `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> profile <tech|rp_lite|rp_full>`
- `/rp agent <rp-pure|rp-worldbook|main|自定义主代理名>` → `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> agent <名称>`
- `/rp scope <session|global>` → `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> scope <session|global>`
- `/rp prose <auto|realism|novel>` | `/rp pov <hybrid|3rd|2nd|1st>` | `/rp anchor <system|user|off>` → 对应调用 `prose` / `pov` / `anchor` 子命令
- `/rp toggle <模块名> <on|off>` → 开关 `pacing`、`omni`、`dialogue`、`prose`、`cliche`、`soft`、`header`、`thought`、`cot`、`badge`、`cdp`、`decorator`、`autoMitigate`、`repoguard`
- `/rp lore <show|clear|mode <reanchor|always|off>|设定文本>` → 查看或更新本会话 `<lore_state>` 剧情设定便签
- `/rp reanchor` | `/rp clone` | `/rp reset [--all]` | `/rp inventory` → 预约下轮重锚 / 克隆到下一新对话 / 重置会话指纹 / 盘点初始上下文
- `/rp` 或 `/rp status` → `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> status`

执行完毕后，仅用一句简洁中文汇报生效模式、作用域与估算 Token 数。
