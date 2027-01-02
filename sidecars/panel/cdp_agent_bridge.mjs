/**
 * 浏览器端 CDP 链式 RPC 桥接器 (Custom Agent Bridge v1.9.8 - WS + Fetch 双通道)。
 * 为自定义主代理补齐内置 context_summary (/compact) 及按 invoke_subagent 门控的内置子代理。
 * 注意：installAgentBridgeInWindowCore 经 .toString() 注入浏览器，严禁引用模块外词法变量。
 */

import {
  agentBridgeClientHelpers,
  buildClientAgentBridgeScriptWithFn,
} from './cdp_agent_bridge_helpers.mjs';

export const AGENT_BRIDGE_VERSION = '1.9.8-bridge.1';

function installAgentBridgeInWindowCore(win, initialEnabled = true, options = null, helpersFactory = null) {
  const VERSION = '1.9.8-bridge.1';
  const BUILTIN_SUBAGENTS = ['self', 'research', 'browser', 'image-generator'];
  const SVC = '/exa.language_server_pb.LanguageServerService/';
  const AGENT_TTL = 30000;
  const CONV_TTL = 15000;
  const NEG_CONV_TTL = 3000;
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
  if (typeof helpersFactory !== 'function') return { skipped: 'missing_helpers' };

  const prevApi = w.__rpStudioAgentBridge;
  if (prevApi && prevApi.version === VERSION && !prevApi.retired && typeof prevApi.update === 'function') {
    return { status: 'updated', version: VERSION, stats: prevApi.update(initialEnabled, options) };
  }
  if (prevApi && typeof prevApi.destroy === 'function') {
    try { prevApi.destroy(); } catch {}
  }

  const {
    getUrl, getMethod, isConnectWs, mergeHeaders, isJsonReq,
    getCsrf, readBody, cloneWsPayload, createCacheOps,
  } = helpersFactory(w, SVC, BUILTIN_SUBAGENTS);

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
    wsStartStreams: new WeakMap(),
    wsAttached: new WeakSet(),
    wsListeners: [],
    options: options && typeof options === 'object' ? { ...options } : {},
  };

  const { cacheItem, ingestAgents, ingestTrajs, getConv, observeStart, patchPayload } =
    createCacheOps(st, AGENT_TTL, CONV_TTL);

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
      convs: (forceConv && now - st.convsAt > CONV_TTL) || (Boolean(cid) && getConv(cid) === undefined),
    };
  }

  async function hydrate(urlStr, csrf, cid, forceConv = false) {
    const need = needHydrate(cid, forceConv);
    const tasks = [];
    if (need.agents) {
      if (!st.agentTask) {
        st.agentTask = fetchRpc(urlStr, 'GetAgentScripts', csrf)
          .then((d) => {
            if (d) ingestAgents(d);
            else st.agentsAt = Date.now() - AGENT_TTL + 5000;
          })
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
    if (need.convs && cid && getConv(cid) === undefined) {
      st.convs.set(cid, { name: '', exp: Date.now() + NEG_CONV_TTL });
    }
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
          await res.clone().json().then((d) => {
            const cid = String(d?.cascadeId || d?.trajectoryId || d?.conversationId || info.cid || '').trim();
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
        return nextFetch.call(this, new Request(input, { ...(init && typeof init === 'object' ? init : {}), headers, body: nextBody }));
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

  const attachWs = (ws) => {
    if (!ws || typeof ws.addEventListener !== 'function' || st.wsAttached.has(ws)) return;
    st.wsAttached.add(ws);
    const onMsg = (ev) => {
      if (st.retired || typeof ev?.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data);
        const sid = msg?.streamId || msg?.id || msg?.requestId;
        if (!sid) return;
        const sMap = st.wsStartStreams.get(ws);
        if (!sMap || !sMap.has(sid)) return;
        const body = msg.payload || msg.response || msg.result || msg.data || null;
        const cid = String(body?.cascadeId || body?.trajectoryId || body?.conversationId || body?.result?.cascadeId || '').trim();
        if (cid) {
          st.convs.set(cid, { name: sMap.get(sid), exp: Date.now() + CONV_TTL });
          sMap.delete(sid);
        }
        if (msg.type === 'end' || msg.type === 'error') sMap.delete(sid);
      } catch {}
    };
    const onClose = () => {
      st.wsAttached.delete(ws);
      st.wsStartStreams.delete(ws);
      for (let i = st.wsListeners.length - 1; i >= 0; i -= 1) {
        if (st.wsListeners[i].ws === ws) {
          try { ws.removeEventListener?.('message', st.wsListeners[i].fn); } catch {}
          st.wsListeners.splice(i, 1);
        }
      }
    };
    ws.addEventListener('message', onMsg);
    ws.addEventListener('close', onClose, { once: true });
    st.wsListeners.push({ ws, fn: onMsg, closeFn: onClose });
    while (st.wsListeners.length > 32) {
      const old = st.wsListeners.shift();
      if (old) {
        if (old.ws) {
          st.wsAttached.delete(old.ws);
          st.wsStartStreams.delete(old.ws);
        }
        try { old.ws?.removeEventListener?.('message', old.fn); } catch {}
        try { old.ws?.removeEventListener?.('close', old.closeFn); } catch {}
      }
    }
  };

  if (nextWsSend) {
    wrappedWsSend = function rpStudioAgentBridgeWsSend(data) {
      const wsSelf = this;
      const pending = st.wsQueues.get(wsSelf);
      const trackStart = (frame) => {
        const payload = frame?.payload && typeof frame.payload === 'object' ? frame.payload : null;
        if (!payload) return;
        const info = observeStart(payload);
        const sid = frame.streamId || frame.id || frame.requestId;
        if (sid && !info.cid) {
          attachWs(wsSelf);
          let m = st.wsStartStreams.get(wsSelf);
          if (!m) { m = new Map(); st.wsStartStreams.set(wsSelf, m); }
          m.set(sid, info.name);
        }
      };
      const enqueueRaw = (rawPayload) => {
        const cloned = cloneWsPayload(rawPayload);
        const task = pending
          .catch(() => {})
          .then(() => {
            if (wsSelf.readyState !== 1) return;
            try { nextWsSend.call(wsSelf, cloned); } catch {}
          });
        st.wsQueues.set(wsSelf, task);
        task.finally(() => { if (st.wsQueues.get(wsSelf) === task) st.wsQueues.delete(wsSelf); });
        return undefined;
      };

      if (pending) {
        if (!st.retired && st.enabled && typeof data === 'string' && data.includes(SVC) && isConnectWs(wsSelf?.url)) {
          try {
            const f = JSON.parse(data);
            if (f?.type === 'start' && f.procedure === `${SVC}StartCascade`) {
              trackStart(f);
              return enqueueRaw(data);
            }
          } catch {}
        } else {
          return enqueueRaw(data);
        }
      }

      if (st.retired || !st.enabled || typeof data !== 'string' || !data.includes(SVC) || !isConnectWs(wsSelf?.url)) {
        return pending ? enqueueRaw(data) : nextWsSend.apply(this, arguments);
      }
      try {
        const frame = JSON.parse(data);
        if (!frame || frame.type !== 'start' || typeof frame.procedure !== 'string' || !frame.procedure.startsWith(SVC)) {
          return pending ? enqueueRaw(data) : nextWsSend.apply(this, arguments);
        }
        const method = frame.procedure.slice(SVC.length);
        const payload = frame.payload && typeof frame.payload === 'object' ? frame.payload : null;
        if (method === 'StartCascade') {
          trackStart(frame);
          return pending ? enqueueRaw(data) : nextWsSend.apply(this, arguments);
        }
        if ((method !== 'GetSlashCommands' && method !== 'SendUserCascadeMessage') || !payload) {
          return pending ? enqueueRaw(data) : nextWsSend.apply(this, arguments);
        }
        const cid = String(payload.cascadeId || '').trim();
        const selName = String(payload.selectedAgentScript?.name || '').trim();
        if (payload.selectedAgentScript) cacheItem(payload.selectedAgentScript);

        const origData = data;
        const sendNow = (text) => {
          if (wsSelf.readyState !== 1) return;
          try { nextWsSend.call(wsSelf, text); } catch {}
        };
        const need = needHydrate(selName ? '' : cid, false);
        if (!need.agents && !need.convs && !pending) {
          const patched = patchPayload(payload);
          if (!patched) return nextWsSend.apply(this, arguments);
          st.patchedRequests += 1;
          st.wsPatchedRequests += 1;
          st.lastAgent = patched.agentName;
          return nextWsSend.call(this, JSON.stringify({ ...frame, payload: patched.payload }));
        }
        const prev = pending || Promise.resolve();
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
        return pending ? enqueueRaw(data) : nextWsSend.apply(this, arguments);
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
      for (const item of st.wsListeners) {
        if (item.ws) {
          st.wsAttached.delete(item.ws);
          st.wsStartStreams.delete(item.ws);
        }
        try { item.ws?.removeEventListener?.('message', item.fn); } catch {}
        try { item.ws?.removeEventListener?.('close', item.closeFn); } catch {}
      }
      st.wsListeners.length = 0;
      let restoredFetch = false;
      if (w.fetch === wrappedFetch) { w.fetch = nextFetch; restoredFetch = true; }
      if (wrappedWsSend && WS?.prototype && WS.prototype.send === wrappedWsSend) WS.prototype.send = nextWsSend;
      return restoredFetch;
    },
  };

  w.fetch = wrappedFetch;
  if (wrappedWsSend && WS?.prototype) WS.prototype.send = wrappedWsSend;
  w.__rpStudioAgentBridge = api;
  warmCache();

  return { status: 'installed', version: VERSION, stats: api.getStats() };
}

export function installAgentBridgeInWindow(
  win,
  initialEnabled = true,
  options = null,
  helpersFactory = agentBridgeClientHelpers
) {
  return installAgentBridgeInWindowCore(win, initialEnabled, options, helpersFactory);
}

export function buildClientAgentBridgeScript(enabled = true, options = null) {
  return buildClientAgentBridgeScriptWithFn(installAgentBridgeInWindowCore, enabled, options);
}
