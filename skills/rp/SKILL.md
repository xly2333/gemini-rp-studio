---
name: rp
description: Switch RP Studio workflow profile (tech, lite, full), toggle submodules, check status, or force re-anchor via ctl.mjs.
---

Run `scripts/ctl.mjs` inside the `gemini-rp-studio` plugin folder with `node`:
- `/rp tech` | `/rp lite` | `/rp full` -> `node "<plugin_dir>/scripts/ctl.mjs" profile <tech|rp_lite|rp_full>`
- `/rp reanchor` -> `node "<plugin_dir>/scripts/ctl.mjs" reanchor`
- `/rp toggle <module> <on|off>` -> `node "<plugin_dir>/scripts/ctl.mjs" toggle <module> <on|off>`
- `/rp` or `/rp status` -> `node "<plugin_dir>/scripts/ctl.mjs" status`
Report the updated profile and estimated token count in one concise sentence.
