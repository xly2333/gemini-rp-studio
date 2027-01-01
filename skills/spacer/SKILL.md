---
name: spacer
description: 通过 ctl.mjs 切换 RP Studio 中文防断尾插桩档位（0 关闭 / 1 单字 / 2 双字 / 3 三字）及可选 1–6 位标点分隔符（如 @@、%%、~~）。
---

在 `gemini-rp-studio` 插件目录内通过 `node` 调用 `scripts/ctl.mjs`，**务必带上 `<user_information>` 中的 `--conv <Conversation ID>`**，确保仅影响当前会话：
- `/spacer <0|1|2|3> [分隔符]` → `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> spacer <0|1|2|3> [分隔符]`（分隔符仅限 1–6 位非字母数字标点符号，如 `@@`、`%%`、`~~`）
- `/spacer` 或 `/spacer status` → `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> status`

执行完毕后，仅用一句简洁中文汇报生效插桩档位、分隔符与作用域。
