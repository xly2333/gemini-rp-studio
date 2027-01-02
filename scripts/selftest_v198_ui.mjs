/**
 * RP Studio v1.9.8 UI 与桥接专项回归测试 (p3/p6 全量审计修复验收)。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { PLUGIN_ROOT } from './core_state.mjs';
import { createFloatingBridge } from '../sidecars/panel/floating_bridge.mjs';
import { MAX_BODY_CHARS } from '../sidecars/panel/http_security.mjs';
import { installTopbarCapsuleInWindow } from '../sidecars/panel/cdp_topbar_capsule.mjs';
import { createMockCapsuleWin } from './selftest_v195_ui.mjs';

let passed = 0;
async function check(title, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${title}`);
}

async function main() {
  console.log('=== RP Studio v1.9.8 UI 与悬浮桥接回归 (p3/p6) ===');

  await check('1. p3-P1-1/P1-2/P2-1/P2-2: 跨站 iframe GET /、/preload.js Referer、默认端口 80/443 Origin 拒绝与 HTTP 413', async () => {
    const pages = new Map([
      ['/', () => ({ status: 200, contentType: 'text/html; charset=utf-8', body: '<html lang="zh-CN"><body>ok</body></html>' })],
    ]);
    const apis = new Map([
      ['POST:/api/state', () => ({ status: 200, contentType: 'application/json', body: '{"ok":true}' })],
    ]);
    const bridge = createFloatingBridge({ pages, apis });
    const info = await bridge.start();
    try {
      // 跨站 iframe 导航带 token 放行，不带 token 401，仅带 Referer 401
      const navOk = await fetch(`${info.origin}/?token=${info.token}&floating=1`, {
        headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'iframe' },
      });
      assert.equal(navOk.status, 200);
      const navNoTok = await fetch(`${info.origin}/`, {
        headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'iframe', Referer: `${info.origin}/?token=${info.token}` },
      });
      assert.equal(navNoTok.status, 401);
      // 跨站非 iframe 请求仍拦截 403
      const apiCross = await fetch(`${info.origin}/api/state`, {
        method: 'POST',
        headers: { 'Sec-Fetch-Site': 'cross-site', 'X-Sidecar-Token': info.token },
      });
      assert.equal(apiCross.status, 403);
      // /preload.js 经 Referer 返回 200
      const preloadRef = await fetch(`${info.origin}/preload.js`, {
        headers: { Referer: `${info.origin}/?token=${info.token}&floating=1` },
      });
      assert.equal(preloadRef.status, 200);
      // 默认端口 80 / 443 回环 Origin 不再绕过端口隔离
      const port80 = await fetch(`${info.origin}/api/capsule`, {
        method: 'OPTIONS',
        headers: { Origin: 'http://127.0.0.1' },
      });
      assert.equal(port80.status, 403);
      // 超限载荷应完整返回 HTTP 413 而非 TCP reset
      const big = 'a'.repeat(MAX_BODY_CHARS + 1024);
      const r413 = await fetch(`${info.origin}/api/state`, {
        method: 'POST',
        headers: { 'X-Sidecar-Token': info.token, 'Content-Type': 'application/json' },
        body: big,
      });
      assert.equal(r413.status, 413);
    } finally {
      await bridge.stop();
    }
  });

  await check('2. p3-P2-3/P2-4: 顶栏胶囊初始 convId="" 触发即时纠偏与二阶段 refreshRadar 可 abort', async () => {
    const cidA = '11111111-2222-3333-4444-555555555555';
    const { win } = createMockCapsuleWin();
    const signals = [];
    const calls = [];
    win.AbortController = AbortController;
    win.fetch = (_url, init) => {
      signals.push(init?.signal || null);
      const body = JSON.parse(init?.body || '{}');
      calls.push(body);
      if (!body.refreshRadar) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ ok: true, radarStale: true, capsule: { convId: cidA, profile: 'rp_lite', kernel: '233', mountCount: 0 } }),
        });
      }
      return new Promise(() => {});
    };
    installTopbarCapsuleInWindow(win, {
      convId: '',
      bridgeOrigin: 'http://127.0.0.1:12345',
      bridgeToken: 'tok123',
      profile: 'tech',
      kernel: '',
      mountCount: 0,
    });
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(calls.length >= 2, true, 'initial convId="" 应立即拉取并进入二阶段');
    assert.equal(calls[0].conversationId, cidA);
    assert.equal(calls[1].refreshRadar, true);
    win.__rpStudioTopbarCapsule.destroy();
    assert.equal(signals[1]?.aborted, true, 'destroy() 必须中止二阶段 refreshRadar 请求');
  });

  await check('3. p3-P1-3 & p6: main.mjs 悬浮窗禁回退默认会话、textarea value 赋值、app.js 序号守卫与 swap_ui 幂等', () => {
    const mainSrc = readFileSync(path.join(PLUGIN_ROOT, 'sidecars', 'panel', 'main.mjs'), 'utf8');
    assert.ok(mainSrc.includes("const fallback = req?.__rpFloatingBridgeAuthed ? '' : getDefaultConvId();"));
    assert.ok(mainSrc.includes("reqConv || (req?.__rpFloatingBridgeAuthed ? '' : getDefaultConvId())"));

    const appSrc = readFileSync(path.join(PLUGIN_ROOT, 'sidecars', 'panel', 'app.js'), 'utf8');
    assert.ok(appSrc.includes('__rpReqMut') && appSrc.includes('snap.__rpReqMut < mutationSeq'));

    const wbSrc = readFileSync(path.join(PLUGIN_ROOT, 'sidecars', 'panel', 'workbench_ui.js'), 'utf8');
    assert.ok(wbSrc.includes('const nextMode = btn.dataset.loreMode;') && wbSrc.includes('loreDirty = cur !== text && cur !== saved;'));

    // 真实 VM 跑 agent_inventory_ui.js 验证 h('textarea', { value: 'hello' }) 直接写 node.value
    const invCode = readFileSync(path.join(PLUGIN_ROOT, 'sidecars', 'panel', 'agent_inventory_ui.js'), 'utf8');
    const createdNodes = [];
    const mockDoc = {
      getElementById: () => null,
      createElement: (tag) => {
        const n = {
          tagName: tag.toUpperCase(),
          value: '',
          attrs: {},
          dataset: {},
          setAttribute(k, v) { this.attrs[k] = String(v); },
          appendChild() {},
          addEventListener() {},
        };
        createdNodes.push(n);
        return n;
      },
      createTextNode: (t) => ({ textContent: t }),
    };
    const sb = { window: {}, document: mockDoc };
    vm.runInNewContext(invCode, sb);
    const ta = sb.window.__rpStudioAgentInv.h('textarea', { value: 'prompt body' });
    assert.equal(ta.value, 'prompt body');
    assert.equal('value' in ta.attrs, false);

    // 真实 VM 跑 swap_ui.js 验证 bindSwapEvents 幂等与聚焦态重建下拉不跳首项
    const swapCode = readFileSync(path.join(PLUGIN_ROOT, 'sidecars', 'panel', 'swap_ui.js'), 'utf8');
    const nodes = new Map();
    const makeDomNode = (id, tag = 'div') => {
      const listeners = new Map();
      const n = {
        id,
        tagName: tag.toUpperCase(),
        value: '',
        options: [],
        children: [],
        dataset: {},
        classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
        setAttribute() {},
        appendChild(c) { this.children.push(c); if (tag === 'select') this.options.push(c); },
        replaceChildren(frag) {
          this.children = frag?.children ? [...frag.children] : [];
          if (this.tagName === 'SELECT') {
            this.options = this.children;
            this.value = this.options[0]?.value ?? '';
          }
        },
        addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
        _listenerCount: (t) => (listeners.get(t) || []).length,
      };
      if (id) nodes.set(id, n);
      return n;
    };
    for (const [id, tag] of [
      ['kernelMountBox', 'div'], ['selDefaultSwap', 'select'], ['selConvSwap', 'select'],
      ['lblConvSwap', 'label'], ['defaultSwapHint', 'div'], ['mountCountPill', 'span'],
      ['mountMcpList', 'div'], ['mountSkillList', 'div'], ['inputMountSkillFilter', 'input'],
      ['btnResetConvMount', 'button'], ['swAiMountHint', 'input'], ['swAiAutoContinue', 'input'],
    ]) makeDomNode(id, tag);
    const swapDoc = {
      activeElement: nodes.get('selConvSwap'),
      getElementById: (id) => nodes.get(id) || null,
      createElement: (tag) => makeDomNode('', tag),
      createDocumentFragment: () => ({ children: [], appendChild(c) { this.children.push(c); } }),
    };
    const swapSb = { window: {}, document: swapDoc };
    vm.runInNewContext(swapCode, swapSb);
    const swapUi = swapSb.window.__rpStudioSwapUi;
    swapUi.bindSwapEvents({ patchState: () => {}, apiCall: async () => ({}), renderSnapshot: () => {}, showToast: () => {} });
    swapUi.bindSwapEvents({ patchState: () => {}, apiCall: async () => ({}), renderSnapshot: () => {}, showToast: () => {} });
    assert.equal(nodes.get('selDefaultSwap')._listenerCount('change'), 1, 'bindSwapEvents 必须幂等');
    assert.equal(nodes.get('selConvSwap')._listenerCount('change'), 1, 'bindSwapEvents 必须幂等');
    swapUi.renderSwapSection({
      state: { defaultAgentSwapTarget: 'alpha' },
      launchableAgents: [{ name: 'alpha', source: 'custom', estTokens: 100 }],
      mounts: { globalDefaultKernel: 'alpha', convKernel: 'alpha', effectiveKernel: 'alpha', mountedMcpIds: [], mountedSkillIds: [], availableMcps: [], availableSkills: [] },
    });
    assert.equal(nodes.get('selConvSwap').value, 'alpha', '聚焦态选项重建后不得跳回首项 ""');
  });

  console.log(`\nV1.9.8 UI SELFTEST PASSED: ${passed}/${passed} suites green.`);
}

await main();
