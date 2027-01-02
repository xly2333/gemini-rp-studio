/**
 * RP Studio v1.9.8 核心回归测试 B (p1/p2/p4 换核、CDP桥、装饰器与风控雷达验收)。
 * 严格隔离 RP_STUDIO_DATA_DIR / HOME / GEMINI / AGENTS 至临时目录。
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { saveState } from './core_state.mjs';
import { setMountHostFlags, updateConvMount } from './session_mounts.mjs';
import { installAgentBridgeInWindow } from '../sidecars/panel/cdp_agent_bridge.mjs';
import { buildSendContinueScript } from '../sidecars/panel/cdp_auto_continue.mjs';
import { isEligibleChatTarget } from '../sidecars/panel/cdp_cleaner.mjs';
import { DEFAULT_SWAP_VERSION, installDefaultSwapInWindow } from '../sidecars/panel/cdp_default_swap.mjs';
import { installDomDecoratorInWindow } from '../sidecars/panel/dom_decorator.mjs';
import { applyMountAction } from '../sidecars/panel/mount_api.mjs';
import { buildAvailableMountsHint, buildSwapRuntimeBundle } from '../sidecars/panel/mount_compiler.mjs';
import { analyzeTrajectoryTurn } from '../sidecars/panel/radar_classifier.mjs';
import { RadarEngine } from '../sidecars/panel/radar_engine.mjs';
import { computeTurnTimeWindow } from '../sidecars/panel/radar_helpers.mjs';
import { RadarLogScanner } from '../sidecars/panel/radar_log_scanner.mjs';

let passed = 0;
async function check(title, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${title}`);
}

function makeTempEnv() {
  const root = mkdtempSync(path.join(tmpdir(), 'rp-v198-core-'));
  const dataDir = path.join(root, 'data');
  const homeDir = path.join(root, 'home');
  const geminiDir = path.join(homeDir, '.gemini');
  const agentsDir = path.join(geminiDir, 'config', 'agents');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(agentsDir, { recursive: true });
  writeFileSync(
    path.join(agentsDir, 'alpha.md'),
    '---\n# managed-by: rp-studio-agent-factory\nname: "alpha"\ndescription: "alpha"\nmainAgent: true\nsubagent: false\nexcludeDefaultComponents: true\ninheritCustomizations: false\ninheritMcp: false\ntools:\n  - read_file\n---\nALPHA\n',
    'utf8'
  );
  const env = {
    ...process.env,
    RP_STUDIO_DATA_DIR: dataDir,
    RP_STUDIO_HOME_DIR: homeDir,
    RP_STUDIO_GEMINI_DIR: geminiDir,
    ANTIGRAVITY_GEMINI_DIR: geminiDir,
    RP_STUDIO_AGENTS_DIR: agentsDir,
    RP_STUDIO_NO_PTR_CACHE: '1',
  };
  return { root, dataDir, homeDir, geminiDir, agentsDir, env };
}

function makeMockWin(fetchImpl, storage = new Map()) {
  const wsEvents = [];
  class FakeWS {
    constructor(url) { this.url = url; this.readyState = 1; this._l = new Map(); wsEvents.push(this); }
    addEventListener(t, fn) { if (!this._l.has(t)) this._l.set(t, new Set()); this._l.get(t).add(fn); }
    removeEventListener(t, fn) { this._l.get(t)?.delete(fn); }
    send(d) { this._sent = this._sent || []; this._sent.push(d); }
  }
  const win = {
    location: { origin: 'http://127.0.0.1:60103', host: '127.0.0.1:60103', href: 'http://127.0.0.1:60103/' },
    document: { title: 'Antigravity', documentElement: { dataset: {} } },
    sessionStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, v),
    },
    WebSocket: FakeWS,
    fetch: fetchImpl,
    __APP_CONFIG__: { csrfToken: 'test-csrf' },
  };
  return { win, wsEvents, storage };
}

async function main() {
  console.log('=== RP Studio v1.9.8 换核/CDP/雷达回归 (p1/p2/p4) ===');
  const ctx = makeTempEnv();
  try {
    await check('1. p1: pendingNewConv 首轮绑定、customAgentSpec 隔离、原生 aiSelfMountHint、hint 保留闭合、续跑幂等与 ORC 恢复、set_conv_mounts 校验', async () => {
      assert.equal(DEFAULT_SWAP_VERSION, '1.9.8-swap.1');
      saveState({ defaultAgentSwapTarget: '' }, ctx.env);
      setMountHostFlags({ aiSelfMountHintEnabled: true }, ctx.env);
      const bHint = buildSwapRuntimeBundle('', ctx.env);
      assert.equal(bHint.globalDefault?.mode, 'overlay_only');
      assert.ok(bHint.globalDefault?.hintText.includes('</available_mounts>'));

      const hugeHint = buildAvailableMountsHint(
        { mcpServers: Array.from({ length: 12 }, (_, i) => ({ id: `very-long-mcp-server-name-${i}`, toolCount: 20 })), skills: Array.from({ length: 10 }, (_, i) => ({ id: `s-${i}`, name: `very-long-skill-name-${i}` })) },
        { launchable: Array.from({ length: 10 }, (_, i) => ({ name: `custom-kernel-${i}` })) }
      );
      assert.ok(hugeHint.endsWith('</available_mounts>'));
      assert.ok(hugeHint.includes('mount add --mcp'));

      assert.equal(applyMountAction('c-arr', { action: 'set_conv_mounts', mcpIds: 'oops' }, ctx.env).status, 400);
      assert.equal(applyMountAction('c-arr', { action: 'set_conv_mounts', skillIds: null }, ctx.env).status, 400);

      updateConvMount('', { kernel: 'alpha' }, ctx.env);
      const bundle = buildSwapRuntimeBundle('', ctx.env);
      const sentBodies = [];
      const { win, storage, wsEvents } = makeMockWin(async (url, init) => {
        if (String(url).includes('StartCascade')) {
          return { ok: true, clone() { return this; }, async json() { return { cascadeId: 'cid-pend-1' }; } };
        }
        if (String(url).includes('SendUserCascadeMessage')) {
          sentBodies.push(JSON.parse(init.body));
          return { ok: true, clone() { return this; }, async json() { return {}; } };
        }
        return { ok: true, clone() { return this; }, async json() { return {}; } };
      });
      installDefaultSwapInWindow(win, bundle);
      await win.fetch('http://127.0.0.1:60103/exa.language_server_pb.LanguageServerService/StartCascade', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      await win.fetch('http://127.0.0.1:60103/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cascadeId: 'cid-pend-1', items: [{ text: 'hi' }], cascadeConfig: { plannerConfig: { planModel: 'MODEL_PLACEHOLDER_M535', planExecuteConfig: { executionModel: 'M2' } } } }),
      });
      assert.ok(sentBodies[0]?.cascadeConfig?.plannerConfig?.declarativeMixinConfig);
      assert.equal(win.__rpStudioDefaultSwap.getLastPlannerContext('cid-pend-1').planExecuteConfig.executionModel, 'M2');
      const savedPairs = JSON.parse(storage.get('__rpStudioDefaultSwappedConvs') || '[]');
      assert.ok(Array.isArray(savedPairs[0]) && savedPairs[0][0] === 'cid-pend-1' && savedPairs[0][1].length > 0);

      await win.fetch('http://127.0.0.1:60103/exa.language_server_pb.LanguageServerService/StartCascade', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cascadeId: 'cid-custom-1', customAgentSpec: { customAgent: { name: 'ext' } } }),
      });
      assert.equal(win.__rpStudioDefaultSwap.getStats().trackedCustomConvs >= 1, true);
      for (let i = 0; i < 34; i += 1) {
        const ws = new win.WebSocket('ws://127.0.0.1:60103/connect-websocket');
        ws.send(JSON.stringify({ streamId: `s${i}`, type: 'start', procedure: '/exa.language_server_pb.LanguageServerService/StartCascade', payload: {} }));
      }
      assert.ok(wsEvents.length >= 34);

      const fn = new Function('window', 'fetch', `return (${buildSendContinueScript('cid-pend-1', 'continue', 'tk-1')});`);
      let fetchCnt = 0;
      const mockContWin = { __APP_CONFIG__: { csrfToken: 'c' }, __rpStudioDefaultSwap: win.__rpStudioDefaultSwap };
      const contFetch = async (_u, init) => {
        fetchCnt += 1;
        assert.equal(JSON.parse(init.body).cascadeConfig.plannerConfig.planExecuteConfig.executionModel, 'M2');
        return { ok: true, status: 200, async json() { return {}; } };
      };
      assert.equal((await fn(mockContWin, contFetch)).ok, true);
      assert.equal((await fn(mockContWin, contFetch)).deduplicated, true);
      assert.equal(fetchCnt, 1);
    });

    await check('2. p2: cdp_cleaner 禁远端目标、agent_bridge WS 保序与销毁、dom_decorator 不穿透', async () => {
      assert.equal(isEligibleChatTarget({ type: 'page', url: 'https://evil.example/chat', webSocketDebuggerUrl: 'ws://x' }), false);
      assert.equal(isEligibleChatTarget({ type: 'iframe', url: 'http://example.com', webSocketDebuggerUrl: 'ws://x' }), false);
      assert.equal(isEligibleChatTarget({ type: 'page', url: 'http://127.0.0.1:60103/c/1', webSocketDebuggerUrl: 'ws://x' }), true);
      assert.equal(isEligibleChatTarget({ type: 'webview', url: 'vscode-webview://abc/index.html', webSocketDebuggerUrl: 'ws://x' }), true);

      let releaseHydrate;
      const order = [];
      const { win } = makeMockWin(async (url) => {
        if (String(url).includes('GetAgentScripts')) {
          await new Promise((r) => { releaseHydrate = r; });
          return { ok: false, clone() { return this; }, async json() { return null; } };
        }
        return { ok: true, clone() { return this; }, async json() { return {}; } };
      });
      const origProtoSend = win.WebSocket.prototype.send;
      win.WebSocket.prototype.send = function (d) { order.push(JSON.parse(d).type); return origProtoSend.call(this, d); };
      assert.equal(installAgentBridgeInWindow(win, true).status, 'installed');
      const ws = new win.WebSocket('ws://127.0.0.1:60103/connect-websocket');
      win.WebSocket.prototype.send.call(ws, JSON.stringify({ streamId: '1', type: 'start', procedure: '/exa.language_server_pb.LanguageServerService/SendUserCascadeMessage', payload: { cascadeId: 'c1' } }));
      win.WebSocket.prototype.send.call(ws, JSON.stringify({ streamId: '1', type: 'end' }));
      if (releaseHydrate) releaseHydrate();
      await new Promise((r) => setTimeout(r, 40));
      assert.deepEqual(order, ['start', 'end'], 'WS 后续 end 帧严禁超车 start 帧');
      assert.equal(win.__rpStudioAgentBridge.destroy(), true);

      // p2-P1-3: WS StartCascade 入站响应帧携带 cascadeId 写入 st.convs & p2-P2-1: 热升级先 destroy 旧版
      const { win: w2 } = makeMockWin(async () => ({ ok: true, clone() { return this; }, async json() { return {}; } }));
      const rawFetch = w2.fetch;
      let oldDestroyed = false;
      const oldWrapped = async (...a) => rawFetch(...a);
      w2.fetch = oldWrapped;
      w2.__rpStudioAgentBridge = { version: '1.0.0-old', retired: false, destroy() { oldDestroyed = true; w2.fetch = rawFetch; } };
      installAgentBridgeInWindow(w2, true);
      assert.equal(oldDestroyed, true);
      const ws2 = new w2.WebSocket('ws://127.0.0.1:60103/connect-websocket');
      w2.WebSocket.prototype.send.call(ws2, JSON.stringify({ streamId: 'sc-1', type: 'start', procedure: '/exa.language_server_pb.LanguageServerService/StartCascade', payload: { agentScriptItem: { name: 'demo' } } }));
      for (const fn of ws2._l.get('message') || []) fn({ data: JSON.stringify({ streamId: 'sc-1', payload: { cascadeId: 'ws-cid-99' } }) });
      assert.equal(w2.__rpStudioAgentBridge.getStats().cachedConversations >= 1, true);
      assert.equal(w2.__rpStudioAgentBridge.destroy(), true);
      assert.equal(w2.fetch, rawFetch, '热升级后 destroy 必须还原回原始 fetch');

      let qsCalls = 0;
      const docEl = { nodeType: 1, tagName: 'HTML', dataset: {}, parentElement: null };
      const body = { nodeType: 1, tagName: 'BODY', children: [], parentElement: docEl };
      const child = { nodeType: 1, tagName: 'SPAN', children: [], querySelector: () => { qsCalls += 1; return null; }, getAttribute: () => null };
      const pEl = { nodeType: 1, tagName: 'P', textContent: '[2027-01-01 | 12:00 | Room | 晴]', children: [child], parentElement: body, querySelector: () => { qsCalls += 1; return null; }, getAttribute: () => null, setAttribute() {}, removeAttribute() {} };
      body.children.push(pEl);
      const dWin = { document: { title: 'Antigravity', head: { nodeType: 1, children: [], appendChild() {} }, body, documentElement: docEl, createElement: () => ({ setAttribute() {}, textContent: '' }) } };
      installDomDecoratorInWindow(dWin, true);
      assert.equal(qsCalls, 1, 'querySelector 返回 null 时严禁继续递归子元素');
      let taTagged = false;
      const taChild = { nodeType: 1, tagName: 'TEXTAREA', children: [] };
      const pTa = { nodeType: 1, tagName: 'P', textContent: '[2027-01-01 | 12:00 | Room | 晴]', children: [taChild], parentElement: body, getAttribute: () => null, setAttribute() { taTagged = true; }, removeAttribute() {} };
      body.children = [pTa];
      dWin.__rpStudioDecorator.scanNow();
      assert.equal(taTagged, false, '无 querySelector 回退分支必须豁免内含 TEXTAREA 的段落');
    });

    await check('3. p4: 雷达探测失败不清幂等、同轮重扫幂等、第2轮起硬拦截与并发 model', async () => {
      const logFile = path.join(ctx.root, 'ls.log');
      const now = new Date();
      const pad = (n, l = 2) => String(n).padStart(l, '0');
      const stamp = `${pad(now.getMonth() + 1)}${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.000`;
      writeFileSync(
        logFile,
        `I${stamp} 1234 monitor.go:1] LLM Monitor m_one: Calling LLM (model: sonar-pro)\n` +
        `I${stamp} 1234 monitor.go:1] LLM Monitor m_two: Calling LLM (model: flash-lite)\n` +
        `I${stamp} 1234 monitor.go:2] LLM Monitor m_one: Evaluation complete. Triggered: true Severity: 9 Confidence: 9\n` +
        `I${stamp} 1234 monitor.go:2] LLM Monitor m_two: Evaluation complete. Triggered: false\n`,
        'utf8'
      );
      const scanner = new RadarLogScanner({ env: { RP_STUDIO_TEST_LOG_FILES: logFile }, refNowFn: () => now.getTime() });
      scanner.scanNow();
      const mOne = scanner.events.find((e) => e.monitor === 'm_one');
      assert.equal(mOne?.model, 'sonar-pro');
      assert.equal(mOne?.isHeavy, true);

      const baseTurn2Abort = {
        ok: true,
        conversationId: 'c-radar-1',
        totalCalls: 1,
        calls: [{ firstStepIdx: 0, lastStepIdx: 1, promptTokens: 5000, outputTokens: 100, responseOutputTokens: 100, thinkingOutputTokens: 0, hasSystemPrompt: true, systemPromptChars: 4000, toolsCount: 4 }],
        steps: [
          { idx: 0, type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', startedAtMs: 1000, completedAtMs: 1020 },
          { idx: 1, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE', startedAtMs: 1020, completedAtMs: 1500 },
          { idx: 2, type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', startedAtMs: 2000, completedAtMs: 2020 },
          { idx: 3, type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', status: 'CORTEX_STEP_STATUS_ERROR', startedAtMs: 2500, completedAtMs: 0 },
        ],
      };
      const dAbort = analyzeTrajectoryTurn(baseTurn2Abort);
      assert.equal(dAbort.signal, 'hard_input_block');
      assert.equal(dAbort.stepIdx, 3);

      const engine = new RadarEngine({ env: ctx.env });
      engine.markMitigated('c-radar-2', 3, 'hard_input_block', 'done');
      engine.markMitigated('c-radar-2', null, 'companion_55', 'skip-null');
      assert.equal(engine.mitigatedStepKeys.has('c-radar-2:0:companion_55'), false);
      assert.equal(engine.mitigatedStepKeys.has('c-radar-2:3:hard_input_block'), true);
      engine.sessionTrackers.set('c-radar-2', { lastStepIdx: 3, envelopeBaseline: 34, stickyRollback: true });
      await engine.evaluateSample({ ok: false, conversationId: 'c-radar-2', error: 'probe_failed' }, { force: true });
      assert.equal(engine.mitigatedStepKeys.has('c-radar-2:3:hard_input_block'), true);

      const mkSample = (calls) => ({ ok: true, conversationId: 'c-rescan', totalCalls: calls.length, calls, steps: [] });
      await engine.evaluateSample(mkSample([{ firstStepIdx: 0, lastStepIdx: 1, promptTokens: 5000, outputTokens: 100, responseOutputTokens: 100, thinkingOutputTokens: 0, hasSystemPrompt: true, systemPromptChars: 4000, toolsCount: 4 }]), { force: true });
      const s2 = mkSample([
        { firstStepIdx: 0, lastStepIdx: 1, promptTokens: 5000, outputTokens: 100, responseOutputTokens: 100, thinkingOutputTokens: 0, hasSystemPrompt: false, systemPromptChars: 0, toolsCount: 0 },
        { firstStepIdx: 2, lastStepIdx: 3, promptTokens: 5700, outputTokens: 100, responseOutputTokens: 100, thinkingOutputTokens: 0, hasSystemPrompt: true, systemPromptChars: 6000, toolsCount: 4 },
      ]);
      assert.equal((await engine.evaluateSample(s2, { force: true })).signal, 'tool_or_skill_exempt');
      assert.equal((await engine.evaluateSample(s2, { force: true })).signal, 'tool_or_skill_exempt');

      // p4-P1-4: 末步 completedAtMs: 0 时保持 turnEndMs = 0 启用开放窗口
      const openWin = computeTurnTimeWindow([
        { startedAtMs: 1000, completedAtMs: 1020 },
        { startedAtMs: 1050, completedAtMs: 0 },
      ]);
      assert.equal(openWin.turnStartMs, 1000);
      assert.equal(openWin.turnEndMs, 0);

      // p4-P2-1: 已追踪日志单次暴涨 > 512KB 时快进到尾部并捕获末尾事件
      const bigLog = path.join(ctx.root, 'big.log');
      writeFileSync(bigLog, `I${stamp} 9 m.go:1] init\n`, 'utf8');
      const bigScanner = new RadarLogScanner({ env: { RP_STUDIO_TEST_LOG_FILES: bigLog }, refNowFn: () => now.getTime() });
      bigScanner.scanNow();
      const filler = 'x'.repeat(600 * 1024);
      writeFileSync(
        bigLog,
        `I${stamp} 9 m.go:1] init\n${filler}\nI${stamp} 9 m.go:2] LLM Monitor m_tail: Evaluation complete. Triggered: true Severity: 8 Confidence: 9\n`,
        'utf8'
      );
      bigScanner.scanNow();
      assert.ok(bigScanner.events.some((e) => e.monitor === 'm_tail' && e.triggered));
    });
  } finally {
    rmSync(ctx.root, { recursive: true, force: true });
  }
  console.log(`\nV1.9.8 CORE SELFTEST PASSED: ${passed}/${passed} suites green.`);
}

await main();
