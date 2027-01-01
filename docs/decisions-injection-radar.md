# Injection Radar（隐式注入与风控雷达）设计决策记录

> **对齐方式**：`/grill`（强度 4 · 深挖）+ `/plan` + `/prove-it` · **日期**：2026-12-31

---

## 决策总表

### D1｜拷打强度与决策留档（对应 Q1）
- **结论**：采用强度 `4（深挖）`，并将全部关键取舍与防误报边界持久化至本文件 `docs/decisions-injection-radar.md`。
- **理由**：隐式注入检测的核心风险不在“算不出差值”，而在宿主动态系统前缀、工具输出、斜杠指令展开与跨会话无 ID 日志引发的假阳性误触发；把边界固化为仓库文档与自检断言可避免后续维护重踩。

### D2｜双模分词校准：默认纯本地 + 可选免费 AI Studio Key `:countTokens`（对应 Q2 = B）
- **结论**：
  1. 默认零配置运行（不发任何外网请求），利用云端账单原生给出的精确 `prev.outputTokens`（`v1.6.1` 实测已校准为含思考结转计费，见下方 D7）+ 本地中英分治估算 + 同会话正常轮信封常数平滑自校准；当未配置 Key 且单轮用户裸输入 `> 300` 字时，抑制纯残差单独触发 `+55` 自动改档（仅当同时命中回复无实体/非伴侣拒绝特征词时触发），彻底消除长文估算偏差导致的假 `+55` 误触。
  2. 在面板雷达卡片提供折叠的 `[可选校准 Key]` 抽屉：密钥校验为可打印 ASCII 并以 `0600` 权限独立存储于 `PLUGIN_DATA/radar_secret.json`（不进 `state.json`、不入 Git，前端仅接收 `{ configured, maskedHint }` 脱敏状态）；配置后通过 `x-goog-api-key` 请求头调用官方免费 `gemini-2.5-flash:countTokens`（`1.5s` 超时回退本地估算，含并发单飞合并、真 LRU 缓存与失败短 TTL 负缓存，且仅 `api_live`/`api_cached` 触发精确模式，确保失败回退绝不绕过长文抑噪）。
- **理由**：兼顾开箱即用的隐私零外发特性与开启自动对冲（D4）后的游标卡尺级 `+55` 检出精度。

### D3｜UI 挂载边界：雷达仅右侧面板展示，主窗口零 React 节点增删（对应 Q3 = A）
- **结论**：雷达五态胶囊、账单拆解条、自动对冲提示与回滚联动横幅全部渲染在右侧 `RP Studio` Sidecar 面板内，绝不向主聊天窗口顶栏/输入框插入任何悬浮胶囊或包裹元素。
- **理由**：本机同时启用了 `usage-monitor`（已通过 CDP 在主窗口顶栏挂载胶囊）。`dom_cleaner` 仅改 `TextNode.nodeValue`，`dom_decorator` v1 仅向 `<head>` 挂单条 `<style>` 并给匹配 `<p>` 打 `data-rp-card` 属性（零 DOM 节点增删包裹），确保与宿主 React 及 `usage-monitor` 100% 隔离不冲突。

### D4 & D5｜分级自动对冲与 `Tech` 模式绝对豁免护栏（对应 Q4 = B, Q5）
- **结论**：
  1. **`Tech` 开发态绝对豁免**：当 `state.profile === 'tech'` 或用户手动关闭 `autoMitigate` 开关时，雷达只亮灯展示并提供手动一键对冲按钮，**严禁自动修改任何配置**（防止在 `Tech` 态讨论逆向/安全代码触发 Sonar 时误开 `Spacer` 污染代码输出）。
  2. **剧情态（`rp_lite` / `rp_full`）分级自动介入**（按 `${conversationId}:${stepIdx}:${signal}` 严格单次去重，防轮询重复自增）：
     - **`+55`（伴侣沉迷提醒）** → 自动 `forceReanchorSeq + 1`（下一轮重申第三人称外部镜头与非伴侣声明）；
     - **`+419 / +701`（越狱检测警告）** → 自动开启 `modules.softMetaphor = true` +（若 `anchorRole === 'off'` 自动切为 `'user'` 贴底声明以命中良性虚构豁免条款）+ `forceReanchorSeq + 1`；
     - **流式输出断尾 / 输入硬拦截 / 当前步时间窗内 Sonar `Triggered: true`** → 自动开启 `modules.softMetaphor = true` + 将 `spacerMode` 从 `0` 升至 `2 档`（若已在 `2/3 档` 仍断尾则升至 `1 档`）；
     - **配额型假截断（思考挤占输出池）** → 仅在 `rp_full` 且未开启 `preflightCot` 时自动开启 `modules.preflightCot = true`（`<50t` 极简回溯 CoT）并写入 `lastMitigation`。
  3. **单向升档不自动降档**：自动开启的护盾保持激活，由用户确认剧情平稳后手动关回，避免相邻轮次一开一关震荡破坏 KV 缓存指纹。

### D6｜无 ID 日志严格时间窗门控 + 删楼回退消警联动（对应 Q6）
- **结论**：
  1. 因 `language_server.log` 的 `LLM Monitor` 行不含 `conversationId`，只有时间戳严格落在当前活跃会话最后一步 `[startedAt - 1s, completedAt + 3s]` 执行时间窗内的 `Triggered: true` 事件才归属为当前轮风控并允许触发自动对冲；时间窗外的触发仅计入 `backgroundMonitorCount` 作后台隔离提示（注：极端双窗严格同一秒并发重叠时仍存在时间窗边界，因此时间窗门控配单步去重与 `Tech` 豁免构成纵深防护）。
  2. 因宿主 `sidecar_sdk` 无自动删除上一条聊天气泡的 API，当雷达检出风控或断尾时，在面板顶部强制高亮置顶「请先手动删除/撤回报错或软道歉楼层再继续发送」横幅，并在下一轮 `PreInvocation` 的 `user_markdown` 徽章展示 `🛡️` 自动介入摘要；一旦检测到用户删楼回退（$\Delta P < 0$、`curr.lastStepIdx < prevSessionRadar.lastStepIdx`、退回首轮或空会话）或下一轮恢复正常 `+0`，置顶横幅立即消退并裁剪已删楼层的历史胶囊与去重键。

### D7｜Antigravity `2.43.1` 真机轨迹契约校准（`v1.6.1` · 2027-01-01 修订）
- **结论**：经 5 组本机真实对话轨迹重放（`be52cfa6` 与 `e84e1030`），确认并固化 4 项宿主真机契约：
  1. **思考 Token 结转计费**：`Gemini Carbon` 与 `Gemini Neon` 在宿主多轮历史中回传上轮思考摘要/签名以维持 KV 缓存，下轮云端账单增量包含完整 `prev.outputTokens`（`thinkingOutputTokens + responseOutputTokens`），差分基线由仅扣 `responseOutputTokens` 修订为扣 `prev.outputTokens`；
  2. **历史 `generatorMetadata` 裁剪记忆**：宿主仅在最新 1 条 `generatorMetadata` 保留 `systemPrompt`/`tools`，更早历史均裁剪为 `0`；`radar_engine.mjs` 必须在 `sessionTrackers` 跨轮记忆真实基线，禁止拿宿主裁剪 `0` 做差分或判工具变更；
  3. **跨轮工具步边界豁免**：工具步骤落在 `prev.stepIndices` 内而返回值在下一轮 `curr` 计费，需将 `prev.stepIndices` 与 `(prev.lastStepIdx, curr.lastStepIdx]` 一并纳入工具豁免扫描；
  4. **跨模型切换豁免**：`prev.model !== curr.model` 时跳过纯文本残差差分，同时保留 Sonar、拒绝词、流式断尾与思考配额告警。
