/**
 * 浏览器端 CDP 官方默认主代理「原壳换芯 + 动态换核热挂载」双通道拦截器 (Default Agent Swap v1.9.8)。
 * 链式包装 WebSocket.prototype.send (/connect-websocket) 与 window.fetch；兼容旧单 profile 与 swapBundle。
 * 注意：installDefaultSwapInWindowCore 经 .toString() 注入浏览器，严禁引用模块外部词法变量。
 */

import {
  buildClientDefaultSwapScript as buildScriptWithFn,
  defaultSwapClientHelpers,
} from './cdp_default_swap_builder.mjs';

export const DEFAULT_SWAP_VERSION = '1.9.8-swap.1';

function installDefaultSwapInWindowCore(win, initialInput = null, helpersFactory = null) {
  const V = '1.9.8-swap.1';
  const SVC = '/exa.language_server_pb.LanguageServerService/';
  const KEY = '__rpStudioDefaultSwappedConvs';
  const MAX = 200;
  const DEF_M = 'MODEL_PLACEHOLDER_M535';
  const w = win && typeof win === 'object' ? win : typeof globalThis !== 'undefined' ? globalThis : null;
  if (!w) return { skipped: 'no_window' };
  const doc = w.document;
  if (doc?.documentElement?.dataset?.rpStudioPanel === 'true' || String(doc?.title || '').trim() === 'RP Studio') {
    return { skipped: 'self_panel' };
  }
  if (typeof w.fetch !== 'function') return { skipped: 'no_fetch' };
  if (typeof helpersFactory !== 'function') return { skipped: 'missing_helpers' };

  const {
    clone, normBundle, isConnectWs, getMethod, getWsMethod, isJsonReq, readBody, rebuildReq,
    hasScript, isNonMainlineStart, ensureP, withPromptCust, applyMixin, applyOverlay,
    loadSwappedStorage, saveSwappedStorage,
  } = helpersFactory(w, SVC);

  const prevApi = w.__rpStudioDefaultSwap;
  if (prevApi && prevApi.version === V && !prevApi.retired && typeof prevApi.update === 'function') {
    return { status: 'updated', version: V, stats: prevApi.update(initialInput) };
  }
  if (prevApi && typeof prevApi.destroy === 'function') {
    try { prevApi.destroy(); } catch {}
  }

  const st = {
    bundle: normBundle(initialInput),
    retired: false,
    swappedConvs: new Set(),
    convBaseHash: new Map(),
    convLastPlanModel: new Map(),
    convLastPlannerCtx: new Map(),
    claimedPending: new Map(),
    customConvs: new Map(),
    lastPlanModel: DEF_M,
    swappedStarts: 0,
    singleTurns: 0,
    orcTurns: 0,
    dynamicTurns: 0,
    legacyTurns: 0,
    slashPatches: 0,
    wsPatched: 0,
    fetchPatched: 0,
    wsStartStreams: new WeakMap(),
    wsTrajStreams: new WeakMap(),
    wsAttached: new WeakSet(),
    wsListeners: [],
    warmedAt: 0,
  };
  loadSwappedStorage(KEY, MAX, st.swappedConvs, st.convBaseHash);

  const lruSet = (map, k, v) => {
    map.delete(k);
    map.set(k, v);
    while (map.size > MAX) {
      const old = map.keys().next().value;
      if (old === undefined) break;
      map.delete(old);
    }
  };
  const markSwap = (cid, hash = '') => {
    const id = String(cid || '').trim();
    if (!id) return;
    st.swappedConvs.delete(id);
    st.swappedConvs.add(id);
    if (hash) st.convBaseHash.set(id, String(hash));
    while (st.swappedConvs.size > MAX) {
      const old = st.swappedConvs.values().next().value;
      if (old === undefined) break;
      st.swappedConvs.delete(old);
      st.convBaseHash.delete(old);
    }
    saveSwappedStorage(KEY, MAX, st.swappedConvs, st.convBaseHash);
  };
  const isCustomSpec = (p) => Boolean(p && p.customAgentSpec && !p.customAgentSpec.builtinAgent);
  const resolveConv = (cid) => {
    if (cid && st.bundle.byConv && Object.prototype.hasOwnProperty.call(st.bundle.byConv, cid)) {
      const p = st.bundle.byConv[cid];
      if (p) return { ...p, isConvOverride: true };
    }
    if (cid && st.claimedPending.has(cid)) {
      const p = st.claimedPending.get(cid);
      if (p) return { ...p, isConvOverride: true };
    }
    return st.bundle.globalDefault ? { ...st.bundle.globalDefault, isConvOverride: false } : null;
  };

  const processReq = (method, payload) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || st.retired) return { action: 'pass', payload };
    const cid = String(payload.cascadeId || '').trim();
    if (method === 'StartCascade') {
      if (isNonMainlineStart(payload) || isCustomSpec(payload)) {
        if (cid) st.customConvs.set(cid, true);
        return { action: 'mark_custom', payload };
      }
      const pend = st.bundle.pendingNewConv || null;
      const sp = pend || st.bundle.globalDefault;
      if (!sp || sp.mode === 'off' || !sp.customAgentSpec) {
        return pend ? { action: 'claim_pending', pendingProfile: pend, payload } : { action: 'pass', payload };
      }
      if (!payload.customAgentSpec || payload.customAgentSpec.builtinAgent) {
        st.swappedStarts += 1;
        return {
          action: 'swapped_start',
          startHash: sp.profileHash || '',
          pendingProfile: pend,
          payload: { ...payload, customAgentSpec: clone(sp.customAgentSpec) },
        };
      }
      return pend ? { action: 'claim_pending', pendingProfile: pend, payload } : { action: 'pass', payload };
    }
    if (method === 'SendUserCascadeMessage') {
      const pcIn = payload?.cascadeConfig?.plannerConfig;
      const pm = pcIn?.planModel;
      if (typeof pm === 'string' && pm.trim()) {
        st.lastPlanModel = pm.trim();
        if (cid) lruSet(st.convLastPlanModel, cid, pm.trim());
      }
      if (cid) {
        lruSet(st.convLastPlannerCtx, cid, {
          planModel: (typeof pm === 'string' && pm.trim()) || st.convLastPlanModel.get(cid) || st.lastPlanModel || DEF_M,
          planExecuteConfig: pcIn?.planExecuteConfig ? clone(pcIn.planExecuteConfig) : null,
          planExecute: Boolean(payload.customAgentSpec?.builtinAgent?.defaultAgent?.planExecute),
        });
      }
      if (hasScript(payload) || isCustomSpec(payload)) {
        if (cid) st.customConvs.set(cid, true);
        return { action: 'mark_custom', payload };
      }
      if (cid && st.customConvs.get(cid) === true) return { action: 'pass', payload };
      const pol = resolveConv(cid);
      const isSw = Boolean(cid && st.swappedConvs.has(cid));
      if (!pol || pol.mode === 'off') {
        if (isSw && payload.customAgentSpec) {
          const n = clone(payload);
          delete n.customAgentSpec;
          return { action: 'single_turn', payload: n };
        }
        return { action: 'pass', payload };
      }
      if (pol.mode === 'overlay_only') {
        st.dynamicTurns += 1;
        return { action: 'dynamic_turn', payload: applyOverlay(payload, pol, isSw) };
      }
      const isOrc = Boolean(
        payload.customAgentSpec?.builtinAgent?.defaultAgent?.planExecute ||
          pcIn?.planExecuteConfig?.executionModel
      );
      if (isOrc) {
        st.orcTurns += 1;
        return (isSw || pol.isConvOverride) && pol.orcMixinConfig
          ? { action: 'orc_turn', payload: applyMixin(payload, pol.orcMixinConfig, pol, isSw) }
          : { action: 'orc_turn', payload: withPromptCust(payload, pol.orcPromptCustomization) };
      }
      if (isSw) {
        const bh = st.convBaseHash.get(cid) || '';
        if (pol.singleMixinConfig && (pol.hasDynamicOverlay || (bh && bh !== pol.profileHash) || (!bh && pol.isConvOverride))) {
          st.dynamicTurns += 1;
          return { action: 'dynamic_turn', payload: applyMixin(payload, pol.singleMixinConfig, pol, true) };
        }
        const n = clone(payload);
        delete n.customAgentSpec;
        if (pol.mcpToolConfig?.forceDisable) {
          const pc = ensureP(n);
          pc.toolConfig = { ...(pc.toolConfig || {}), mcp: clone(pol.mcpToolConfig) };
        }
        st.singleTurns += 1;
        return { action: 'single_turn', payload: n };
      }
      if (pol.isConvOverride && pol.singleMixinConfig) {
        st.dynamicTurns += 1;
        return { action: 'dynamic_turn', payload: applyMixin(payload, pol.singleMixinConfig, pol, false) };
      }
      st.legacyTurns += 1;
      return { action: 'legacy_turn', payload: withPromptCust(payload, pol.orcPromptCustomization) };
    }
    if (method === 'GetSlashCommands' && cid && st.swappedConvs.has(cid)) {
      const pm = payload?.cascadeConfig?.plannerConfig?.planModel;
      if (!pm || !String(pm).trim()) {
        const n = clone(payload);
        ensureP(n).planModel = st.convLastPlanModel.get(cid) || st.lastPlanModel || DEF_M;
        st.slashPatches += 1;
        return { action: 'slash_patch', payload: n };
      }
    }
    return { action: 'pass', payload };
  };

  const processRes = (method, data, ctx = {}) => {
    if (!data || typeof data !== 'object' || st.retired) return false;
    if (method === 'StartCascade') {
      const cid = String(data.cascadeId || data.trajectoryId || data.conversationId || data.result?.cascadeId || '').trim();
      if (!cid) return false;
      if (ctx.markCustom) {
        st.customConvs.set(cid, true);
      } else {
        if (ctx.pendingProfile) {
          lruSet(st.claimedPending, cid, ctx.pendingProfile);
          if (st.bundle.pendingNewConv && (st.bundle.pendingNewConv === ctx.pendingProfile || st.bundle.pendingNewConv.profileHash === ctx.pendingProfile.profileHash)) {
            st.bundle.pendingNewConv = null;
          }
        }
        if (ctx.markSwap) markSwap(cid, ctx.startHash || '');
      }
      return true;
    }
    if (method === 'GetAllCascadeTrajectories' && data.trajectorySummaries && typeof data.trajectorySummaries === 'object') {
      for (const [k, s] of Object.entries(data.trajectorySummaries)) {
        const cid = String(k || s?.trajectoryId || s?.cascadeId || '').trim();
        if (!cid) continue;
        if (String(s?.trajectoryMetadata?.agentScript?.name || '').trim()) st.customConvs.set(cid, true);
        else if (!st.customConvs.has(cid)) st.customConvs.set(cid, false);
      }
      return true;
    }
    return false;
  };
  const isMut = (a) => a !== 'pass' && a !== 'mark_custom' && a !== 'claim_pending';

  const nextFetch = w.fetch;
  const wrappedFetch = async function rpStudioDefaultSwapFetch(input, init) {
    if (st.retired) return nextFetch.apply(this, arguments);
    const method = getMethod(typeof input === 'string' ? input : input?.url || '');
    if (!method || !isJsonReq(input, init)) return nextFetch.apply(this, arguments);
    let bodyInfo = null;
    let dec = { action: 'pass', payload: null };
    try {
      bodyInfo = await readBody(input, init);
      if (bodyInfo.text) dec = processReq(method, JSON.parse(bodyInfo.text));
    } catch { return nextFetch.apply(this, arguments); }
    let nIn = input;
    let nInit = init;
    if (isMut(dec.action) && bodyInfo) {
      try {
        const r = rebuildReq(input, init, bodyInfo.kind, JSON.stringify(dec.payload));
        nIn = r.input; nInit = r.init; st.fetchPatched += 1;
      } catch { nIn = input; nInit = init; }
    }
    const res = await nextFetch.call(this, nIn, nInit);
    if (method === 'StartCascade' && res?.ok && typeof res.clone === 'function') {
      try {
        await res.clone().json().then((d) => processRes(method, d, {
          markSwap: dec.action === 'swapped_start',
          markCustom: dec.action === 'mark_custom',
          startHash: dec.startHash,
          pendingProfile: dec.pendingProfile || null,
        })).catch(() => {});
      } catch {}
    } else if (method === 'GetAllCascadeTrajectories' && res?.ok && typeof res.clone === 'function') {
      try { res.clone().json().then((d) => processRes(method, d)).catch(() => {}); } catch {}
    }
    return res;
  };
  wrappedFetch.__rpStudioDefaultSwapWrapped = true;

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
        const body = msg.payload || msg.response || msg.result || msg.data || null;
        const end = msg.type === 'end' || msg.type === 'error';
        const sMap = st.wsStartStreams.get(ws);
        if (sMap?.has(sid)) {
          const info = sMap.get(sid);
          if (body && processRes('StartCascade', body, {
            markSwap: info.mode === 'swap',
            markCustom: info.mode === 'custom',
            startHash: info.startHash || '',
            pendingProfile: info.pendingProfile || null,
          })) sMap.delete(sid);
          if (end) sMap.delete(sid);
        }
        const tSet = st.wsTrajStreams.get(ws);
        if (tSet?.has(sid)) {
          if (body && processRes('GetAllCascadeTrajectories', body)) tSet.delete(sid);
          if (end) tSet.delete(sid);
        }
      } catch {}
    };
    const onClose = () => {
      st.wsAttached.delete(ws);
      st.wsStartStreams.delete(ws);
      st.wsTrajStreams.delete(ws);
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
          st.wsTrajStreams.delete(old.ws);
        }
        try { old.ws?.removeEventListener?.('message', old.fn); } catch {}
        try { old.ws?.removeEventListener?.('close', old.closeFn); } catch {}
      }
    }
  };
  if (nextWsSend) {
    wrappedWsSend = function rpStudioDefaultSwapWsSend(data) {
      if (st.retired || typeof data !== 'string' || !isConnectWs(this?.url)) return nextWsSend.apply(this, arguments);
      try {
        attachWs(this);
        const msg = JSON.parse(data);
        const method = getWsMethod(msg);
        const payload = msg?.payload ?? msg?.request ?? msg?.body;
        const sid = msg?.streamId || msg?.id || msg?.requestId;
        if (method && payload && typeof payload === 'object' && !Array.isArray(payload)) {
          const dec = processReq(method, payload);
          if (method === 'StartCascade' && sid && (dec.action === 'swapped_start' || dec.action === 'mark_custom' || dec.action === 'claim_pending')) {
            let m = st.wsStartStreams.get(this);
            if (!m) { m = new Map(); st.wsStartStreams.set(this, m); }
            m.set(sid, {
              mode: dec.action === 'swapped_start' ? 'swap' : dec.action === 'mark_custom' ? 'custom' : 'claim',
              startHash: dec.startHash || '',
              pendingProfile: dec.pendingProfile || null,
            });
          }
          if (method === 'GetAllCascadeTrajectories' && sid) {
            let s = st.wsTrajStreams.get(this);
            if (!s) { s = new Set(); st.wsTrajStreams.set(this, s); }
            s.add(sid);
          }
          if (isMut(dec.action)) {
            const nm = clone(msg);
            if ('payload' in nm) nm.payload = dec.payload;
            else if ('request' in nm) nm.request = dec.payload;
            else if ('body' in nm) nm.body = dec.payload;
            st.wsPatched += 1;
            return nextWsSend.call(this, JSON.stringify(nm));
          }
        }
      } catch {}
      return nextWsSend.apply(this, arguments);
    };
    wrappedWsSend.__rpStudioDefaultSwapWrapped = true;
  }

  const warmCustom = () => {
    const active = Boolean(st.bundle.globalDefault || st.bundle.pendingNewConv || Object.keys(st.bundle.byConv || {}).length > 0);
    if (!active || st.retired || !w.location?.origin || !w.__APP_CONFIG__?.csrfToken || Date.now() - st.warmedAt < 15000) return;
    st.warmedAt = Date.now();
    try {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 1500) : null;
      nextFetch
        .call(w, `${w.location.origin}${SVC}GetAllCascadeTrajectories`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-codeium-csrf-token': String(w.__APP_CONFIG__.csrfToken) },
          body: '{}',
          ...(ctrl ? { signal: ctrl.signal } : {}),
        })
        .then((r) => (r?.ok ? r.json() : null))
        .then((d) => { if (d) processRes('GetAllCascadeTrajectories', d); })
        .catch(() => {})
        .finally(() => { if (timer) clearTimeout(timer); });
    } catch {}
  };
  const getStats = () => {
    const gd = st.bundle.globalDefault;
    const ov = Object.keys(st.bundle.byConv || {}).length;
    return {
      version: V,
      enabled: Boolean((gd && gd.mode !== 'off') || ov > 0 || st.bundle.pendingNewConv) && !st.retired,
      retired: st.retired,
      target: gd?.target || '',
      toolCount: gd?.toolCount ?? 0,
      profileHash: gd?.profileHash || '',
      bundleHash: st.bundle.bundleHash || '',
      wsWrapped: Boolean(wrappedWsSend),
      swappedStarts: st.swappedStarts,
      singleTurns: st.singleTurns,
      orcTurns: st.orcTurns,
      dynamicTurns: st.dynamicTurns,
      legacyTurns: st.legacyTurns,
      slashPatches: st.slashPatches,
      wsPatched: st.wsPatched,
      fetchPatched: st.fetchPatched,
      trackedSwappedConvs: st.swappedConvs.size,
      trackedCustomConvs: st.customConvs.size,
      overrideConvCount: ov,
    };
  };
  const api = {
    version: V,
    get enabled() { return getStats().enabled; },
    get retired() { return st.retired; },
    getLastPlanModel(cid = '') { return (cid && st.convLastPlanModel.get(cid)) || st.lastPlanModel || DEF_M; },
    getLastPlannerContext(cid = '') {
      const hit = cid ? st.convLastPlannerCtx.get(cid) : null;
      return hit ? clone(hit) : { planModel: (cid && st.convLastPlanModel.get(cid)) || st.lastPlanModel || DEF_M, planExecuteConfig: null, planExecute: false };
    },
    update(nextInput) {
      st.bundle = normBundle(nextInput);
      for (const cid of Object.keys(st.bundle.byConv || {})) {
        st.claimedPending.delete(cid);
      }
      if (getStats().enabled) warmCustom();
      return getStats();
    },
    getStats,
    destroy() {
      if (st.retired) return false;
      st.retired = true;
      for (const item of st.wsListeners) {
        if (item.ws) {
          st.wsAttached.delete(item.ws);
          st.wsStartStreams.delete(item.ws);
          st.wsTrajStreams.delete(item.ws);
        }
        try { item.ws?.removeEventListener?.('message', item.fn); } catch {}
        try { item.ws?.removeEventListener?.('close', item.closeFn); } catch {}
      }
      st.wsListeners.length = 0;
      let ok = false;
      if (w.fetch === wrappedFetch) { w.fetch = nextFetch; ok = true; }
      if (wrappedWsSend && WS?.prototype?.send === wrappedWsSend) WS.prototype.send = nextWsSend;
      return ok;
    },
  };
  w.fetch = wrappedFetch;
  if (wrappedWsSend && WS?.prototype) WS.prototype.send = wrappedWsSend;
  w.__rpStudioDefaultSwap = api;
  warmCustom();
  return { status: 'installed', version: V, stats: getStats() };
}

export function installDefaultSwapInWindow(win, initialInput = null, helpersFactory = defaultSwapClientHelpers) {
  return installDefaultSwapInWindowCore(win, initialInput, helpersFactory);
}

export function buildClientDefaultSwapScript(profileOrBundle = null) {
  return buildScriptWithFn(installDefaultSwapInWindowCore, profileOrBundle);
}
