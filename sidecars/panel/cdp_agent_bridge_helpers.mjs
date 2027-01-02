/**
 * 浏览器端 CDP 自定义主代理桥接助手 (Agent Bridge Client Helpers)。
 * 拆分自 cdp_agent_bridge.mjs 以严守单文件 < 20 KB 门禁。
 * 注意：agentBridgeClientHelpers 经 .toString() 注入浏览器，严禁引用模块外词法变量。
 */

export function agentBridgeClientHelpers(w, svc, builtinSubagents) {
  const clone = (v) => {
    if (v === null || typeof v !== 'object') return v;
    try { if (typeof structuredClone === 'function') return structuredClone(v); } catch {}
    try { return JSON.parse(JSON.stringify(v)); } catch { return v; }
  };
  const buildPatch = (agentCfg) => {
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
      for (const n of builtinSubagents) if (!names.includes(n)) names.push(n);
      ag.builtinAgentNames = names;
      disc.agents = ag;
    }
    return { declarativeMixinConfig: mixin, customizationDiscoveryConfig: disc };
  };
  const getUrl = (input) =>
    typeof input === 'string'
      ? input
      : typeof URL === 'function' && input instanceof URL
        ? input.href
        : typeof input?.url === 'string'
          ? input.url
          : '';
  const getMethod = (urlStr) => {
    if (!urlStr || !urlStr.includes(svc)) return '';
    try {
      const base = w.location?.origin || '';
      if (base) {
        const u = new URL(urlStr, base);
        return u.origin === base && u.pathname.startsWith(svc) ? u.pathname.slice(svc.length) : '';
      }
    } catch { return ''; }
    return urlStr.slice(urlStr.indexOf(svc) + svc.length).split(/[?#]/)[0];
  };
  const isConnectWs = (wsUrl) => {
    if (!wsUrl || !String(wsUrl).includes('/connect-websocket')) return false;
    try {
      const base = w.location?.origin || '';
      const u = new URL(String(wsUrl), base || 'http://127.0.0.1');
      if (!/\/connect-websocket(?:\/|$)/.test(u.pathname)) return false;
      return !base || ((u.protocol === 'ws:' || u.protocol === 'wss:') && u.host === new URL(base).host);
    } catch { return false; }
  };
  const mergeHeaders = (input, init, dropLen = false, extra = null) => {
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
  };
  const isJsonReq = (input, init) => {
    const ct = (mergeHeaders(input, init).get('content-type') || '').toLowerCase();
    return !ct || ct.includes('application/json') || ct.includes('+json');
  };
  const getCsrf = (input, init, extra = null) => {
    const m = mergeHeaders(input, init, false, extra);
    const out = {};
    for (const k of ['x-codeium-csrf-token', 'x-antigravity-csrf-token']) {
      const v = m.get(k);
      if (v) out[k] = v;
    }
    const fb = w.__APP_CONFIG__?.csrfToken;
    if (fb && !out['x-codeium-csrf-token']) out['x-codeium-csrf-token'] = String(fb);
    return out;
  };
  const readBody = async (input, init) => {
    if (init && typeof init === 'object' && 'body' in init && init.body != null) {
      const raw = init.body;
      if (typeof raw === 'string') return { text: raw, kind: 'string' };
      if (raw instanceof Uint8Array) return { text: new TextDecoder().decode(raw), kind: 'uint8' };
      if (raw instanceof ArrayBuffer) return { text: new TextDecoder().decode(new Uint8Array(raw)), kind: 'buffer' };
      return { text: '', kind: 'none' };
    }
    if (input && typeof input.clone === 'function') {
      try { return { text: await input.clone().text(), kind: 'request' }; } catch {}
    }
    return { text: '', kind: 'none' };
  };
  const cloneWsPayload = (data) => {
    if (data instanceof ArrayBuffer) return data.slice(0);
    if (data && ArrayBuffer.isView(data)) {
      return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    }
    return data;
  };
  const createCacheOps = (st, agentTtl, convTtl) => {
    const cacheItem = (item, now = Date.now()) => {
      if (!item || typeof item !== 'object') return '';
      const name = String(item.name || '').trim();
      if (name && item.mainAgent === true && item.config?.agentConfig?.mixinConfig) {
        st.agents.set(name, { entry: clone(item), exp: now + agentTtl });
      }
      return name;
    };
    const ingestAgents = (data) => {
      if (!data || !Array.isArray(data.agentScripts)) return;
      const now = Date.now();
      const map = new Map();
      for (const item of data.agentScripts) {
        const name = String(item?.name || '').trim();
        if (name && item.mainAgent === true && item.config?.agentConfig?.mixinConfig) {
          map.set(name, { entry: clone(item), exp: now + agentTtl });
        }
      }
      st.agents = map;
      st.agentsAt = now;
    };
    const ingestTrajs = (data) => {
      const sums = data?.trajectorySummaries;
      if (!sums || typeof sums !== 'object') return;
      const now = Date.now();
      for (const [cid, s] of Object.entries(sums)) {
        if (!cid) continue;
        st.convs.set(cid, { name: String(s?.trajectoryMetadata?.agentScript?.name || '').trim(), exp: now + convTtl });
      }
      st.convsAt = now;
    };
    const getAgent = (name) => {
      const k = String(name || '').trim();
      const h = k ? st.agents.get(k) : null;
      if (!h) return null;
      if (Date.now() > h.exp) { st.agents.delete(k); return null; }
      return h.entry;
    };
    const getConv = (cid) => {
      const k = String(cid || '').trim();
      const h = k ? st.convs.get(k) : null;
      if (!h) return undefined;
      if (Date.now() > h.exp) { st.convs.delete(k); return undefined; }
      return h.name;
    };
    const observeStart = (parsed) => {
      if (!parsed || typeof parsed !== 'object') return { name: '', cid: '' };
      const item = parsed.agentScriptItem || parsed.agentScript || parsed.selectedAgentScript || null;
      const name = cacheItem(item) || String(item?.name || '').trim();
      const cid = String(parsed.cascadeId || '').trim();
      if (cid) st.convs.set(cid, { name, exp: Date.now() + convTtl });
      return { name, cid };
    };
    const patchPayload = (payload) => {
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
    };
    return { cacheItem, ingestAgents, ingestTrajs, getConv, observeStart, patchPayload };
  };
  return { getUrl, getMethod, isConnectWs, mergeHeaders, isJsonReq, getCsrf, readBody, cloneWsPayload, createCacheOps };
}

export function buildClientAgentBridgeScriptWithFn(installerFn, enabled = true, options = null) {
  const safeOpts = options && typeof options === 'object' ? options : null;
  return `(${installerFn.toString()})(globalThis, ${Boolean(enabled)}, ${JSON.stringify(safeOpts)}, ${agentBridgeClientHelpers.toString()});`;
}
