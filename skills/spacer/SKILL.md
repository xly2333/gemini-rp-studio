---
name: spacer
description: Switch RP Studio Chinese CJK segmentation spacer level (0, 1, 2, 3) and optional 1-6 symbol delimiter (e.g. @@, %%, ~~) via ctl.mjs.
---

Run `scripts/ctl.mjs` inside the `gemini-rp-studio` plugin folder with `node`, always passing `--conv <Conversation ID>` from `<user_information>` so changes apply only to the current conversation:
- `/spacer <0|1|2|3> [delimiter]` -> `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> spacer <0|1|2|3> [delimiter]`
- `/spacer` or `/spacer status` -> `node "<plugin_dir>/scripts/ctl.mjs" --conv <Conversation ID> status`
Report the updated spacer level, delimiter, and target scope in one concise sentence.
