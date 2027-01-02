/**
 * RP Studio v1.9.5 居中定位与 de-slop 静态门禁测试 (selftest_v195_ui.mjs)。
 * 拆分自 selftest_v190.mjs 以严守单文件 < 20 KB 门禁。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TOPBAR_CAPSULE_VERSION,
  buildClientTopbarCapsuleScript,
  installTopbarCapsuleInWindow,
} from '../sidecars/panel/cdp_topbar_capsule.mjs';

function makeMockEl(tag, ownerDoc) {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const el = {
    tagName: String(tag || 'div').toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    title: '',
    src: '',
    style: {},
    parentElement: null,
    children: [],
    shadowRoot: null,
    dataset: {},
    get nextSibling() {
      if (!this.parentElement) return null;
      const i = this.parentElement.children.indexOf(this);
      return i >= 0 && i + 1 < this.parentElement.children.length ? this.parentElement.children[i + 1] : null;
    },
    get firstChild() { return this.children[0] || null; },
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, f) => {
        const w = f === undefined ? !classes.has(c) : Boolean(f);
        if (w) classes.add(c); else classes.delete(c);
        return w;
      },
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) || '',
    addEventListener: (t, fn) => {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => listeners.get(t)?.delete(fn),
    click() { for (const fn of listeners.get('click') || []) fn({ stopPropagation() {} }); },
    dispatchEvent(ev) { for (const fn of listeners.get(ev?.type || '') || []) fn(ev); },
    append(...nodes) { for (const n of nodes) this.appendChild(n); },
    appendChild(node) {
      if (node.parentElement) node.remove();
      node.parentElement = this;
      this.children.push(node);
      if (node.id) ownerDoc._byId.set(node.id, node);
      return node;
    },
    insertBefore(node, ref) {
      if (node.parentElement) node.remove();
      node.parentElement = this;
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i >= 0) this.children.splice(i, 0, node); else this.children.push(node);
      if (node.id) ownerDoc._byId.set(node.id, node);
      return node;
    },
    remove() {
      if (!this.parentElement) return;
      const i = this.parentElement.children.indexOf(this);
      if (i >= 0) this.parentElement.children.splice(i, 1);
      this.parentElement = null;
      if (this.id) ownerDoc._byId.delete(this.id);
    },
    attachShadow() {
      this.shadowRoot = makeMockEl('shadow-root', ownerDoc);
      const all = () => {
        const out = [];
        const walk = (n) => { for (const c of n.children || []) { out.push(c); walk(c); } };
        walk(this.shadowRoot);
        return out;
      };
      this.shadowRoot.querySelector = (sel) => {
        const list = all();
        if (sel === 'button') return list.find((x) => x.tagName === 'BUTTON') || null;
        if (sel.startsWith('.')) return list.find((x) => String(x.className || '').includes(sel.slice(1))) || null;
        if (sel === 'iframe') return list.find((x) => x.tagName === 'IFRAME') || null;
        return null;
      };
      this.shadowRoot.querySelectorAll = (sel) => sel === 'span' ? all().filter((x) => x.tagName === 'SPAN') : [];
      return this.shadowRoot;
    },
    closest(sel) {
      if (sel.includes('pane-titlebar-toolbar') && this.getAttribute('data-testid') === 'pane-titlebar-toolbar') return this;
      if (sel.includes('@container/titlebar') && String(this.className || '').includes('@container/titlebar')) return this;
      return this.parentElement?.closest ? this.parentElement.closest(sel) : null;
    },
    getBoundingClientRect() {
      return this._rect || { top: 11, left: 1159, right: 1235, bottom: 39, width: 76, height: 28 };
    },
    contains(target) {
      if (!target) return false;
      if (target === this) return true;
      return (this.children || []).some((c) => c.contains && c.contains(target));
    },
  };
  return el;
}

export function createMockCapsuleWin() {
  const docListeners = new Map();
  const winListeners = new Map();
  const doc = {
    title: 'Antigravity',
    documentElement: { dataset: {}, className: 'dark' },
    _byId: new Map(),
    createElement: (tag) => makeMockEl(tag, doc),
    getElementById: (id) => doc._byId.get(id) || null,
    addEventListener(t, fn) { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(fn); },
    removeEventListener(t, fn) { docListeners.get(t)?.delete(fn); },
    dispatchKey(key) { for (const fn of docListeners.get('keydown') || []) fn({ key }); },
    dispatchPointerDown(path = [], target = null) { for (const fn of docListeners.get('pointerdown') || []) fn({ target, composedPath: () => path }); },
  };
  doc.body = makeMockEl('body', doc);
  const topbar = makeMockEl('div', doc);
  topbar.setAttribute('data-testid', 'pane-titlebar-toolbar');
  topbar._rect = { top: 11, left: 1159, right: 1707, bottom: 39, width: 548, height: 28 };
  const umCap = makeMockEl('div', doc);
  umCap.id = 'ag-usage-monitor-capsule';
  umCap._rect = { top: 11, left: 1240, right: 1511, bottom: 39, width: 271, height: 28 };
  topbar.appendChild(umCap);
  doc.body.appendChild(topbar);
  doc.querySelector = () => null;
  doc.querySelectorAll = (sel) => (sel === '[data-testid="pane-titlebar-toolbar"]' ? [topbar] : []);
  const loc = { pathname: '/c/11111111-2222-3333-4444-555555555555', search: '' };
  const origPushState = function (_st, _t, url) { if (url) loc.pathname = String(url).split('?')[0]; };
  const origReplaceState = function (_st, _t, url) { if (url) loc.pathname = String(url).split('?')[0]; };
  const history = { pushState: origPushState, replaceState: origReplaceState };
  const win = {
    innerWidth: 1707,
    innerHeight: 1066,
    location: loc,
    history,
    document: doc,
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
    dispatchResize() { for (const fn of winListeners.get('resize') || []) fn(); },
  };
  return { win, doc, topbar, umCap, winListeners, docListeners, history, origPushState, origReplaceState };
}

export async function runCenteringAndDeslopChecks(check) {
  await check('2. cdp_topbar_capsule：按钮正下方居中、夹紧、透明分段状态条与去 AI 味卡片', async () => {
    const script = buildClientTopbarCapsuleScript({
      bridgeOrigin: 'http://127.0.0.1:12345',
      bridgeToken: 'tok123',
      profile: 'rp_full',
      spacerMode: 2,
      kernel: '233',
      mcpCount: 1,
      skillCount: 1,
      mountCount: 2,
      radarLevel: 'warn',
      radarSignal: 'companion_55',
      radarLabel: '测试告警',
    });
    assert.doesNotThrow(() => new Function(`return (${script})`));
    assert.ok(script.includes('no-drag') && script.includes('background:transparent') && script.includes('.sep'));

    const { win, doc, topbar, umCap, winListeners, docListeners } = createMockCapsuleWin();
    const res = installTopbarCapsuleInWindow(win, {
      bridgeOrigin: 'http://127.0.0.1:12345',
      bridgeToken: 'tok123',
      profile: 'rp_full',
      spacerMode: 2,
      kernel: '233',
      mcpCount: 1,
      skillCount: 1,
      mountCount: 2,
      radarLevel: 'warn',
      radarSignal: 'companion_55',
      radarLabel: '测试告警',
    });
    assert.equal(res.version, TOPBAR_CAPSULE_VERSION);
    const cap = doc.getElementById('rp-studio-topbar-capsule');
    assert.ok(cap && cap.nextSibling === umCap && cap.parentElement === topbar);
    const capBtn = cap.shadowRoot.querySelector('button');
    assert.equal(capBtn.title, '');

    capBtn.dispatchEvent({ type: 'mouseenter' });
    await new Promise((r) => setTimeout(r, 180));
    const portal = doc.getElementById('rp-studio-floating-portal');
    const tip = portal?.shadowRoot?.querySelector('.tip');
    assert.equal(win.__rpStudioTopbarCapsule.getStats().tipVisible, true);
    const tipCenter = parseInt(tip.style.left, 10) + parseInt(tip.style.width, 10) / 2;
    assert.ok(Math.abs(tipCenter - 1197) <= 1, `tip must center under button (1197), got ${tipCenter}`);

    assert.equal(win.__rpStudioTopbarCapsule.toggle(true), true);
    assert.equal(win.__rpStudioTopbarCapsule.getStats().tipVisible, false);
    const panel = portal?.shadowRoot?.querySelector('.panel');
    const pCenter = parseInt(panel.style.left, 10) + parseInt(panel.style.width, 10) / 2;
    assert.ok(Math.abs(pCenter - 1197) <= 1, `panel must center under button (1197), got ${pCenter}`);
    assert.ok(portal?.shadowRoot?.querySelector('iframe')?.src.includes('floating=1'));

    capBtn._rect = { top: 11, left: 1620, right: 1696, bottom: 39, width: 76, height: 28 };
    win.dispatchResize();
    assert.ok(parseInt(panel.style.left, 10) + parseInt(panel.style.width, 10) <= 1707 - 12);

    doc.dispatchPointerDown([doc.body], doc.body);
    assert.equal(win.__rpStudioTopbarCapsule.getStats().open, false);
    win.__rpStudioTopbarCapsule.toggle(true);
    doc.dispatchKey('Escape');
    assert.equal(win.__rpStudioTopbarCapsule.getStats().open, false);
    assert.equal(win.__rpStudioTopbarCapsule.destroy(), true);
    assert.equal(winListeners.get('resize')?.size || 0, 0);
    assert.equal(docListeners.get('pointerdown')?.size || 0, 0);
  });

  await check('2b. cdp_topbar_capsule：history 切换即时拉取、竞态丢弃旧响应、防滞后 CDP 覆盖与完全清理', async () => {
    const cidA = '11111111-2222-3333-4444-555555555555';
    const cidB = '22222222-2222-3333-4444-555555555555';
    const cidC = '33333333-2222-3333-4444-555555555555';
    const { win, winListeners, docListeners, history, origPushState, origReplaceState } = createMockCapsuleWin();
    const calls = [];
    const resolvers = new Map();
    win.fetch = (url, init) => {
      const body = JSON.parse(init?.body || '{}');
      calls.push({ url, body });
      return new Promise((resolve) => { resolvers.set(body.conversationId, resolve); });
    };
    win.AbortController = AbortController;
    installTopbarCapsuleInWindow(win, {
      convId: cidA,
      bridgeOrigin: 'http://127.0.0.1:12345',
      bridgeToken: 'tok123',
      profile: 'tech',
      kernel: '233',
      mountCount: 0,
    });
    history.pushState(null, '', `/c/${cidB}`);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.conversationId, cidB);

    history.pushState(null, '', `/c/${cidC}`);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(calls.length, 2);
    assert.equal(calls[1].body.conversationId, cidC);

    resolvers.get(cidC)({ ok: true, json: async () => ({ ok: true, radarStale: false, capsule: { convId: cidC, profile: 'rp_full', kernel: 'rp-pure', mountCount: 3 } }) });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(win.__rpStudioTopbarCapsule.getStats().profile, 'rp_full');
    assert.equal(win.__rpStudioTopbarCapsule.getStats().kernel, 'rp-pure');

    resolvers.get(cidB)({ ok: true, json: async () => ({ ok: true, radarStale: false, capsule: { convId: cidB, profile: 'rp_lite', kernel: 'old-b', mountCount: 1 } }) });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(win.__rpStudioTopbarCapsule.getStats().profile, 'rp_full');
    assert.equal(win.__rpStudioTopbarCapsule.getStats().kernel, 'rp-pure');

    const staleRes = win.__rpStudioTopbarCapsule.update({ convId: cidA, bridgeOrigin: 'http://127.0.0.1:12345', bridgeToken: 'tok123', profile: 'tech', kernel: 'stale-a' });
    assert.equal(staleRes.staleSkipped, true);
    assert.equal(win.__rpStudioTopbarCapsule.getStats().profile, 'rp_full');
    assert.equal(win.__rpStudioTopbarCapsule.getStats().kernel, 'rp-pure');

    assert.equal(win.__rpStudioTopbarCapsule.destroy(), true);
    assert.equal(history.pushState, origPushState);
    assert.equal(history.replaceState, origReplaceState);
    for (const set of [...winListeners.values(), ...docListeners.values()]) {
      assert.equal(set.size, 0);
    }
  });

  await check('4. de-slop 门禁：最小字号 >= 12px、无装饰性 emoji 与 floating 去双标题', () => {
    for (const rel of ['sidecars/panel/styles.css', 'sidecars/panel/agent_studio.css', 'sidecars/panel/cdp_topbar_capsule_assets.mjs']) {
      const txt = readFileSync(rel, 'utf8');
      for (const m of txt.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
        assert.ok(Number(m[1]) >= 12, `${rel} contains sub-12px font-size: ${m[0]}`);
      }
    }
    assert.ok(readFileSync('sidecars/panel/styles.css', 'utf8').includes(':root[data-floating="1"] .topbar .brand-title'));
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;
    assert.deepEqual(readFileSync('sidecars/panel/index.html', 'utf8').match(emojiRe) || [], []);
    assert.deepEqual(readFileSync('sidecars/panel/agent_inventory_ui.js', 'utf8').match(emojiRe) || [], []);
  });
}
