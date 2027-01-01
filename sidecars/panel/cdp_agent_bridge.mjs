/**
 * 浏览器端 CDP 链式 RPC 桥接器 (Custom Agent Bridge v2 - WS + Fetch 双通道)。
 * 为自定义主代理补齐内置 context_summary (/compact) 及按 invoke_subagent 门控的内置子代理。
 */

export const AGENT_BRIDGE_VERSION = '1.6.3-bridge.2';

export function installAgentBridgeInWindow(win, initialEnabled = true, options = null) {
  const VERSION = '1.6.3-bridge.2';
  const BUILTIN_SUBAGENTS = ['self', 'research', 'browser', 'image-generator'];
  const SVC = '/exa.language_server_pb.LanguageServerService/';
  const AGENT_TTL = 30000;
  const CONV_TTL = 15000;
  const TIMEOUT_MS = 1500;

  const w = win && typeof win === 'object' ? win : typeof globalThis !== 'undefined' ? globalThis : null;
  if (!w) return { skipped: 'no_window' };
  const doc = w.document;
  if (doc?.documentElement) {
    if (doc.documentElement.dataset?.rpStudioPanel === 'true' || String(doc.title || '').trim() === 'RP Studio') {
      return { skipped: 'self_panel' };
    }
  }
  if (typeof w.fetch !== 'function') return { skipped: 'no_fetch' };

  const prevApi = w.__rpStudioAgentBridge;
  if (prevApi && prevApi.version === VERSION && !prevApi.retired && typeof prevApi.update === 'function') {
    return { status: 'updated', version: VERSION, stats: prevApi.update(initialEnabled, options) };
  }

  const st = {
    enabled: Boolean(initialEnabled),
    retired: false,
    patchedRequests: 0,
    wsPatchedRequests: 0,
    fetchPatchedRequests: 0,
    lastAgent: '',
    agents: new Map(),
    agentsAt: 0,
    convs: new Map(),
    convsAt: 0,
    agentTask: null,
    convTask: null,
    wsQueues: new WeakMap(),
    options: options && typeof options === 'object' ? { ...options } : {},
  };

  const clone = (v) => {
    if (v === null || typeof v !== 'object') return v;
    try {
      if (typeof structuredClone === 'function') return structuredClone(v);
    } catch {}
    try {
      return JSON.parse(JSON.stringify(v));
    } catch {
      return v;
    }
  };

  function buildPatch(agentCfg) {
    if (!agentCfg || typeof agentCfg !== 'object' || !agentCfg.mixinConfig) return null;
    const mixin = clone(agentCfg.mixinConfig);
    const pre = Array.isArray(mixin.preInvocationHooks) ? mixin.preInvocationHooks.slice() : [];
    if (!pre.some((h) => h && h.name === 'context_summary' && h.builtin === true)) {
      pre.push({ name: 'context_summary', builtin: true });
    }
    mixin.preInvocationHooks = pre;

    const tools = Array.isArray(mixin.tools) ? mixin.tools : [];
    let disc = null;
    if (tools.some((t) => t && t.name === 'invoke_subagent')) {
      disc = agentCfg.customizationDiscovery && typeof agentCfg.customizationDiscovery === 'object'
        ? clone(agentCfg.customizationDiscovery)
        : {};
      const ag = disc.agents && typeof disc.agents === 'object' ? { ...disc.agents } : {};
      const names = Array.isArray(ag.builtinAgentNames) ? ag.builtinAgentNames.slice() : [];
      for (const n of BUILTIN_SUBAGENTS) {
        if (!names.includes(n)) names.push(n);
      }
      ag.builtinAgentNames = names;
      disc.agents = ag;
    }
    return { declarativeMixinConfig: mixin, customizationDiscoveryConfig: disc };
  }

  function cacheItem(item, now = Date.now()) {
    if (!item || typeof item !== 'object') return '';
    const name = String(item.name || '').trim();
    if (name && item.mainAgent === true && item.config?.agentConfig?.mixinConfig) {
      st.agents.set(name, { entry: clone(item), exp: now + AGENT_TTL });
    }
    return name;
  }

  function ingestAgents(data) {
    if (!data || !Array.isArray(data.agentScripts)) return;
    const now = Date.now();
    const map = new Map();
    for (const item of data.agentScripts) {
      const name = String(item?.name || '').trim();
      if (name && item.mainAgent === true && item.config?.agentConfig?.mixinConfig) {
        map.set(name, { entry: clone(item), exp: now + AGENT_TTL });
      }
    }
    st.agents = map;
    st.agentsAt = now;
  }

  function ingestTrajs(data) {
    const sums = data?.trajectorySummaries;
    if (!sums || typeof sums !== 'object') return;
    const now = Date.now();
    for (const [cid, s] of Object.entries(sums)) {
      if (!cid) continue;
      st.convs.set(cid, { name: String(s?.trajectoryMetadata?.agentScript?.name || '').trim(), exp: now + CONV_TTL });
    }
    st.convsAt = now;
  }

  function getAgent(name) {
    const k = String(name || '').trim();
    const h = k ? st.agents.get(k) : null;
    if (!h) return null;
    if (Date.now() > h.exp) {
      st.agents.delete(k);
      return null;
    }
    return h.entry;
  }

  function getConv(cid) {
    const k = String(cid || '').trim();
    const h = k ? st.convs.get(k) : null;
    if (!h) return undefined;
    if (Date.now() > h.exp) {
      st.convs.delete(k);
      return undefined;
    }
    return h.name;
  }

  function observeStart(parsed) {
    if (!parsed || typeof parsed !== 'object') return { name: '', cid: '' };
    const item = parsed.agentScriptItem || parsed.agentScript || parsed.selectedAgentScript || null;
    const name = cacheItem(item) || String(item?.name || '').trim();
    const cid = String(parsed.cascadeId || '').trim();
    if (cid) st.convs.set(cid, { name, exp: Date.now() + CONV_TTL });
    return { name, cid };
  }

  function patchPayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const cid = String(payload.cascadeId || '').trim();
    const sel = payload.selectedAgentScript;
    const selName = String(sel?.name || '').trim();
    if (sel && typeof sel === 'object') cacheItem(sel);

    const agentName = selName || (cid ? getConv(cid) || '' : '');
    const entry = agentName ? getAgent(agentName) : null;
    const patch = entry ? buildPatch(entry.config?.agentConfig) : null;
    if (!patch) return null;

    const cc = payload.cascadeConfig && typeof payload.cascadeConfig === 'object' ? { ...payload.cascadeConfig } : {};
    const pc = cc.plannerConfig && typeof cc.plannerConfig === 'object' ? { ...cc.plannerConfig } : {};
    pc.declarativeMixinConfig = patch.declarativeMixinConfig;
    if (patch.customizationDiscoveryConfig) pc.customizationDiscoveryConfig = patch.customizationDiscoveryConfig;
    cc.plannerConfig = pc;
    const next = { ...payload, cascadeConfig: cc };

    if (sel && typeof sel === 'object' && sel.config?.agentConfig) {
      const nextAc = { ...sel.config.agentConfig };
      const sp = buildPatch(nextAc);
      if (sp) {
        nextAc.mixinConfig = sp.declarativeMixinConfig;
        if (sp.customizationDiscoveryConfig) nextAc.customizationDiscovery = sp.customizationDiscoveryConfig;
        next.selectedAgentScript = { ...sel, config: { ...sel.config, agentConfig: nextAc } };
      }
    }
    return { agentName, payload: next };
  }

  const getUrl = (input) =>
    typeof input === 'string'
      ? input
      : typeof URL === 'function' && input instanceof URL
        ? input.href
        : typeof input?.url === 'string'
          ? input.url
          : '';

  function getMethod(urlStr) {
    if (!urlStr || !urlStr.includes(SVC)) return '';
    try {
      const base = w.location?.origin || '';
      if (base) {
        const u = new URL(urlStr, base);
        return u.origin === base && u.pathname.startsWith(SVC) ? u.pathname.slice(SVC.length) : '';
      }
    } catch {
      return '';
    }
    return urlStr.slice(urlStr.indexOf(SVC) + SVC.length).split(/[?#]/)[0];
  }

  function isConnectWs(wsUrl) {
    if (!wsUrl || !String(wsUrl).includes('/connect-websocket')) return false;
    try {
      const base = w.location?.origin || '';
      const u = new URL(String(wsUrl), base || 'http://127.0.0.1');
      if (!/\/connect-websocket(?:\/|$)/.test(u.pathname)) return false;
      return !base || ((u.protocol === 'ws:' || u.protocol === 'wss:') && u.host === new URL(base).host);
    } catch { return false; }
  }

  function mergeHeaders(input, init, dropLen = false, extra = null) {
    const out = new Headers();
    const copy = (src) => {
      if (!src) return;
      let entries;
      if (typeof src.forEach === 'function') { entries = []; src.forEach((v, k) => entries.push([k, v])); }
      else entries = Array.isArray(src) ? src : Object.entries(src);
      for (const pair of entries) {
        if (!Array.isArray(pair) || pair.length < 2 || pair[1] == null) continue;
        const k = String(pair[0]);
        if (!dropLen || k.toLowerCase() !== 'content-length') out.set(k, String(pair[1]));
      }
    };
    copy(input?.headers); copy(init?.headers); copy(extra);
    return out;
  }

  function isJsonReq(input, init) {
    const ct = (mergeHeaders(input, init).get('content-type') || '').toLowerCase();
    return !ct || ct.includes('application/json') || ct.includes('+json');
  }

  function getCsrf(input, init, extra = null) {
    const m = mergeHeaders(input, init, false, extra);
    const out = {};
    for (const k of ['x-codeium-csrf-token', 'x-antigravity-csrf-token']) {
      const v = m.get(k);
      if (v) out[k] = v;
    }
    const fb = w.__APP_CONFIG__?.csrfToken;
    if (fb && !out['x-codeium-csrf-token']) out['x-codeium-csrf-token'] = String(fb);
    return out;
  }

  async function readBody(input, init) {
    if (init && typeof init === 'object' && 'body' in init && init.body != null) {
      const raw = init.body;
      if (typeof raw === 'string') return { text: raw, kind: 'string' };
      if (raw instanceof Uint8Array) return { text: new TextDecoder().decode(raw), kind: 'uint8' };
      if (raw instanceof ArrayBuffer) return { text: new TextDecoder().decode(new Uint8Array(raw)), kind: 'buffer' };
      return { text: '', kind: 'none' };
    }
    if (input && typeof input.clone === 'function') {
      try {
        return { text: await input.clone().text(), kind: 'request' };
      } catch {}
    }
    return { text: '', kind: 'none' };
  }

  const nextFetch = w.fetch;

  async function fetchRpc(urlStr, method, csrf) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const t = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : null;
    try {
      const base = w.location?.origin || 'http://127.0.0.1';
      const u = new URL(urlStr || '/', base);
      const res = await nextFetch.call(w, `${u.origin}${SVC}${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...csrf },
        body: '{}',
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      if (res?.ok && typeof res.clone === 'function') return await res.clone().json().catch(() => null);
    } catch {} finally {
      if (t) clearTimeout(t);
    }
    return null;
  }

  function needHydrate(cid, forceConv = false) {
    const now = Date.now();
    return {
      agents: now - st.agentsAt > AGENT_TTL,
      convs: (forceConv && now - st.convsAt > CONV_TTL) || (Boolean(cid) && getConv(cid) === undefined && now - st.convsAt > CONV_TTL),
    };
  }

  async function hydrate(urlStr, csrf, cid, forceConv = false) {
    const need = needHydrate(cid, forceConv);
    const tasks = [];
    if (need.agents) {
      if (!st.agentTask) {
        st.agentTask = fetchRpc(urlStr, 'GetAgentScripts', csrf)
          .then((d) => { if (d) ingestAgents(d); })
          .finally(() => { st.agentTask = null; });
      }
      tasks.push(st.agentTask);
    }
    if (need.convs) {
      if (!st.convTask) {
        st.convTask = fetchRpc(urlStr, 'GetAllCascadeTrajectories', csrf)
          .then((d) => { if (d) ingestTrajs(d); else st.convsAt = Date.now(); })
          .finally(() => { st.convTask = null; });
      }
      tasks.push(st.convTask);
    }
    if (tasks.length) await Promise.allSettled(tasks);
  }

  const wrappedFetch = async function rpStudioAgentBridgeFetch(input, init) {
    if (st.retired || !st.enabled) return nextFetch.apply(this, arguments);
    const urlStr = getUrl(input);
    const method = getMethod(urlStr);
    if (!method) return nextFetch.apply(this, arguments);

    if (method === 'GetAgentScripts' || method === 'GetAllCascadeTrajectories') {
      const res = await nextFetch.apply(this, arguments);
      try {
        if (res?.ok && typeof res.clone === 'function') {
          res.clone().json().then(method === 'GetAgentScripts' ? ingestAgents : ingestTrajs).catch(() => {});
        }
      } catch {}
      return res;
    }

    if (method === 'StartCascade') {
      let info = { name: '', cid: '' };
      try {
        if (isJsonReq(input, init)) {
          const { text } = await readBody(input, init);
          if (text) info = observeStart(JSON.parse(text));
        }
      } catch {}
      const res = await nextFetch.apply(this, arguments);
      try {
        if (res?.ok && typeof res.clone === 'function') {
          res.clone().json().then((d) => {
            const cid = String(d?.cascadeId || info.cid || '').trim();
            if (cid) st.convs.set(cid, { name: info.name, exp: Date.now() + CONV_TTL });
          }).catch(() => {});
        }
      } catch {}
      return res;
    }

    if ((method !== 'GetSlashCommands' && method !== 'SendUserCascadeMessage') || !isJsonReq(input, init)) {
      return nextFetch.apply(this, arguments);
    }

    try {
      const bodyInfo = await readBody(input, init);
      if (!bodyInfo.text) return nextFetch.apply(this, arguments);
      const payload = JSON.parse(bodyInfo.text);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return nextFetch.apply(this, arguments);

      const cid = String(payload.cascadeId || '').trim();
      const selName = String(payload.selectedAgentScript?.name || '').trim();
      if (payload.selectedAgentScript) cacheItem(payload.selectedAgentScript);

      await hydrate(urlStr, getCsrf(input, init), selName ? '' : cid, false);
      const patched = patchPayload(payload);
      if (!patched) return nextFetch.apply(this, arguments);

      const encoded = JSON.stringify(patched.payload);
      const headers = mergeHeaders(input, init, true);
      if (!headers.has('content-type')) headers.set('content-type', 'application/json');
      const nextBody =
        bodyInfo.kind === 'uint8'
          ? new TextEncoder().encode(encoded)
          : bodyInfo.kind === 'buffer'
            ? new TextEncoder().encode(encoded).buffer
            : encoded;

      st.patchedRequests += 1;
      st.fetchPatchedRequests += 1;
      st.lastAgent = patched.agentName;

      if (bodyInfo.kind === 'request' && typeof Request === 'function') {
        return nextFetch.call(this, new Request(input, { headers, body: nextBody }));
      }
      return nextFetch.call(this, input, { ...(init && typeof init === 'object' ? init : {}), headers, body: nextBody });
    } catch {
      return nextFetch.apply(this, arguments);
    }
  };
  wrappedFetch.__rpStudioAgentBridgeWrapped = true;

  const WS = w.WebSocket;
  const nextWsSend = WS?.prototype && typeof WS.prototype.send === 'function' ? WS.prototype.send : null;
  let wrappedWsSend = null;

  if (nextWsSend) {
    wrappedWsSend = function rpStudioAgentBridgeWsSend(data) {
      if (st.retired || !st.enabled || typeof data !== 'string' || !data.includes(SVC) || !isConnectWs(this?.url)) {
        return nextWsSend.apply(this, arguments);
      }
      try {
        const frame = JSON.parse(data);
        if (!frame || frame.type !== 'start' || typeof frame.procedure !== 'string' || !frame.procedure.startsWith(SVC)) {
          return nextWsSend.apply(this, arguments);
        }
        const method = frame.procedure.slice(SVC.length);
        const payload = frame.payload && typeof frame.payload === 'object' ? frame.payload : null;
        if (method === 'StartCascade') {
          if (payload) observeStart(payload);
          return nextWsSend.apply(this, arguments);
        }
        if ((method !== 'GetSlashCommands' && method !== 'SendUserCascadeMessage') || !payload) {
          return nextWsSend.apply(this, arguments);
        }
        const cid = String(payload.cascadeId || '').trim();
        const selName = String(payload.selectedAgentScript?.name || '').trim();
        if (payload.selectedAgentScript) cacheItem(payload.selectedAgentScript);

        const wsSelf = this;
        const origData = data;
        const sendNow = (text) => {
          if (wsSelf.readyState !== 1) return;
          try { nextWsSend.call(wsSelf, text); } catch {}
        };
        const need = needHydrate(selName ? '' : cid, false);
        const queued = st.wsQueues.get(wsSelf);
        if (!need.agents && !need.convs && !queued) {
          const patched = patchPayload(payload);
          if (!patched) return nextWsSend.apply(this, arguments);
          st.patchedRequests += 1;
          st.wsPatchedRequests += 1;
          st.lastAgent = patched.agentName;
          return nextWsSend.call(this, JSON.stringify({ ...frame, payload: patched.payload }));
        }
        const prev = queued || Promise.resolve();
        const task = prev
          .catch(() => {})
          .then(async () => {
            if (wsSelf.readyState !== 1) return;
            const n2 = needHydrate(selName ? '' : cid, false);
            if (n2.agents || n2.convs) {
              try { await hydrate('', getCsrf(null, null, frame.headers), selName ? '' : cid, false); } catch {}
            }
            const patched = !st.retired && st.enabled ? patchPayload(payload) : null;
            if (patched) {
              st.patchedRequests += 1;
              st.wsPatchedRequests += 1;
              st.lastAgent = patched.agentName;
              sendNow(JSON.stringify({ ...frame, payload: patched.payload }));
            } else {
              sendNow(origData);
            }
          });
        st.wsQueues.set(wsSelf, task);
        task.finally(() => { if (st.wsQueues.get(wsSelf) === task) st.wsQueues.delete(wsSelf); });
        return undefined;
      } catch {
        return nextWsSend.apply(this, arguments);
      }
    };
    wrappedWsSend.__rpStudioAgentBridgeWrapped = true;
  }

  function warmCache() {
    if (!st.enabled || st.retired || !w.location?.origin || !w.__APP_CONFIG__?.csrfToken) return;
    void hydrate('', getCsrf(null, null), '', true).catch(() => {});
  }

  const api = {
    version: VERSION,
    get enabled() { return st.enabled && !st.retired; },
    get retired() { return st.retired; },
    update(enabled, nextOpts = null) {
      st.enabled = Boolean(enabled);
      if (nextOpts && typeof nextOpts === 'object') {
        st.options = { ...st.options, ...nextOpts };
        if (nextOpts.invalidateCache) this.invalidateCache();
      }
      if (st.enabled && Date.now() - st.agentsAt > AGENT_TTL) warmCache();
      return this.getStats();
    },
    invalidateCache() {
      st.agents.clear();
      st.convs.clear();
      st.agentsAt = 0;
      st.convsAt = 0;
      warmCache();
    },
    getStats() {
      return {
        version: VERSION,
        enabled: st.enabled && !st.retired,
        retired: st.retired,
        wsWrapped: Boolean(wrappedWsSend),
        patchedRequests: st.patchedRequests,
        wsPatchedRequests: st.wsPatchedRequests,
        fetchPatchedRequests: st.fetchPatchedRequests,
        lastAgent: st.lastAgent,
        cachedAgents: st.agents.size,
        cachedConversations: st.convs.size,
      };
    },
    destroy() {
      if (st.retired) return false;
      st.retired = true;
      st.enabled = false;
      let restoredFetch = false;
      if (w.fetch === wrappedFetch) {
        w.fetch = nextFetch;
        restoredFetch = true;
      }
      if (wrappedWsSend && WS?.prototype && WS.prototype.send === wrappedWsSend) {
        WS.prototype.send = nextWsSend;
      }
      return restoredFetch;
    },
  };

  if (prevApi && typeof prevApi.destroy === 'function') {
    try { prevApi.destroy(); } catch {}
  }
  w.fetch = wrappedFetch;
  if (wrappedWsSend && WS?.prototype) WS.prototype.send = wrappedWsSend;
  w.__rpStudioAgentBridge = api;
  warmCache();

  return { status: 'installed', version: VERSION, stats: api.getStats() };
}

export function buildClientAgentBridgeScript(enabled = true, options = null) {
  const safeOpts = options && typeof options === 'object' ? options : null;
  return `(${installAgentBridgeInWindow.toString()})(globalThis, ${Boolean(enabled)}, ${JSON.stringify(safeOpts)});`;
}
