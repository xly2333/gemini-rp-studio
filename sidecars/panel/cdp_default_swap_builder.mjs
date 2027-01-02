/**
 * 官方默认主代理「原壳换芯」客户端注入脚本生成器 (Default Swap Script Builder)。
 * 拆分自 cdp_default_swap.mjs 以严守单文件 < 20 KB 门禁。
 */

export function sanitizeProfileForClient(profile) {
  if (!profile || typeof profile !== 'object') return null;
  if (profile.mode === 'off') {
    return {
      mode: 'off',
      target: 'off',
      toolCount: 0,
      hasSubagentTool: false,
      hasDynamicOverlay: false,
      mountedMcpIds: [],
      mountedSkillIds: [],
      profileHash: 'off',
    };
  }
  const isOv = profile.mode === 'overlay_only';
  if (!isOv && !profile.customAgentSpec && !profile.orcPromptCustomization && !profile.singleMixinConfig) {
    return null;
  }
  return {
    mode: isOv ? 'overlay_only' : String(profile.mode || 'swap'),
    target: isOv ? '' : String(profile.target || ''),
    description: String(profile.description || ''),
    source: isOv ? 'overlay' : String(profile.source || 'managed'),
    toolCount: isOv ? 0 : Number(profile.toolCount || 0),
    hasSubagentTool: !isOv && Boolean(profile.hasSubagentTool),
    hasDynamicOverlay: Boolean(profile.hasDynamicOverlay),
    mountedMcpIds: Array.isArray(profile.mountedMcpIds) ? profile.mountedMcpIds.map(String) : [],
    mountedSkillIds: Array.isArray(profile.mountedSkillIds) ? profile.mountedSkillIds.map(String) : [],
    profileHash: String(profile.profileHash || ''),
    customAgentSpec: profile.customAgentSpec || null,
    singleMixinConfig: profile.singleMixinConfig || null,
    orcMixinConfig: profile.orcMixinConfig || null,
    discoveryConfig: profile.discoveryConfig || null,
    mcpToolConfig: profile.mcpToolConfig || null,
    ...(isOv ? { hintText: String(profile.hintText || '') } : {}),
    orcPromptCustomization: profile.orcPromptCustomization || null,
  };
}

export function sanitizeBundleForClient(input) {
  if (!input || typeof input !== 'object') return null;
  if ('globalDefault' in input || 'pendingNewConv' in input || 'byConv' in input) {
    const byConv = {};
    if (input.byConv && typeof input.byConv === 'object') {
      for (const [cid, prof] of Object.entries(input.byConv)) {
        const cleanId = String(cid || '').trim();
        const safeProf = sanitizeProfileForClient(prof);
        if (cleanId && safeProf) byConv[cleanId] = safeProf;
      }
    }
    return {
      version: String(input.version || '1.8.0'),
      globalDefault: sanitizeProfileForClient(input.globalDefault),
      pendingNewConv: sanitizeProfileForClient(input.pendingNewConv),
      byConv,
      bundleHash: String(input.bundleHash || ''),
    };
  }
  return sanitizeProfileForClient(input);
}

/**
 * 浏览器端自包含的 URL / HTTP / JSON / 载荷变形助手函数（经 .toString() 注入）。
 */
export function defaultSwapClientHelpers(w, svc) {
  const clone = (v) => {
    if (v === null || typeof v !== 'object') return v;
    try { if (typeof structuredClone === 'function') return structuredClone(v); } catch {}
    try { return JSON.parse(JSON.stringify(v)); } catch { return v; }
  };
  const normProf = (p) => {
    if (!p || typeof p !== 'object') return null;
    if (p.mode === 'off') return { mode: 'off', target: 'off', toolCount: 0, hasSubagentTool: false, hasDynamicOverlay: false, mountedMcpIds: [], mountedSkillIds: [], profileHash: 'off' };
    const isOv = p.mode === 'overlay_only';
    if (!isOv && !p.customAgentSpec && !p.orcPromptCustomization && !p.singleMixinConfig) return null;
    return {
      mode: isOv ? 'overlay_only' : String(p.mode || 'swap'),
      target: isOv ? '' : String(p.target || '').trim(),
      description: String(p.description || p.target || ''),
      source: isOv ? 'overlay' : String(p.source || 'managed'),
      toolCount: isOv ? 0 : Number(p.toolCount || 0),
      hasSubagentTool: !isOv && Boolean(p.hasSubagentTool),
      hasDynamicOverlay: Boolean(p.hasDynamicOverlay),
      mountedMcpIds: Array.isArray(p.mountedMcpIds) ? p.mountedMcpIds.map(String) : [],
      mountedSkillIds: Array.isArray(p.mountedSkillIds) ? p.mountedSkillIds.map(String) : [],
      profileHash: String(p.profileHash || ''),
      customAgentSpec: p.customAgentSpec ? clone(p.customAgentSpec) : null,
      singleMixinConfig: p.singleMixinConfig ? clone(p.singleMixinConfig) : null,
      orcMixinConfig: p.orcMixinConfig ? clone(p.orcMixinConfig) : null,
      discoveryConfig: p.discoveryConfig ? clone(p.discoveryConfig) : null,
      mcpToolConfig: p.mcpToolConfig ? clone(p.mcpToolConfig) : null,
      hintText: isOv ? String(p.hintText || '') : '',
      orcPromptCustomization: p.orcPromptCustomization ? clone(p.orcPromptCustomization) : null,
    };
  };
  const normBundle = (raw) => {
    if (!raw || typeof raw !== 'object') return { globalDefault: null, pendingNewConv: null, byConv: {}, bundleHash: '' };
    if ('globalDefault' in raw || 'pendingNewConv' in raw || 'byConv' in raw) {
      const byConv = {};
      if (raw.byConv && typeof raw.byConv === 'object') {
        for (const [k, v] of Object.entries(raw.byConv)) { const np = normProf(v); if (String(k || '').trim() && np) byConv[String(k).trim()] = np; }
      }
      return { globalDefault: normProf(raw.globalDefault), pendingNewConv: normProf(raw.pendingNewConv), byConv, bundleHash: String(raw.bundleHash || '') };
    }
    const s = normProf(raw);
    return { globalDefault: s, pendingNewConv: null, byConv: {}, bundleHash: s?.profileHash || '' };
  };
  const parseUrl = (u) => { try { return new URL(String(u || ''), w.location?.href || 'http://127.0.0.1/'); } catch { return null; } };
  const isConnectWs = (url) => {
    const u = parseUrl(url);
    if (!u || !/\/connect-websocket(?:\/|$)/.test(u.pathname)) return false;
    return !w.location?.host || ((u.protocol === 'ws:' || u.protocol === 'wss:') && u.host === w.location.host);
  };
  const getMethod = (url) => {
    const u = parseUrl(url); if (!u || (w.location?.origin && w.location.origin !== 'null' && u.origin !== w.location.origin)) return '';
    const i = u.pathname.indexOf(svc); return i === -1 ? '' : u.pathname.slice(i + svc.length).split('/')[0] || '';
  };
  const getWsMethod = (msg) => {
    if (!msg || typeof msg !== 'object') return '';
    if (typeof msg.procedure === 'string') {
      return (!msg.type || msg.type === 'start') && msg.procedure.startsWith(svc) ? msg.procedure.slice(svc.length).split('/')[0] || '' : '';
    }
    const r = String(msg.method || msg.serviceMethod || '');
    const c = r && !r.startsWith('/') ? `/${r}` : r;
    return c.startsWith(svc) ? c.slice(svc.length).split('/')[0] || '' : '';
  };
  const getHdr = (h, name) => {
    const t = name.toLowerCase(); if (!h) return '';
    if (typeof h.get === 'function') return String(h.get(name) || h.get(t) || '');
    if (Array.isArray(h)) { const hit = h.find((p) => Array.isArray(p) && String(p[0] || '').toLowerCase() === t); return hit ? String(hit[1] || '') : ''; }
    if (typeof h === 'object') { const k = Object.keys(h).find((x) => x.toLowerCase() === t); return k ? String(h[k] || '') : ''; }
    return '';
  };
  const isJsonReq = (input, init) => {
    const ct = getHdr(init?.headers, 'content-type') || (typeof input === 'object' ? getHdr(input?.headers, 'content-type') : '');
    if (!ct) return true;
    const low = ct.toLowerCase();
    return !low.includes('connect+proto') && !low.includes('grpc') && !low.includes('protobuf') && (low.includes('application/json') || low.includes('+json'));
  };
  const readBody = async (input, init) => {
    const b = init && typeof init === 'object' && 'body' in init && init.body != null ? init.body : input?.body;
    if (typeof b === 'string') return { kind: 'string', text: b };
    if (b instanceof ArrayBuffer) return { kind: 'buffer', text: new TextDecoder().decode(b) };
    if (b && ArrayBuffer.isView(b)) return { kind: 'view', text: new TextDecoder().decode(new Uint8Array(b.buffer, b.byteOffset, b.byteLength)) };
    if (typeof Request === 'function' && input instanceof Request) {
      try { return { kind: 'request', text: await input.clone().text() }; } catch { return { kind: 'request', text: '' }; }
    }
    return { kind: 'none', text: '' };
  };
  const rebuildReq = (input, init, kind, text) => {
    const headers = new Headers((typeof Request === 'function' && input instanceof Request ? input.headers : undefined) || {});
    if (init?.headers) new Headers(init.headers).forEach((v, k) => headers.set(k, v));
    headers.delete('content-length'); if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    const body = kind === 'buffer' ? new TextEncoder().encode(text).buffer : kind === 'view' ? new TextEncoder().encode(text) : text;
    if (kind === 'request' && typeof Request === 'function' && input instanceof Request) {
      return { input: new Request(input, { ...(init && typeof init === 'object' ? init : {}), headers, body }), init: undefined };
    }
    return { input, init: { ...(init && typeof init === 'object' ? init : {}), headers, body } };
  };
  const hasScript = (p) => Boolean(p && (p.agentScriptItem || p.agentScript || p.selectedAgentScript));
  const MAINLINE_TYPES = new Set([0, '', 'CORTEX_TRAJECTORY_TYPE_UNSPECIFIED', 'CORTEX_TRAJECTORY_TYPE_USER_MAINLINE', 'CORTEX_TRAJECTORY_TYPE_CASCADE', 'CORTEX_TRAJECTORY_TYPE_INTERACTIVE_CASCADE']);
  const isNonMainlineStart = (p) => {
    if (!p || typeof p !== 'object') return false;
    if (hasScript(p) || p.parentConversationId || p.parentId || p.parentTrajectoryId || p.sideQuestion || p.baseTrajectoryIdentifier || p.subagentDescriptor || p.agentPath || p.activeProfile) return true;
    const tt = p.trajectoryType;
    return tt !== undefined && tt !== null && !MAINLINE_TYPES.has(tt);
  };
  const ensureP = (o) => {
    if (!o.cascadeConfig || typeof o.cascadeConfig !== 'object') o.cascadeConfig = {};
    if (!o.cascadeConfig.plannerConfig || typeof o.cascadeConfig.plannerConfig !== 'object') o.cascadeConfig.plannerConfig = {};
    return o.cascadeConfig.plannerConfig;
  };
  const withPromptCust = (p, orc) => {
    if (!orc) return clone(p || {});
    const n = clone(p || {});
    ensureP(n).promptSectionCustomizationConfig = clone(orc);
    return n;
  };
  const applyMixin = (payload, mixin, pol, strip) => {
    const n = clone(payload || {});
    if (strip) delete n.customAgentSpec;
    else if (n.customAgentSpec && typeof n.customAgentSpec === 'object' && 'customAgent' in n.customAgentSpec) delete n.customAgentSpec.customAgent;
    const pc = ensureP(n);
    if (mixin) pc.declarativeMixinConfig = clone(mixin);
    if (pol.discoveryConfig) pc.customizationDiscoveryConfig = clone(pol.discoveryConfig);
    if (pol.mcpToolConfig) pc.toolConfig = { ...(pc.toolConfig && typeof pc.toolConfig === 'object' ? pc.toolConfig : {}), mcp: clone(pol.mcpToolConfig) };
    return n;
  };
  const applyOverlay = (payload, pol, strip) => {
    const n = applyMixin(payload, null, pol, strip);
    if (pol.hintText) {
      const pc = ensureP(n);
      const prevC = pc.promptSectionCustomizationConfig && typeof pc.promptSectionCustomizationConfig === 'object' ? pc.promptSectionCustomizationConfig : {};
      const prevAdd = Array.isArray(prevC.addPromptSections) ? prevC.addPromptSections : [];
      pc.promptSectionCustomizationConfig = { ...prevC, addPromptSections: [...prevAdd, { promptSection: { title: 'Available Mounts', content: pol.hintText } }] };
    }
    return n;
  };
  const loadSwappedStorage = (key, max, swappedSet, baseHashMap) => {
    try {
      const arr = JSON.parse(w.sessionStorage?.getItem(key) || '[]');
      if (!Array.isArray(arr)) return;
      for (const item of arr.slice(-max)) {
        if (Array.isArray(item)) {
          const id = String(item[0] || '').trim();
          const h = String(item[1] || '').trim();
          if (id) { swappedSet.add(id); if (h) baseHashMap.set(id, h); }
        } else {
          const id = String(item || '').trim();
          if (id) swappedSet.add(id);
        }
      }
    } catch {}
  };
  const saveSwappedStorage = (key, max, swappedSet, baseHashMap) => {
    try {
      const pairs = Array.from(swappedSet).slice(-max).map((id) => [id, baseHashMap.get(id) || '']);
      w.sessionStorage?.setItem(key, JSON.stringify(pairs));
    } catch {}
  };
  return {
    clone, normBundle, isConnectWs, getMethod, getWsMethod, isJsonReq, readBody, rebuildReq,
    hasScript, isNonMainlineStart, ensureP, withPromptCust, applyMixin, applyOverlay,
    loadSwappedStorage, saveSwappedStorage,
  };
}

export function buildClientDefaultSwapScript(installerFn, profileOrBundle = null) {
  const safe = sanitizeBundleForClient(profileOrBundle);
  return `(${installerFn.toString()})(globalThis, ${JSON.stringify(safe)}, ${defaultSwapClientHelpers.toString()})`;
}
