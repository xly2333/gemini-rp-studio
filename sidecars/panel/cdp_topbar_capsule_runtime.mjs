/**
 * RP Studio 顶栏胶囊客户端实时路由监听与双阶段拉取工厂 (cdp_topbar_capsule_runtime.mjs)。
 * 拆分自 cdp_topbar_capsule.mjs 以严守单文件 < 20 KB 门禁。
 * 注意：capsuleRuntimeFactory 会通过 .toString() 注入浏览器，严禁引用模块外部词法变量。
 */

export function capsuleRuntimeFactory(w, doc, deps) {
  const {
    extractCid,
    getCfg,
    setCfg,
    normCfg,
    isRetired,
    isOpen,
    isTipVisible,
    renderCapText,
    positionTip,
    syncIframe,
  } = deps;

  let activeRouteCid = extractCid();
  let fetchSeq = 0;
  let activeAbort = null;
  let radarRefreshTimer = null;
  let routeRafId = 0;
  let routeMicroPending = false;
  let origPush = null;
  let origReplace = null;
  let wrappedPush = null;
  let wrappedReplace = null;

  const applyDisplayPatch = (patch) => {
    if (!patch || typeof patch !== 'object') return;
    const cur = getCfg();
    setCfg(
      normCfg({
        ...cur,
        ...patch,
        bridgeOrigin: cur.bridgeOrigin,
        bridgeToken: cur.bridgeToken,
      })
    );
    renderCapText();
    if (isTipVisible()) positionTip();
  };

  const cancelPendingPull = () => {
    if (radarRefreshTimer) {
      clearTimeout(radarRefreshTimer);
      radarRefreshTimer = null;
    }
    if (activeAbort) {
      try { activeAbort.abort(); } catch {}
      activeAbort = null;
    }
  };

  const pullCapsule = async (targetCid, { refreshRadar = false, keepSeq = 0 } = {}) => {
    const cur = getCfg();
    if (isRetired() || !cur.bridgeOrigin || !cur.bridgeToken || typeof w.fetch !== 'function') {
      return false;
    }
    const wantCid = String(targetCid || '').trim();
    let mySeq = keepSeq;
    if (!refreshRadar) {
      fetchSeq += 1;
      mySeq = fetchSeq;
      cancelPendingPull();
    } else if (!mySeq) {
      mySeq = fetchSeq;
    }
    const ctrl = typeof w.AbortController === 'function' ? new w.AbortController() : null;
    if (ctrl && !refreshRadar) activeAbort = ctrl;
    try {
      const payload = refreshRadar
        ? { conversationId: wantCid, refreshRadar: true }
        : { conversationId: wantCid };
      const res = await w.fetch(`${cur.bridgeOrigin.replace(/\/+$/, '')}/api/capsule`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sidecar-Token': cur.bridgeToken },
        body: JSON.stringify(payload),
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      if (!res || !res.ok) return false;
      const data = await res.json();
      if (isRetired() || mySeq !== fetchSeq || extractCid().toLowerCase() !== wantCid.toLowerCase()) {
        return false;
      }
      if (data && data.ok && data.capsule) applyDisplayPatch(data.capsule);
      if (!refreshRadar && data?.radarStale && wantCid) {
        if (radarRefreshTimer) clearTimeout(radarRefreshTimer);
        radarRefreshTimer = setTimeout(() => {
          radarRefreshTimer = null;
          if (!isRetired() && mySeq === fetchSeq && extractCid().toLowerCase() === wantCid.toLowerCase()) {
            void pullCapsule(wantCid, { refreshRadar: true, keepSeq: mySeq });
          }
        }, 80);
      }
      return true;
    } catch {
      return false;
    } finally {
      if (ctrl && activeAbort === ctrl) activeAbort = null;
    }
  };

  const checkRouteChange = () => {
    if (isRetired()) return;
    const nextCid = extractCid();
    if (nextCid === activeRouteCid) return;
    activeRouteCid = nextCid;
    void pullCapsule(nextCid);
    if (isOpen()) syncIframe(true);
  };

  const scheduleRouteCheck = (immediate = false) => {
    if (isRetired()) return;
    if (immediate) {
      if (routeMicroPending) return;
      routeMicroPending = true;
      const run = () => {
        routeMicroPending = false;
        checkRouteChange();
      };
      if (typeof w.queueMicrotask === 'function') w.queueMicrotask(run);
      else if (typeof queueMicrotask === 'function') queueMicrotask(run);
      else setTimeout(run, 0);
      return;
    }
    if (routeRafId) return;
    if (typeof w.requestAnimationFrame === 'function') {
      routeRafId = w.requestAnimationFrame(() => {
        routeRafId = 0;
        checkRouteChange();
      });
    } else {
      routeRafId = setTimeout(() => {
        routeRafId = 0;
        checkRouteChange();
      }, 16);
    }
  };

  const onRouteImmediate = () => scheduleRouteCheck(true);
  const onRouteSoon = () => scheduleRouteCheck(false);

  const attach = () => {
    doc.addEventListener('focusin', onRouteSoon);
    doc.addEventListener('visibilitychange', onRouteSoon);
    w.addEventListener('popstate', onRouteImmediate);
    w.addEventListener('hashchange', onRouteImmediate);
    w.addEventListener('focus', onRouteSoon);
    try {
      const hist = w.history;
      if (hist && typeof hist.pushState === 'function') {
        origPush = hist.pushState;
        wrappedPush = function (...args) {
          const out = origPush.apply(this, args);
          if (!isRetired()) scheduleRouteCheck(true);
          return out;
        };
        hist.pushState = wrappedPush;
      }
      if (hist && typeof hist.replaceState === 'function') {
        origReplace = hist.replaceState;
        wrappedReplace = function (...args) {
          const out = origReplace.apply(this, args);
          if (!isRetired()) scheduleRouteCheck(true);
          return out;
        };
        hist.replaceState = wrappedReplace;
      }
    } catch {}
  };

  const detach = () => {
    cancelPendingPull();
    if (routeRafId) {
      try {
        if (typeof w.cancelAnimationFrame === 'function') w.cancelAnimationFrame(routeRafId);
        else clearTimeout(routeRafId);
      } catch {}
      routeRafId = 0;
    }
    try {
      const hist = w.history;
      if (hist && wrappedPush && hist.pushState === wrappedPush && origPush) {
        hist.pushState = origPush;
      }
      if (hist && wrappedReplace && hist.replaceState === wrappedReplace && origReplace) {
        hist.replaceState = origReplace;
      }
    } catch {}
    try { doc.removeEventListener('focusin', onRouteSoon); } catch {}
    try { doc.removeEventListener('visibilitychange', onRouteSoon); } catch {}
    try { w.removeEventListener('popstate', onRouteImmediate); } catch {}
    try { w.removeEventListener('hashchange', onRouteImmediate); } catch {}
    try { w.removeEventListener('focus', onRouteSoon); } catch {}
  };

  return {
    getActiveRouteCid: () => activeRouteCid,
    setActiveRouteCid: (cid) => { activeRouteCid = String(cid || '').trim(); },
    pullCapsule,
    scheduleRouteCheck,
    attach,
    detach,
  };
}
