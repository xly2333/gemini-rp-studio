/**
 * RP Studio v1.9.0+ 专项回归自检 (selftest_v190.mjs)。
 * 覆盖：floating_bridge 鉴权/401/403/preload/API、cdp_topbar_capsule（由 selftest_v195_ui.mjs 承载）、
 * 以及复检修复项（auto_continue 精确匹配 convId 与业务错不核销、WS 淘汰 33 项清理、missing_port_file 保底）。
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { processAutoContinueQueue } from '../sidecars/panel/cdp_auto_continue.mjs';
import { CdpCleanerDaemon } from '../sidecars/panel/cdp_cleaner.mjs';
import { DEFAULT_SWAP_VERSION, installDefaultSwapInWindow } from '../sidecars/panel/cdp_default_swap.mjs';
import { createFloatingBridge } from '../sidecars/panel/floating_bridge.mjs';
import { buildSwapRuntimeBundle } from '../sidecars/panel/mount_compiler.mjs';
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
    } finally {
      await bridge.stop();
    }
    assert.equal(bridge.getInfo(), null);
  });

  await runCenteringAndDeslopChecks(check);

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
