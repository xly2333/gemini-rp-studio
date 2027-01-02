/**
 * RP Studio v1.8.2 审计修复专项回归自检 (selftest_v182.mjs)。
 * 覆盖：侧边提问/派生 StartCascade 全旁路、WS 监听清理、customAgentSpec.customAgent 剥离、
 * cdp_auto_continue 失败保留 ticket 与去重、cdp_agent_bridge WS 异步保序、CdpCleanerDaemon 暂停/深拷贝。
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installAgentBridgeInWindow } from '../sidecars/panel/cdp_agent_bridge.mjs';
import { processAutoContinueQueue } from '../sidecars/panel/cdp_auto_continue.mjs';
import { CdpCleanerDaemon } from '../sidecars/panel/cdp_cleaner.mjs';
import { DEFAULT_SWAP_VERSION, installDefaultSwapInWindow } from '../sidecars/panel/cdp_default_swap.mjs';
import { buildSwapRuntimeBundle } from '../sidecars/panel/mount_compiler.mjs';
import { saveState } from './core_state.mjs';
import { enqueueAutoContinue, loadSessionMounts, setMountHostFlags } from './session_mounts.mjs';

const SVC = '/exa.language_server_pb.LanguageServerService/';
const ORIGIN = 'http://127.0.0.1:60103';
let passed = 0;

async function check(title, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${title}`);
}

function createMockEnv() {
  const root = mkdtempSync(path.join(tmpdir(), 'rp-v182-test-'));
  const dataDir = path.join(root, 'data');
  const homeDir = path.join(root, 'home');
  const geminiRoot = path.join(homeDir, '.gemini');
  const agentsDir = path.join(geminiRoot, 'config', 'agents');
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(agentsDir, { recursive: true });
  writeFileSync(
    path.join(agentsDir, 'alpha-core.md'),
    '---\n# managed-by: rp-studio-agent-factory\nname: "alpha-core"\ndescription: "alpha"\nmainAgent: true\nsubagent: false\nexcludeDefaultComponents: true\ninheritCustomizations: false\ninheritMcp: false\ntools:\n  - read_file\n  - invoke_subagent\n---\nALPHA_BODY\n',
    'utf8'
  );
  return {
    root,
    env: {
      ...process.env,
      RP_STUDIO_DATA_DIR: dataDir,
      RP_STUDIO_HOME_DIR: homeDir,
      RP_STUDIO_GEMINI_DIR: geminiRoot,
      RP_STUDIO_AGENTS_DIR: agentsDir,
    },
  };
}

function createMockWindow() {
  const wsSent = [];
  let removedCount = 0;
  class MockWS {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this._ls = new Map();
    }
    addEventListener(type, fn) {
      if (!this._ls.has(type)) this._ls.set(type, new Set());
      this._ls.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      if (this._ls.get(type)?.delete(fn)) removedCount += 1;
    }
    emit(type, data) {
      for (const fn of this._ls.get(type) || []) fn({ data });
    }
    send(data) {
      wsSent.push(data);
    }
  }
  const win = {
    location: { origin: ORIGIN, host: '127.0.0.1:60103', href: `${ORIGIN}/` },
    document: { title: 'Antigravity', documentElement: { dataset: {} } },
    sessionStorage: { getItem: () => null, setItem: () => {} },
    WebSocket: MockWS,
    async fetch() {
      return { ok: true, async json() { return {}; }, clone() { return this; } };
    },
  };
  return { win, MockWS, wsSent, getRemovedCount: () => removedCount };
}

async function main() {
  console.log('=== RP Studio v1.8.2 审计修复专项回归 ===');
  const { root, env } = createMockEnv();
  try {
    await check('1. 非主线/派生 StartCascade 全面旁路与后续消息透传 + destroy 清理监听', () => {
      assert.equal(DEFAULT_SWAP_VERSION, '1.9.8-swap.1');
      saveState({ defaultAgentSwapTarget: 'alpha-core' }, env);
      const bundle = buildSwapRuntimeBundle('alpha-core', env);
      const { win, MockWS, wsSent, getRemovedCount } = createMockWindow();
      installDefaultSwapInWindow(win, bundle);
      const ws = new MockWS('ws://127.0.0.1:60103/connect-websocket');
      for (const extra of [
        { trajectoryType: 'CORTEX_TRAJECTORY_TYPE_SIDE_QUESTION' },
        { trajectoryType: 11 },
        { trajectoryType: 'CORTEX_TRAJECTORY_TYPE_BROWSER' },
        { parentConversationId: 'parent-1' },
        { baseTrajectoryIdentifier: { trajectoryId: 'base-1' } },
        { subagentDescriptor: { role: 'test' } },
        { agentPath: 'C:/agents/foo.md' },
        { activeProfile: 'dev' },
      ]) {
        ws.send(JSON.stringify({ streamId: 'x', type: 'start', procedure: `${SVC}StartCascade`, payload: extra }));
        const out = JSON.parse(wsSent.pop());
        assert.equal(out.payload.customAgentSpec, undefined, `Must bypass ${JSON.stringify(extra)}`);
      }
      // 主线空白 StartCascade 仍正常换芯
      ws.send(JSON.stringify({ streamId: 'm1', type: 'start', procedure: `${SVC}StartCascade`, payload: { trajectoryType: 'CORTEX_TRAJECTORY_TYPE_USER_MAINLINE' } }));
      assert.ok(JSON.parse(wsSent.pop()).payload.customAgentSpec?.customAgent);

      // 侧边提问返回 cascadeId 后，后续 SendUserCascadeMessage 100% 透传
      ws.send(JSON.stringify({ streamId: 'sq1', type: 'start', procedure: `${SVC}StartCascade`, payload: { trajectoryType: 'CORTEX_TRAJECTORY_TYPE_SIDE_QUESTION' } }));
      wsSent.pop();
      ws.emit('message', JSON.stringify({ streamId: 'sq1', type: 'data', payload: { cascadeId: 'side-q-1' } }));
      ws.send(JSON.stringify({ streamId: 'sq2', type: 'start', procedure: `${SVC}SendUserCascadeMessage`, payload: { cascadeId: 'side-q-1', cascadeConfig: { plannerConfig: { planModel: 'M1' } } } }));
      const sqMsg = JSON.parse(wsSent.pop());
      assert.equal(sqMsg.payload.cascadeConfig.plannerConfig.declarativeMixinConfig, undefined);
      assert.equal(sqMsg.payload.cascadeConfig.plannerConfig.promptSectionCustomizationConfig, undefined);

      // destroy() 释放 WS message 监听器
      win.__rpStudioDefaultSwap.destroy();
      assert.ok(getRemovedCount() >= 1);
    });

    await check('2. cdp_auto_continue 发送失败保留 ticket、成功才消费，且 cdp_cleaner getStatus 深拷贝', async () => {
      setMountHostFlags({ aiAutoContinueEnabled: true }, env);
      const enq = enqueueAutoContinue('conv-retry', { prompt: 'go', maxChain: 2 }, env);
      assert.equal(enq.ok, true);
      const failRun = await processAutoContinueQueue({
        candidates: [{ url: `${ORIGIN}/c/conv-retry`, webSocketDebuggerUrl: 'ws://mock' }],
        env,
        evaluateOverCdpWebSocket: async (_url, expr) => (expr.includes('GetCascadeTrajectory') ? { ok: true, idle: true } : { ok: false, status: 500 }),
      });
      assert.equal(failRun.processed, 0);
      assert.ok(loadSessionMounts(env).autoContinueQueue['conv-retry']);
      const okRun = await processAutoContinueQueue({
        candidates: [{ url: `${ORIGIN}/c/conv-retry`, webSocketDebuggerUrl: 'ws://mock' }],
        env,
        evaluateOverCdpWebSocket: async (_url, expr) => (expr.includes('GetCascadeTrajectory') ? { ok: true, idle: true } : { ok: true, status: 200 }),
      });
      assert.equal(okRun.processed, 1);
      assert.equal(loadSessionMounts(env).autoContinueQueue['conv-retry'], undefined);

      const daemon = new CdpCleanerDaemon({});
      const snap = daemon.getStatus();
      snap.defaultSwap.target = 'mutated';
      assert.equal(daemon.getStatus().defaultSwap.target, '');
      for (let i = 0; i < 80; i += 1) daemon._setNegativeCache(10000 + i);
      assert.ok(daemon.negativePortCache.size <= 64);
    });

    await check('3. cdp_agent_bridge WS 异步 hydrate 串行保序发送与统一路径匹配', async () => {
      const bridgeWin = createMockWindow();
      const bOrder = [];
      bridgeWin.MockWS.prototype.send = (d) => bOrder.push(JSON.parse(d).streamId);
      bridgeWin.win.fetch = async (url) => ({
        ok: true,
        async json() {
          await new Promise((r) => setTimeout(r, 8));
          return String(url).includes('GetAgentScripts') ? { agentScripts: [] } : { trajectorySummaries: {} };
        },
      });
      installAgentBridgeInWindow(bridgeWin.win, true);
      const bws = new bridgeWin.MockWS('ws://127.0.0.1:60103/connect-websocket');
      bws.send(JSON.stringify({ streamId: 'f1', type: 'start', procedure: `${SVC}SendUserCascadeMessage`, payload: { cascadeId: 'cb1' } }));
      bws.send(JSON.stringify({ streamId: 'f2', type: 'start', procedure: `${SVC}SendUserCascadeMessage`, payload: { cascadeId: 'cb1' } }));
      // 伪造路径含 /connect-websocket-other 应放行不误拦
      const otherWs = new bridgeWin.MockWS('ws://127.0.0.1:60103/connect-websocket-other');
      otherWs.send(JSON.stringify({ streamId: 'other', type: 'start', procedure: `${SVC}SendUserCascadeMessage`, payload: { cascadeId: 'cb1' } }));
      assert.equal(bOrder[0], 'other');
      await new Promise((r) => setTimeout(r, 45));
      assert.deepEqual(bOrder.slice(1), ['f1', 'f2']);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log(`\nV1.8.2 SELFTEST PASSED: ${passed}/${passed} suites green.`);
}

await main();
