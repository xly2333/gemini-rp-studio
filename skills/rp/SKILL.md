---
name: rp
description: Switch RP Studio workflow profile (tech, lite, full), scope (session, global), pure roleplay agent, toggle submodules, check status, or force re-anchor via ctl.mjs.
---

Run `scripts/ctl.mjs` inside the `gemini-rp-studio` plugin folder with `node`, always passing `--conv <Conversation ID>` from `<user_information>` so changes apply only to the current conversation:
- `/rp tech` | `/rp lite` | `/rp full` -> `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> profile <tech|rp_lite|rp_full>`
- `/rp agent <rp-pure|rp-worldbook|main>` -> `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> agent <rp-pure|rp-worldbook|main>`
- `/rp reanchor` -> `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> reanchor`
- `/rp toggle <module> <on|off>` -> `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> toggle <module> <on|off>`
- `/rp scope <session|global>` -> `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> scope <session|global>`
- `/rp` or `/rp status` -> `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> status`
Report the updated profile, target scope, and estimated token count in one concise sentence.
