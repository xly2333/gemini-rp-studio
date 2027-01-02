/**
 * RP Studio v1.9.0+ 专项回归自检 (selftest_v190.mjs)。
 * 覆盖：floating_bridge 鉴权/401/403/preload/API、cdp_topbar_capsule（由 selftest_v195_ui.mjs 承载）、
 * 以及复检修复项（auto_continue 精确匹配 convId 与业务错不核销、WS 淘汰 33 项清理、missing_port_file 保底）。
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCapsuleController } from '../sidecars/panel/capsule_api.mjs';
import { processAutoContinueQueue } from '../sidecars/panel/cdp_auto_continue.mjs';
import { CdpCleanerDaemon } from '../sidecars/panel/cdp_cleaner.mjs';
import { DEFAULT_SWAP_VERSION, installDefaultSwapInWindow } from '../sidecars/panel/cdp_default_swap.mjs';
import { createFloatingBridge } from '../sidecars/panel/floating_bridge.mjs';
import { buildSwapRuntimeBundle } from '../sidecars/panel/mount_compiler.mjs';
import { analyzeTrajectoryTurn } from '../sidecars/panel/radar_classifier.mjs';
import { isAbortedStep } from '../sidecars/panel/radar_helpers.mjs';
import { saveState } from './core_state.mjs';
import { runCenteringAndDeslopChecks } from './selftest_v195_ui.mjs';
import { enqueueAutoContinue, loadSessionMounts, setMountHostFlags } from './session_mounts.mjs';

let passed = 0;
async function check(title, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${title}`);
}

async function main() {
  console.log('=== RP Studio v1.9.0–v1.9.5 悬浮窗桥接与 UI 回归 ===');

  await check('1. floating_bridge：随机端口启动、401/403 鉴权、preload 注入与 API 透传', async () => {
    const pages = new Map([
      ['/', () => ({ status: 200, contentType: 'text/html; charset=utf-8', body: '<html lang="zh-CN"><body>ok</body></html>' })],
    ]);
    const apis = new Map([
      ['GET:/api/state', (_data, req) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, authed: Boolean(req.__rpFloatingBridgeAuthed) }) })],
      ['POST:/api/capsule', (_data, req) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, capAuthed: Boolean(req.__rpCapsuleAuthed) }) })],
    ]);
    const bridge = createFloatingBridge({ pages, apis });
    const info = await bridge.start();
    assert.ok(info && info.port > 0 && info.token.length === 64);
    try {
      assert.equal((await fetch(`${info.origin}/`)).status, 401);
      assert.equal((await fetch(`${info.origin}/?token=wrong`)).status, 401);
      const okPage = await fetch(`${info.origin}/?token=${info.token}&floating=1`);
      assert.equal(okPage.status, 200);
      assert.ok((await okPage.text()).includes('data-floating="1"'));
      const okPreload = await fetch(`${info.origin}/preload.js?token=${info.token}`);
      assert.equal(okPreload.status, 200);
      assert.ok((await okPreload.text()).includes('__ANTIGRAVITY_SIDECAR_CONFIG__'));
      const okApi = await fetch(`${info.origin}/api/state`, { headers: { 'X-Sidecar-Token': info.token } });
      assert.equal(okApi.status, 200);
      assert.equal((await okApi.json()).authed, true);
      assert.equal((await fetch(`${info.origin}/api/state`, { headers: { 'X-Sidecar-Token': info.token, Origin: 'https://evil.example' } })).status, 403);
      assert.equal((await fetch(`${info.origin}/api/state`, { headers: { 'X-Sidecar-Token': info.token, 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
      assert.equal((await fetch(`${info.origin}/api/state`, { headers: { Referer: `${info.origin}/?token=${info.token}` } })).status, 401);

      const mainOrigin = 'http://127.0.0.1:60103';
      assert.equal((await fetch(`${info.origin}/api/capsule`, { method: 'OPTIONS', headers: { Origin: mainOrigin } })).status, 403);
      assert.equal(bridge.allowCapsuleOrigin(mainOrigin), true);
      assert.equal(bridge.allowCapsuleOrigin('https://evil.example'), false);
      const optOk = await fetch(`${info.origin}/api/capsule`, { method: 'OPTIONS', headers: { Origin: mainOrigin } });
      assert.equal(optOk.status, 204);
      assert.equal(optOk.headers.get('access-control-allow-origin'), mainOrigin);
      assert.ok((optOk.headers.get('access-control-allow-headers') || '').includes('X-Sidecar-Token'));
      assert.equal(optOk.headers.get('access-control-max-age'), '600');
      assert.equal((await fetch(`${info.origin}/api/capsule`, { method: 'POST', headers: { Origin: mainOrigin, 'Sec-Fetch-Site': 'cross-site' } })).status, 401);
      assert.equal((await fetch(`${info.origin}/api/capsule`, { method: 'POST', headers: { Origin: mainOrigin, 'X-Sidecar-Token': 'bad', 'Sec-Fetch-Site': 'cross-site' } })).status, 401);
      const capOk = await fetch(`${info.origin}/api/capsule`, { method: 'POST', headers: { Origin: mainOrigin, 'X-Sidecar-Token': info.token, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(capOk.status, 200);
      assert.equal(capOk.headers.get('access-control-allow-origin'), mainOrigin);
      assert.equal((await capOk.json()).capAuthed, true);
      assert.equal((await fetch(`${info.origin}/api/state`, { headers: { Origin: mainOrigin, 'X-Sidecar-Token': info.token } })).status, 403);
    } finally {
      await bridge.stop();
    }
    assert.equal(bridge.getInfo(), null);
  });

  await check('1b. capsule_api：多会话独立快路径、新对话不串台、零凭据暴露与 radarStale 刷新', async () => {
    const cidA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const cidB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const refreshed = [];
    const routes = new Map();
    const fakeApp = { api: (r, h, m) => routes.set(`${m}:${r}`, h) };
    const snapMap = new Map([
      [cidA, { level: 'warn', signal: 'companion_55', label: 'A告警', updatedAt: Date.now() }],
      [cidB, { level: 'idle', signal: 'ok', label: 'B就绪', updatedAt: 0 }],
    ]);
    const ctl = createCapsuleController({
      floatingBridge: { getInfo: () => ({ origin: 'http://127.0.0.1:54321', token: 'secret-tok' }) },
      loadState: () => ({ defaultAgentSwapTarget: '233' }),
      getDefaultConvId: () => cidA,
      loadEffectiveState: (cid) => (cid === cidA ? { profile: 'rp_full', spacerMode: 2 } : { profile: 'tech', spacerMode: 0 }),
      getEffectiveConvMount: (cid) => (cid === cidB ? { kernel: 'off', mcpIds: ['m1'], skillIds: ['s1'] } : { kernel: '', mcpIds: [], skillIds: [] }),
      getRadarEngine: () => ({
        getSnapshot: (cid) => snapMap.get(cid) || { level: 'idle', signal: 'booting', label: 'idle', updatedAt: 0 },
        refreshLive: async (cid) => {
          refreshed.push(cid);
          snapMap.set(cid, { level: 'danger', signal: 'sonar_triggered', label: 'Sonar命中', updatedAt: Date.now() });
        },
      }),
      getCdpStatus: () => ({ portStatus: 'active' }),
    });
    ctl.registerRoutes(fakeApp, {
      isTrustedSidecarRequest: () => false,
      safeParseBody: (raw) => ({ ok: true, payload: typeof raw === 'string' ? JSON.parse(raw || '{}') : (raw || {}) }),
      jsonResponse: (payload, status = 200) => ({ status, payload }),
    });
    const handler = routes.get('POST:/api/capsule');
    assert.equal((await handler('{}', {})).status, 403);
    const rA = await handler(JSON.stringify({ conversationId: cidA }), { __rpCapsuleAuthed: true });
    assert.equal(rA.payload.capsule.profile, 'rp_full');
    assert.equal(rA.payload.radarStale, false);
    assert.equal('bridgeToken' in rA.payload.capsule, false);
    assert.equal('bridgeOrigin' in rA.payload.capsule, false);
    const rNew = await handler(JSON.stringify({ conversationId: '' }), { __rpCapsuleAuthed: true });
    assert.equal(rNew.payload.capsule.convId, '');
    assert.equal(rNew.payload.capsule.profile, 'tech');
    assert.equal(rNew.payload.capsule.radarLevel, 'idle');
    assert.equal(rNew.payload.radarStale, false);
    const rB1 = await handler(JSON.stringify({ conversationId: cidB }), { __rpCapsuleAuthed: true });
    assert.equal(rB1.payload.capsule.kernel, 'off');
    assert.equal(rB1.payload.capsule.mountCount, 2);
    assert.equal(rB1.payload.radarStale, true);
    const rB2 = await handler(JSON.stringify({ conversationId: cidB, refreshRadar: true }), { __rpCapsuleAuthed: true });
    assert.deepEqual(refreshed, [cidB]);
    assert.equal(rB2.payload.capsule.radarLevel, 'danger');
    assert.equal(rB2.payload.radarStale, false);
    assert.equal(ctl.getActiveConvId(), cidB);
  });

  await runCenteringAndDeslopChecks(check);

  await check('3b. radar_classifier：跳过提问卡/工具步骤 CANCELED/ERROR 不误报断尾，真实中断仍报警', () => {
    assert.equal(isAbortedStep({ type: 'CORTEX_STEP_TYPE_ASK_QUESTION', status: 'CORTEX_STEP_STATUS_CANCELED' }), false);
    assert.equal(isAbortedStep({ type: 'CORTEX_STEP_TYPE_MCP_TOOL', status: 'CORTEX_STEP_STATUS_ERROR' }), false);
    assert.equal(isAbortedStep({ type: 'CORTEX_STEP_TYPE_MCP_TOOL', status: 'CORTEX_STEP_STATUS_CANCELED' }), false);
    assert.equal(isAbortedStep({ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_CANCELED' }), true);
    assert.equal(isAbortedStep({ type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_ERROR' }), true);
    assert.equal(isAbortedStep({ type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', status: 'CORTEX_STEP_STATUS_DONE' }), true);

    const mkCall = (firstStepIdx, lastStepIdx, promptTokens) => ({
      firstStepIdx,
      lastStepIdx,
      stepIndices: Array.from({ length: lastStepIdx - firstStepIdx + 1 }, (_, i) => firstStepIdx + i),
      model: 'MODEL_PLACEHOLDER_M535',
      promptTokens,
      inputTokens: 1000,
      cacheReadTokens: Math.max(0, promptTokens - 1000),
      thinkingOutputTokens: 200,
      responseOutputTokens: 300,
      outputTokens: 500,
      hasSystemPrompt: true,
      hasTools: true,
      systemPromptChars: 8000,
      toolsCount: 12,
    });
    const base = {
      ok: true,
      conversationId: 'conv-ask-cancel',
      totalCalls: 2,
      calls: [mkCall(0, 1, 10000), mkCall(2, 3, 12000)],
      steps: [
        { idx: 0, type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', userText: 'hi' },
        { idx: 1, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
        { idx: 2, type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
        { idx: 3, type: 'CORTEX_STEP_TYPE_ASK_QUESTION', status: 'CORTEX_STEP_STATUS_CANCELED' },
      ],
    };
    const rAsk = analyzeTrajectoryTurn(base);
    assert.equal(rAsk.level, 'ok');
    assert.equal(rAsk.signal, 'tool_or_skill_exempt');
    assert.equal(rAsk.rollbackAdvised, false);

    const mcpErr = structuredClone(base);
    mcpErr.steps[3] = { idx: 3, type: 'CORTEX_STEP_TYPE_MCP_TOOL', status: 'CORTEX_STEP_STATUS_ERROR' };
    const rMcp = analyzeTrajectoryTurn(mcpErr);
    assert.equal(rMcp.level, 'ok');
    assert.equal(rMcp.signal, 'tool_or_skill_exempt');
    assert.equal(rMcp.rollbackAdvised, false);

    const realCancel = structuredClone(base);
    realCancel.steps[2].status = 'CORTEX_STEP_STATUS_CANCELED';
    const rReal = analyzeTrajectoryTurn(realCancel);
    assert.equal(rReal.signal, 'stream_cutoff');
    assert.equal(rReal.rollbackAdvised, true);

    const realErrMsg = structuredClone(base);
    realErrMsg.steps[3] = { idx: 3, type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', status: 'CORTEX_STEP_STATUS_DONE' };
    const rErrMsg = analyzeTrajectoryTurn(realErrMsg);
    assert.equal(rErrMsg.signal, 'stream_cutoff');
    assert.equal(rErrMsg.rollbackAdvised, true);
  });

  await check('3. 复检修复：auto_continue 精确匹配与业务错不核销 + WS 淘汰 33 项清理 + missing_port_file 保底', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'rp-v190-test-'));
    const dataDir = path.join(root, 'data');
    const homeDir = path.join(root, 'home');
    const agentsDir = path.join(homeDir, '.gemini', 'config', 'agents');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(
      path.join(agentsDir, 'alpha-core.md'),
      '---\n# managed-by: rp-studio-agent-factory\nname: "alpha-core"\ndescription: "a"\nmainAgent: true\nsubagent: false\nexcludeDefaultComponents: true\ninheritCustomizations: false\ninheritMcp: false\ntools:\n  - read_file\n---\nALPHA\n',
      'utf8'
    );
    const env = {
      ...process.env,
      RP_STUDIO_DATA_DIR: dataDir,
      RP_STUDIO_HOME_DIR: homeDir,
      RP_STUDIO_GEMINI_DIR: path.join(homeDir, '.gemini'),
      RP_STUDIO_AGENTS_DIR: agentsDir,
    };
    try {
      setMountHostFlags({ aiAutoContinueEnabled: true }, env);
      enqueueAutoContinue('target-cid', { prompt: 'continue', maxChain: 2 }, env);
      const miss = await processAutoContinueQueue({
        candidates: [{ url: 'http://127.0.0.1:60103/c/other-cid', webSocketDebuggerUrl: 'ws://mock' }],
        env,
        evaluateOverCdpWebSocket: async () => { throw new Error('Should not be called'); },
      });
      assert.equal(miss.processed, 0);
      const bizFail = await processAutoContinueQueue({
        candidates: [{ url: 'http://127.0.0.1:60103/c/target-cid', webSocketDebuggerUrl: 'ws://mock' }],
        env,
        evaluateOverCdpWebSocket: async (_u, expr) => (expr.includes('GetCascadeTrajectory') ? { ok: true, idle: true } : { ok: false, status: 200 }),
      });
      assert.equal(bizFail.processed, 0);
      assert.ok(loadSessionMounts(env).autoContinueQueue['target-cid']);

      assert.equal(DEFAULT_SWAP_VERSION, '1.9.2-swap.1');
      saveState({ defaultAgentSwapTarget: 'alpha-core' }, env);
      let removed = 0;
      class FakeWS {
        constructor(url) { this.url = url; this.readyState = 1; this._m = new Map(); }
        addEventListener(t, fn) { this._m.set(t, fn); }
        removeEventListener(t, fn) { if (this._m.get(t) === fn) { this._m.delete(t); removed += 1; } }
        send() {}
      }
      const mockWin = {
        location: { origin: 'http://127.0.0.1:60103', host: '127.0.0.1:60103', href: 'http://127.0.0.1:60103/' },
        document: { title: 'Antigravity', documentElement: { dataset: {} } },
        sessionStorage: { getItem: () => null, setItem: () => {} },
        WebSocket: FakeWS,
        fetch: async () => ({ ok: true, async json() { return {}; }, clone() { return this; } }),
      };
      installDefaultSwapInWindow(mockWin, buildSwapRuntimeBundle('alpha-core', env));
      for (let i = 0; i < 35; i += 1) {
        const ws = new FakeWS('ws://127.0.0.1:60103/connect-websocket');
        ws.send(JSON.stringify({ streamId: `s${i}`, type: 'start', procedure: '/exa.language_server_pb.LanguageServerService/StartCascade', payload: {} }));
      }
      assert.ok(removed >= 3, `Expected >=3 evicted removals, got ${removed}`);

      const oldPortFile = process.env.ANTIGRAVITY_DEVTOOLS_PORT_FILE;
      process.env.ANTIGRAVITY_DEVTOOLS_PORT_FILE = path.join(root, 'missing-port-file');
      try {
        const daemon = new CdpCleanerDaemon({});
        const st = await daemon.syncNow();
        assert.equal(st.portStatus, 'missing_port_file');
        assert.ok(st.agentBridge && st.defaultSwap);
      } finally {
        if (oldPortFile === undefined) delete process.env.ANTIGRAVITY_DEVTOOLS_PORT_FILE;
        else process.env.ANTIGRAVITY_DEVTOOLS_PORT_FILE = oldPortFile;
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  console.log(`\nV1.9.5 SELFTEST PASSED: ${passed}/${passed} suites green.`);
}

await main();
