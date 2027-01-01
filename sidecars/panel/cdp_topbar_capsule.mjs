/**
 * Antigravity 主窗口顶栏无框状态条 + 悬停精简小卡片 + 侧边悬浮窗热挂载器 (cdp_topbar_capsule.mjs)。
 * 参照 usage-monitor 透明无框风格：色点 + 模式 | 内核 | 防断尾档位 | 热挂载数 | 雷达短告警；
 * 悬停防抖弹出精简信息卡片；点击立即展开完整版 RP Studio 侧边悬浮窗。
 * 注意：installTopbarCapsuleInWindowCore 通过 .toString() 注入浏览器，严禁引用模块外部词法变量。
 */

import {
  DEFAULT_CAPSULE_ASSETS,
  buildClientTopbarCapsuleScriptWithFn,
  capsuleLayoutHelpers,
} from './cdp_topbar_capsule_assets.mjs';

export const TOPBAR_CAPSULE_VERSION = '1.9.5-capsule.1';

function installTopbarCapsuleInWindowCore(win, initialConfig = null, assets = null, layoutFactory = null) {
  const VERSION = '1.9.5-capsule.1';
  const CAP_ID = 'rp-studio-topbar-capsule';
  const PORTAL_ID = 'rp-studio-floating-portal';
  const w = win && typeof win === 'object' ? win : typeof globalThis !== 'undefined' ? globalThis : null;
  if (!w) return { skipped: 'no_window' };
  const doc = w.document;
  if (!doc || !doc.body) return { skipped: 'no_document' };
  if (doc.documentElement?.dataset?.rpStudioPanel === 'true' || String(doc.title || '').trim() === 'RP Studio') {
    return { skipped: 'self_panel' };
  }

  const capCss = String(assets?.capCss || '');
  const portalCss = String(assets?.portalCss || '');
  if (typeof layoutFactory !== 'function') return { skipped: 'missing_layout' };
  const { positionBox, mountToTopbar } = layoutFactory(w, doc);
  const normCfg = (c) => {
    const mcpCount = Math.max(0, Number(c?.mcpCount || 0));
    const skillCount = Math.max(0, Number(c?.skillCount || 0));
    const rawMount = Number(c?.mountCount);
    const rawSpacer = Number(c?.spacerMode || 0);
    return {
      bridgeOrigin: String(c?.bridgeOrigin || '').trim(),
      bridgeToken: String(c?.bridgeToken || '').trim(),
      profile: String(c?.profile || 'tech').trim(),
      spacerMode: Number.isFinite(rawSpacer) ? Math.max(0, Math.min(3, Math.floor(rawSpacer))) : 0,
      kernel: String(c?.kernel || '').trim(),
      mcpCount,
      skillCount,
      mountCount: Number.isFinite(rawMount) && rawMount >= 0 ? Math.floor(rawMount) : mcpCount + skillCount,
      radarLevel: String(c?.radarLevel || 'idle').trim(),
      radarSignal: String(c?.radarSignal || '').trim().slice(0, 40),
      radarLabel: String(c?.radarLabel || '').trim().slice(0, 60),
    };
  };

  const prev = w.__rpStudioTopbarCapsule;
  if (prev && prev.version === VERSION && !prev.retired && typeof prev.update === 'function') {
    return { status: 'updated', version: VERSION, state: prev.update(initialConfig) };
  }
  if (prev && typeof prev.destroy === 'function') {
    try { prev.destroy(); } catch {}
  }

  let cfg = normCfg(initialConfig);
  let open = false;
  let wide = false;
  let tipVisible = false;
  let retired = false;
  let lastUrlCid = '';
  let reattachTimer = null;
  let hoverShowTimer = null;
  let hoverHideTimer = null;

  const extractCid = () => {
    const m = String(w.location?.pathname || '').match(/^\/c\/([0-9a-f-]{36})(?:\/|$)/i);
    if (m) return m[1];
    try {
      const v = doc.querySelector?.('[data-testid="conversation-view"][data-cascade-id]');
      return String(v?.getAttribute?.('data-cascade-id') || '').trim();
    } catch { return ''; }
  };
  const detectDark = () => {
    const cls = `${doc.body?.className || ''} ${doc.documentElement?.className || ''}`.toLowerCase();
    if (cls.includes('light')) return false;
    if (cls.includes('dark')) return true;
    try { return Boolean(w.matchMedia?.('(prefers-color-scheme: dark)').matches); } catch { return true; }
  };
  const buildFrameUrl = (cid) => {
    if (!cfg.bridgeOrigin || !cfg.bridgeToken) return '';
    try {
      const u = new URL(cfg.bridgeOrigin);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost' && u.hostname !== '[::1]') return '';
      u.pathname = '/';
      u.search = '';
      u.searchParams.set('token', cfg.bridgeToken);
      u.searchParams.set('floating', '1');
      if (cid) u.searchParams.set('conversationId', cid);
      return u.toString();
    } catch { return ''; }
  };
  const modeLabel = (profile) => {
    if (profile === 'rp_full') return 'RP 完整';
    if (profile === 'rp_lite') return 'RP 轻度';
    return 'Tech 开发';
  };
  const modeShort = (profile) => {
    if (profile === 'rp_full') return 'RP 全';
    if (profile === 'rp_lite') return 'RP 轻';
    return 'Tech';
  };
  const alertShort = (sig) => {
    if (sig === 'jailbreak_701') return '+701';
    if (sig === 'jailbreak_419') return '+419';
    if (sig === 'companion_55') return '+55';
    if (sig === 'sonar_triggered') return 'Sonar';
    if (sig === 'stream_cutoff') return '断尾';
    if (sig === 'hard_input_block') return '拦截';
    if (sig === 'thinking_quota_exhausted') return '思考满';
    return '告警';
  };

  let capHost = null;
  let capBtn = null;
  let dotEl = null;
  let modeEl = null;
  let kernelEl = null;
  let sepSpacerEl = null;
  let spacerEl = null;
  let sepMountEl = null;
  let mountEl = null;
  let sepAlertEl = null;
  let alertEl = null;
  let portalHost = null;
  let tipEl = null;
  let tipModeEl = null;
  let tipKernelEl = null;
  let tipMountEl = null;
  let tipAlertEl = null;
  let hdrDotEl = null;
  let panelEl = null;
  let wideBtn = null;
  let iframeEl = null;

  const applyThemeVars = () => {
    const theme = detectDark() ? 'dark' : 'light';
    for (const host of [capHost, portalHost]) {
      if (host) host.setAttribute('data-theme', theme);
    }
  };

  const renderTipContent = () => {
    if (!tipEl) return;
    if (tipModeEl) {
      tipModeEl.textContent = cfg.spacerMode > 0 ? `${modeLabel(cfg.profile)} · S${cfg.spacerMode}` : modeLabel(cfg.profile);
    }
    if (tipKernelEl) tipKernelEl.textContent = cfg.kernel && cfg.kernel !== 'off' ? cfg.kernel : '默认主代理';
    if (tipMountEl) {
      if (cfg.mcpCount > 0 || cfg.skillCount > 0) {
        tipMountEl.textContent = `MCP ${cfg.mcpCount} · 技能 ${cfg.skillCount}`;
      } else if (cfg.mountCount > 0) {
        tipMountEl.textContent = `已挂 ${cfg.mountCount} 项`;
      } else {
        tipMountEl.textContent = '无';
      }
    }
    if (tipAlertEl) {
      const showAlert = (cfg.radarLevel === 'warn' || cfg.radarLevel === 'danger' || cfg.radarLevel === 'sonar') && Boolean(cfg.radarLabel);
      if (showAlert) {
        tipAlertEl.dataset.level = cfg.radarLevel;
        tipAlertEl.textContent = cfg.radarLabel;
        tipAlertEl.style.display = 'block';
      } else {
        tipAlertEl.style.display = 'none';
      }
    }
  };

  const renderCapText = () => {
    if (!dotEl || !modeEl || !kernelEl || !capBtn) return;
    const prof = cfg.profile || 'tech';
    dotEl.dataset.mode = prof;
    if (hdrDotEl) hdrDotEl.dataset.mode = prof;
    modeEl.dataset.mode = prof;
    modeEl.textContent = modeShort(prof);
    const hasKern = Boolean(cfg.kernel && cfg.kernel !== 'off');
    kernelEl.textContent = hasKern ? cfg.kernel : '默认';
    kernelEl.dataset.default = hasKern ? '0' : '1';
    const showSpacer = cfg.spacerMode > 0;
    if (sepSpacerEl) sepSpacerEl.style.display = showSpacer ? 'inline-block' : 'none';
    if (spacerEl) {
      spacerEl.style.display = showSpacer ? 'inline' : 'none';
      spacerEl.textContent = showSpacer ? `S${cfg.spacerMode}` : '';
    }
    const showMount = cfg.mountCount > 0;
    if (sepMountEl) sepMountEl.style.display = showMount ? 'inline-block' : 'none';
    if (mountEl) {
      mountEl.style.display = showMount ? 'inline' : 'none';
      mountEl.textContent = showMount ? `+${cfg.mountCount} 挂` : '';
    }
    const showAlert = cfg.radarLevel === 'warn' || cfg.radarLevel === 'danger' || cfg.radarLevel === 'sonar';
    if (sepAlertEl) sepAlertEl.style.display = showAlert ? 'inline-block' : 'none';
    if (alertEl) {
      alertEl.style.display = showAlert ? 'inline' : 'none';
      alertEl.dataset.level = showAlert ? cfg.radarLevel : '';
      alertEl.textContent = showAlert ? alertShort(cfg.radarSignal) : '';
    }
    capBtn.setAttribute('aria-expanded', String(open));
    capBtn.classList.toggle('is-open', open);
    renderTipContent();
    applyThemeVars();
  };

  const positionPanel = () => positionBox(panelEl, capBtn || capHost, wide ? 760 : 460, true);
  const positionTip = () => positionBox(tipEl, capBtn || capHost, 228, false);

  const clearHoverTimers = () => {
    if (hoverShowTimer) { clearTimeout(hoverShowTimer); hoverShowTimer = null; }
    if (hoverHideTimer) { clearTimeout(hoverHideTimer); hoverHideTimer = null; }
  };
  const showTip = () => {
    if (retired || open || !tipEl) return;
    renderTipContent();
    applyThemeVars();
    tipVisible = true;
    tipEl.style.display = 'flex';
    positionTip();
  };
  const hideTip = (immediate = false) => {
    if (hoverShowTimer) { clearTimeout(hoverShowTimer); hoverShowTimer = null; }
    if (immediate) {
      if (hoverHideTimer) { clearTimeout(hoverHideTimer); hoverHideTimer = null; }
      tipVisible = false;
      if (tipEl) tipEl.style.display = 'none';
      return;
    }
    if (hoverHideTimer) return;
    hoverHideTimer = setTimeout(() => {
      hoverHideTimer = null;
      tipVisible = false;
      if (tipEl) tipEl.style.display = 'none';
    }, 120);
  };
  const scheduleShowTip = () => {
    if (retired || open) return;
    if (hoverHideTimer) { clearTimeout(hoverHideTimer); hoverHideTimer = null; }
    if (tipVisible || hoverShowTimer) return;
    hoverShowTimer = setTimeout(() => {
      hoverShowTimer = null;
      showTip();
    }, 140);
  };

  const syncIframe = (forceReload = false) => {
    if (!iframeEl || !open) return;
    const nextCid = extractCid();
    const url = buildFrameUrl(nextCid);
    if (!url) return;
    const originPrefix = `${cfg.bridgeOrigin.replace(/\/+$/, '')}/`;
    if (forceReload || !iframeEl.src || nextCid !== lastUrlCid || !iframeEl.src.startsWith(originPrefix)) {
      iframeEl.src = url;
      lastUrlCid = nextCid;
    }
  };

  const setOpen = (nextOpen) => {
    const want = Boolean(nextOpen);
    if (want) clearHoverTimers();
    if (want) hideTip(true);
    if (want && (!cfg.bridgeOrigin || !cfg.bridgeToken)) {
      const aux = doc.querySelector?.('[data-testid="toggle-aux-sidebar"]');
      if (aux && typeof aux.click === 'function') aux.click();
      return;
    }
    open = want;
    if (panelEl) {
      panelEl.style.display = open ? 'flex' : 'none';
      panelEl.classList.toggle('is-wide', wide);
      if (open) positionPanel();
    }
    if (wideBtn) wideBtn.textContent = wide ? '收窄' : '展宽';
    if (open) syncIframe(extractCid() !== lastUrlCid || !iframeEl?.src);
    renderCapText();
  };

  const createCapsule = () => {
    const old = doc.getElementById(CAP_ID);
    if (old) old.remove();

    capHost = doc.createElement('div');
    capHost.id = CAP_ID;
    capHost.style.cssText = 'display:inline-flex;align-items:center;margin-right:4px;flex-shrink:0;position:relative;z-index:2147482900;pointer-events:auto;-webkit-app-region:no-drag;app-region:no-drag;';
    const sr = capHost.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = capCss;
    capBtn = doc.createElement('button');
    capBtn.type = 'button';
    capBtn.setAttribute('aria-label', '打开 RP Studio 侧边悬浮窗');
    const mk = (cls) => { const s = doc.createElement('span'); s.className = cls; return s; };
    dotEl = mk('dot');
    modeEl = mk('seg-mode');
    const sepK = mk('sep');
    kernelEl = mk('seg-kernel');
    sepSpacerEl = mk('sep');
    spacerEl = mk('seg-spacer');
    sepMountEl = mk('sep');
    mountEl = mk('seg-mount');
    sepAlertEl = mk('sep');
    alertEl = mk('seg-alert');
    capBtn.append(dotEl, modeEl, sepK, kernelEl, sepSpacerEl, spacerEl, sepMountEl, mountEl, sepAlertEl, alertEl);
    capBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setOpen(!open);
    });
    capBtn.addEventListener('mouseenter', scheduleShowTip);
    capBtn.addEventListener('mouseleave', () => hideTip(false));
    capBtn.addEventListener('focus', scheduleShowTip);
    capBtn.addEventListener('blur', () => hideTip(true));
    sr.append(style, capBtn);
    renderCapText();
  };

  const makeTipRow = (label) => {
    const row = doc.createElement('div');
    row.className = 'tip-row';
    const k = doc.createElement('span');
    k.className = 'tip-k';
    k.textContent = label;
    const v = doc.createElement('span');
    v.className = 'tip-v';
    row.append(k, v);
    return { row, v };
  };

  const createPortal = () => {
    const old = doc.getElementById(PORTAL_ID);
    if (old) old.remove();

    portalHost = doc.createElement('div');
    portalHost.id = PORTAL_ID;
    portalHost.style.cssText = 'position:fixed;inset:0;width:0;height:0;overflow:visible;pointer-events:none;z-index:2147483000;-webkit-app-region:no-drag;app-region:no-drag;';
    const sr = portalHost.attachShadow({ mode: 'open' });
    const style = doc.createElement('style');
    style.textContent = portalCss;

    tipEl = doc.createElement('div');
    tipEl.className = 'tip';
    tipEl.setAttribute('role', 'tooltip');
    const rMode = makeTipRow('模式');
    const rKernel = makeTipRow('内核');
    const rMount = makeTipRow('挂载');
    tipModeEl = rMode.v;
    tipKernelEl = rKernel.v;
    tipMountEl = rMount.v;
    tipAlertEl = doc.createElement('div');
    tipAlertEl.className = 'tip-alert';
    tipEl.append(rMode.row, rKernel.row, rMount.row, tipAlertEl);

    panelEl = doc.createElement('div');
    panelEl.className = 'panel';
    const hdr = doc.createElement('div');
    hdr.className = 'hdr';
    const left = doc.createElement('div');
    left.className = 'hdr-left';
    hdrDotEl = doc.createElement('span');
    hdrDotEl.className = 'hdr-dot';
    const title = doc.createElement('span');
    title.textContent = 'RP Studio';
    left.append(hdrDotEl, title);
    const actions = doc.createElement('div');
    actions.className = 'hdr-actions';
    wideBtn = doc.createElement('button');
    wideBtn.type = 'button';
    wideBtn.className = 'icon-btn';
    wideBtn.textContent = '展宽';
    wideBtn.addEventListener('click', () => {
      wide = !wide;
      panelEl.classList.toggle('is-wide', wide);
      wideBtn.textContent = wide ? '收窄' : '展宽';
      positionPanel();
    });
    const reloadBtn = doc.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'icon-btn';
    reloadBtn.textContent = '刷新';
    reloadBtn.addEventListener('click', () => syncIframe(true));
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn';
    closeBtn.textContent = '关闭';
    closeBtn.addEventListener('click', () => setOpen(false));
    actions.append(wideBtn, reloadBtn, closeBtn);
    hdr.append(left, actions);
    iframeEl = doc.createElement('iframe');
    iframeEl.title = 'RP Studio Floating Panel';
    panelEl.append(hdr, iframeEl);

    sr.append(style, tipEl, panelEl);
    doc.body.appendChild(portalHost);
    if (open) {
      panelEl.style.display = 'flex';
      panelEl.classList.toggle('is-wide', wide);
      positionPanel();
      syncIframe(true);
    } else if (tipVisible) {
      tipEl.style.display = 'flex';
      positionTip();
    }
    renderTipContent();
    applyThemeVars();
  };

  const mountCapsule = () => {
    if (retired) return false;
    if (!capHost || !capHost.parentElement) createCapsule();
    return capHost ? mountToTopbar(capHost) : false;
  };

  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') {
      hideTip(true);
      if (open) setOpen(false);
    }
  };
  const onResize = () => {
    if (open) positionPanel();
    else if (tipVisible) positionTip();
  };
  const onPointerDownCapture = (ev) => {
    if (!open && !tipVisible) return;
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    const hitCap = capHost && (path.includes(capHost) || (ev.target && capHost.contains?.(ev.target)));
    const hitPortal = portalHost && (path.includes(portalHost) || (ev.target && portalHost.contains?.(ev.target)));
    if (!hitCap && !hitPortal) {
      hideTip(true);
      if (open) setOpen(false);
    }
  };

  doc.addEventListener('keydown', onKeyDown);
  doc.addEventListener('pointerdown', onPointerDownCapture, true);
  w.addEventListener('resize', onResize);

  const observer =
    typeof w.MutationObserver === 'function'
      ? new w.MutationObserver(() => {
          if (retired || reattachTimer) return;
          reattachTimer = setTimeout(() => {
            reattachTimer = null;
            if (!doc.getElementById(CAP_ID)) mountCapsule();
            if (!doc.getElementById(PORTAL_ID)) createPortal();
            if (open) {
              positionPanel();
              if (extractCid() !== lastUrlCid) syncIframe(true);
            } else if (tipVisible) {
              positionTip();
            }
          }, 120);
        })
      : null;
  try { observer?.observe(doc.body, { childList: true, subtree: true }); } catch {}

  createPortal();
  mountCapsule();

  const api = {
    version: VERSION,
    get retired() { return retired; },
    get open() { return open; },
    update(nextCfg) {
      cfg = normCfg(nextCfg);
      mountCapsule();
      renderCapText();
      if (open) {
        positionPanel();
        if (cfg.bridgeOrigin && cfg.bridgeToken) syncIframe(false);
      } else if (tipVisible) {
        positionTip();
      }
      return { mounted: Boolean(doc.getElementById(CAP_ID)), open, wide, tipVisible, profile: cfg.profile, kernel: cfg.kernel };
    },
    toggle(force) {
      setOpen(typeof force === 'boolean' ? force : !open);
      return open;
    },
    getStats() {
      return {
        version: VERSION,
        retired,
        mounted: Boolean(doc.getElementById(CAP_ID)),
        portalMounted: Boolean(doc.getElementById(PORTAL_ID)),
        open,
        wide,
        tipVisible,
        hasBridge: Boolean(cfg.bridgeOrigin && cfg.bridgeToken),
        profile: cfg.profile,
        kernel: cfg.kernel,
        mountCount: cfg.mountCount,
      };
    },
    destroy() {
      if (retired) return false;
      retired = true;
      clearHoverTimers();
      if (reattachTimer) { clearTimeout(reattachTimer); reattachTimer = null; }
      try { observer?.disconnect(); } catch {}
      try { doc.removeEventListener('keydown', onKeyDown); } catch {}
      try { doc.removeEventListener('pointerdown', onPointerDownCapture, true); } catch {}
      try { w.removeEventListener('resize', onResize); } catch {}
      try { capHost?.remove(); } catch {}
      try { portalHost?.remove(); } catch {}
      if (w.__rpStudioTopbarCapsule === api) delete w.__rpStudioTopbarCapsule;
      return true;
    },
  };
  w.__rpStudioTopbarCapsule = api;
  return { status: 'installed', version: VERSION, state: api.getStats() };
}

export function installTopbarCapsuleInWindow(win, initialConfig = null, assets = DEFAULT_CAPSULE_ASSETS, layoutFactory = capsuleLayoutHelpers) {
  return installTopbarCapsuleInWindowCore(win, initialConfig, assets, layoutFactory);
}

export function buildClientTopbarCapsuleScript(config = null) {
  return buildClientTopbarCapsuleScriptWithFn(installTopbarCapsuleInWindowCore, config);
}
