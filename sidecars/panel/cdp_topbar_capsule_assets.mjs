/**
 * RP Studio 顶栏极简胶囊与悬停精简卡片的样式与配置构建模块 (cdp_topbar_capsule_assets.mjs)。
 * 拆分自 cdp_topbar_capsule.mjs 与 main.mjs 以严守单文件 < 20 KB 门禁。
 */

export const CAPSULE_STYLE_TEXT = `
  :host { -webkit-app-region:no-drag;app-region:no-drag;pointer-events:auto;--rp-fg:#e5e7eb;--rp-mut:#94a3b8;--rp-sep:rgba(255,255,255,0.18);--rp-hov:rgba(255,255,255,0.08);--rp-kern:#38bdf8;--rp-lite:#60a5fa;--rp-full:#c084fc;--rp-warn:#fbbf24;--rp-dng:#f87171; }
  :host([data-theme="light"]) { --rp-fg:#111827;--rp-mut:#64748b;--rp-sep:rgba(15,23,42,0.16);--rp-hov:rgba(15,23,42,0.06);--rp-kern:#0284c7;--rp-lite:#2563eb;--rp-full:#9333ea;--rp-warn:#b45309;--rp-dng:#dc2626; }
  button { -webkit-app-region:no-drag;app-region:no-drag;pointer-events:auto;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 8px;margin:0;border:0;border-radius:999px;background:transparent;color:var(--rp-fg);font:450 12px/18px "Google Sans Flex","Google Sans",system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;letter-spacing:0.015em;-webkit-font-smoothing:antialiased;cursor:pointer;white-space:nowrap;transition:background .14s; }
  button:hover { background:var(--rp-hov); }
  button.is-open { background:rgba(79,140,255,0.16); }
  .dot { width:7px;height:7px;border-radius:50%;background:#10b981;flex-shrink:0; }
  .dot[data-mode="rp_lite"] { background:#3b82f6; }
  .dot[data-mode="rp_full"] { background:#a855f7; }
  .seg-mode { color:var(--rp-fg);font-weight:500; }
  .seg-mode[data-mode="rp_lite"] { color:var(--rp-lite); }
  .seg-mode[data-mode="rp_full"] { color:var(--rp-full); }
  .sep { width:1px;height:11px;background:var(--rp-sep);flex-shrink:0; }
  .seg-kernel { color:var(--rp-kern);font-weight:500; }
  .seg-kernel[data-default="1"] { color:var(--rp-mut);font-weight:450; }
  .seg-spacer { color:var(--rp-mut); }
  .seg-mount { color:var(--rp-kern); }
  .seg-alert { color:var(--rp-warn);font-weight:600; }
  .seg-alert[data-level="danger"], .seg-alert[data-level="sonar"] { color:var(--rp-dng); }
`;

export const PORTAL_STYLE_TEXT = `
  :host { position:fixed;inset:0;width:0;height:0;overflow:visible;pointer-events:none;z-index:2147483000;-webkit-app-region:no-drag;app-region:no-drag;--p-bg:#111215;--p-hdr:#191b20;--p-bd:#2c303a;--p-fg:#eceef2;--p-mut:#9499a6;--p-hov:rgba(255,255,255,0.08);--p-warn:#fcd34d;--p-warn-bg:#282112;--p-warn-bd:#b45309;--p-dng:#f87171;--p-dng-bg:rgba(248,113,113,0.12);--p-dng-bd:#dc2626; }
  :host([data-theme="light"]) { --p-bg:#f7f7f8;--p-hdr:#ffffff;--p-bd:#dedfe5;--p-fg:#18191c;--p-mut:#5f6470;--p-hov:rgba(15,23,42,0.06);--p-warn:#92400e;--p-warn-bg:#fffbeb;--p-warn-bd:#f59e0b;--p-dng:#dc2626;--p-dng-bg:rgba(220,38,38,0.08);--p-dng-bd:#dc2626; }
  .tip { pointer-events:none;-webkit-app-region:no-drag;app-region:no-drag;box-sizing:border-box;display:none;flex-direction:column;gap:6px;position:fixed;top:45px;left:auto;right:auto;width:228px;max-width:calc(100vw - 24px);padding:10px 12px;z-index:2147483001;border-radius:8px;border:1px solid var(--p-bd);background:var(--p-hdr);color:var(--p-fg);box-shadow:0 8px 24px rgba(0,0,0,0.28);font:400 12px/1.4 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; }
  .tip-row { display:flex;align-items:center;justify-content:space-between;gap:12px; }
  .tip-k { color:var(--p-mut);white-space:nowrap;font-size:12px; }
  .tip-v { color:var(--p-fg);font-weight:500;font-size:12px;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:152px; }
  .tip-alert { display:none;margin-top:2px;padding:4px 8px;border-radius:4px;font-size:12px;background:var(--p-warn-bg);color:var(--p-warn);border:1px solid var(--p-warn-bd);overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
  .tip-alert[data-level="danger"], .tip-alert[data-level="sonar"] { background:var(--p-dng-bg);color:var(--p-dng);border-color:var(--p-dng-bd); }
  .panel { pointer-events:auto;-webkit-app-region:no-drag;app-region:no-drag;box-sizing:border-box;display:none;flex-direction:column;position:fixed;top:45px;left:auto;right:auto;width:460px;max-width:calc(100vw - 24px);height:min(82vh,780px);z-index:2147483000;border-radius:10px;border:1px solid var(--p-bd);background:var(--p-bg);box-shadow:0 12px 36px rgba(0,0,0,0.34);overflow:hidden; }
  .panel.is-wide { width:760px; }
  .hdr { -webkit-app-region:no-drag;app-region:no-drag;display:flex;align-items:center;justify-content:space-between;gap:8px;height:36px;padding:0 12px;background:var(--p-hdr);border-bottom:1px solid var(--p-bd);color:var(--p-fg);font:600 13px/1 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;user-select:none; }
  .hdr-left { display:flex;align-items:center;gap:7px;min-width:0; }
  .hdr-dot { width:7px;height:7px;border-radius:50%;background:#10b981;flex-shrink:0; }
  .hdr-dot[data-mode="rp_lite"] { background:#3b82f6; }
  .hdr-dot[data-mode="rp_full"] { background:#a855f7; }
  .hdr-actions { display:flex;align-items:center;gap:4px; }
  .icon-btn { -webkit-app-region:no-drag;app-region:no-drag;display:inline-flex;align-items:center;justify-content:center;height:24px;padding:0 8px;border-radius:6px;border:1px solid transparent;background:transparent;color:var(--p-mut);font:500 12px/1 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;cursor:pointer;white-space:nowrap; }
  .icon-btn:hover { background:var(--p-hov);color:var(--p-fg); }
  iframe { -webkit-app-region:no-drag;app-region:no-drag;flex:1;width:100%;border:0;background:var(--p-bg); }
`;

import { capsuleRuntimeFactory } from './cdp_topbar_capsule_runtime.mjs';

export const DEFAULT_CAPSULE_ASSETS = {
  capCss: CAPSULE_STYLE_TEXT,
  portalCss: PORTAL_STYLE_TEXT,
};

export function sanitizeCapsuleConfig(config = null) {
  if (!config || typeof config !== 'object') return null;
  const mcpCount = Math.max(0, Number(config.mcpCount || 0));
  const skillCount = Math.max(0, Number(config.skillCount || 0));
  const rawMountCount = Number(config.mountCount);
  const mountCount = Number.isFinite(rawMountCount) && rawMountCount >= 0
    ? Math.floor(rawMountCount)
    : mcpCount + skillCount;
  const rawSpacer = Number(config.spacerMode || 0);
  const spacerMode = Number.isFinite(rawSpacer) ? Math.max(0, Math.min(3, Math.floor(rawSpacer))) : 0;
  const out = {
    bridgeOrigin: String(config.bridgeOrigin || ''),
    bridgeToken: String(config.bridgeToken || ''),
    profile: String(config.profile || 'tech'),
    spacerMode,
    kernel: String(config.kernel || ''),
    mcpCount,
    skillCount,
    mountCount,
    radarLevel: String(config.radarLevel || 'idle'),
    radarSignal: String(config.radarSignal || '').slice(0, 40),
    radarLabel: String(config.radarLabel || '').slice(0, 60),
  };
  if (typeof config.convId === 'string') {
    out.convId = config.convId.trim();
  }
  return out;
}

export function buildCapsuleRuntimeConfig({
  convId = '',
  explicitConv = false,
  includeBridge = true,
  floatingBridge,
  loadState,
  getDefaultConvId,
  loadEffectiveState,
  getEffectiveConvMount = null,
  buildPublicMountsSnapshot = null,
  radarEngine,
}) {
  const gState = loadState();
  const targetConv = explicitConv
    ? String(convId || '').trim()
    : String(convId || '').trim() || getDefaultConvId();
  const eff = loadEffectiveState(targetConv);
  const safeGlobal = String(gState.defaultAgentSwapTarget || '').trim();
  let kernel = safeGlobal;
  let mcpCount = 0;
  let skillCount = 0;
  if (typeof getEffectiveConvMount === 'function') {
    const conv = getEffectiveConvMount(targetConv) || {};
    kernel = conv.kernel === 'off' ? 'off' : conv.kernel || safeGlobal || '';
    mcpCount = Array.isArray(conv.mcpIds) ? conv.mcpIds.length : 0;
    skillCount = Array.isArray(conv.skillIds) ? conv.skillIds.length : 0;
  } else if (typeof buildPublicMountsSnapshot === 'function') {
    const mounts = buildPublicMountsSnapshot(targetConv, gState.defaultAgentSwapTarget);
    kernel = mounts.effectiveKernel || safeGlobal || '';
    mcpCount = mounts.mountedMcpIds?.length || 0;
    skillCount = mounts.mountedSkillIds?.length || 0;
  }
  const radar = targetConv ? radarEngine?.getSnapshot?.(targetConv) || null : null;
  const cfg = sanitizeCapsuleConfig({
    convId: targetConv,
    bridgeOrigin: includeBridge ? floatingBridge?.getInfo?.()?.origin || '' : '',
    bridgeToken: includeBridge ? floatingBridge?.getInfo?.()?.token || '' : '',
    profile: eff.profile || 'tech',
    spacerMode: eff.spacerMode || 0,
    kernel,
    mcpCount,
    skillCount,
    mountCount: mcpCount + skillCount,
    radarLevel: radar?.level || 'idle',
    radarSignal: radar?.signal || '',
    radarLabel: radar?.label || '',
  });
  if (!includeBridge && cfg) {
    delete cfg.bridgeOrigin;
    delete cfg.bridgeToken;
  }
  return cfg;
}

export function capsuleLayoutHelpers(w, doc) {
  const validRect = (el) => {
    try {
      const r = el?.getBoundingClientRect?.();
      return r && r.width > 0 && r.height > 0 ? r : null;
    } catch { return null; }
  };
  const extractCid = () => {
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const isExtView = /[?&]extension(?:View|Variant)=/i.test(String(w.location?.search || ''));
    const m = String(w.location?.pathname || '').match(/^\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i);
    const pathId = m && uuidRe.test(m[1]) ? m[1] : '';
    if (!isExtView && pathId) return pathId;
    try {
      const views = doc.querySelectorAll?.('[data-testid="conversation-view"][data-cascade-id]') || [];
      const activeEl = doc.activeElement || null;
      const selectedRow = doc.querySelector?.('[data-testid^="conversation-row-"][data-selected="true"][data-cascade-id]');
      const selectedId = String(selectedRow?.getAttribute?.('data-cascade-id') || '').trim();
      const visibleIds = [];
      let focusedId = '';
      for (const el of views) {
        const cid = String(el?.getAttribute?.('data-cascade-id') || '').trim();
        if (!uuidRe.test(cid) || el?.hasAttribute?.('hidden')) continue;
        if (typeof el?.getBoundingClientRect === 'function') {
          const r = el.getBoundingClientRect();
          if (r && r.width <= 0 && r.height <= 0) continue;
        }
        visibleIds.push(cid);
        if (activeEl && el?.contains?.(activeEl)) focusedId = cid;
      }
      if (focusedId) return focusedId;
      if (selectedId && uuidRe.test(selectedId) && visibleIds.some((id) => id.toLowerCase() === selectedId.toLowerCase())) {
        return selectedId;
      }
      if (visibleIds.length > 0) return visibleIds[0];
    } catch {}
    return '';
  };
  const detectDark = () => {
    const cls = `${doc.body?.className || ''} ${doc.documentElement?.className || ''}`.toLowerCase();
    if (cls.includes('light')) return false;
    if (cls.includes('dark')) return true;
    try { return Boolean(w.matchMedia?.('(prefers-color-scheme: dark)').matches); } catch { return true; }
  };
  const buildFrameUrl = (bridgeOrigin, bridgeToken, cid) => {
    if (!bridgeOrigin || !bridgeToken) return '';
    try {
      const u = new URL(bridgeOrigin);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost' && u.hostname !== '[::1]') return '';
      u.pathname = '/';
      u.search = '';
      u.searchParams.set('token', bridgeToken);
      u.searchParams.set('floating', '1');
      if (cid) u.searchParams.set('conversationId', cid);
      return u.toString();
    } catch { return ''; }
  };
  const modeLabel = (profile) => (profile === 'rp_full' ? 'RP 完整' : profile === 'rp_lite' ? 'RP 轻度' : 'Tech 开发');
  const modeShort = (profile) => (profile === 'rp_full' ? 'RP 全' : profile === 'rp_lite' ? 'RP 轻' : 'Tech');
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
  const positionBox = (el, capEl, wantW, applyHeight = true) => {
    if (!el) return;
    const capRect = validRect(capEl);
    const vw = w.innerWidth || doc.documentElement?.clientWidth || 1280;
    const vh = w.innerHeight || doc.documentElement?.clientHeight || 800;
    const margin = 12;
    const top = capRect ? Math.max(42, Math.round(capRect.bottom + 6)) : 46;
    const maxH = Math.max(220, Math.min(780, Math.floor(vh - top - margin)));
    let safeRight = vw - margin;
    try {
      const rbs = doc.querySelectorAll?.(
        '[data-testid="aux-pane"], [data-testid="aux-sidebar"], aside[data-side="right"], .monaco-workbench .part.auxiliarybar'
      );
      for (const node of rbs || []) {
        const r = validRect(node);
        if (r && r.width > 80 && r.left > 160 && r.left < vw - 40 && (!capRect || capRect.right <= r.left + 8)) {
          safeRight = Math.min(safeRight, Math.round(r.left - 8));
        }
      }
    } catch {}
    let safeLeft = margin;
    try {
      for (const node of doc.querySelectorAll?.('div[role="navigation"]') || []) {
        const r = validRect(node);
        if (r && r.width > 0 && r.left <= 8 && r.right > 0 && r.right < vw - 280 && (!capRect || capRect.left >= r.right - 8)) {
          safeLeft = Math.max(safeLeft, Math.round(r.right + 8));
        }
      }
    } catch {}
    if (safeRight - safeLeft < (applyHeight ? 280 : 180)) {
      safeLeft = margin;
      safeRight = vw - margin;
    }
    const boxW = Math.max(applyHeight ? 260 : 180, Math.min(wantW, safeRight - safeLeft));
    const capCenter = capRect ? (capRect.left + capRect.right) / 2 : (safeLeft + safeRight) / 2;
    const desiredLeft = Math.round(capCenter - boxW / 2);
    const left = Math.max(safeLeft, Math.min(desiredLeft, safeRight - boxW));
    el.style.left = `${left}px`;
    el.style.right = 'auto';
    el.style.top = `${top}px`;
    el.style.width = `${boxW}px`;
    if (applyHeight) {
      el.style.height = `${maxH}px`;
      el.style.maxHeight = `${maxH}px`;
    } else {
      el.style.maxHeight = `${Math.max(120, Math.floor(vh - top - margin))}px`;
      el.style.overflowY = 'auto';
    }
  };
  const mountToTopbar = (capHost) => {
    const umCap = doc.getElementById('ag-usage-monitor-capsule');
    if (umCap && umCap.parentElement) {
      const umRect = validRect(umCap);
      const inTopbar = Boolean(umCap.closest?.('[data-testid="pane-titlebar-toolbar"], [class*="@container/titlebar"]'));
      if (inTopbar && umCap.getAttribute?.('data-dock') !== 'composer' && umRect && umRect.top < 80) {
        if (capHost.nextSibling !== umCap || capHost.parentElement !== umCap.parentElement) {
          umCap.parentElement.insertBefore(capHost, umCap);
        }
        return true;
      }
    }
    let bestBar = null;
    let bestW = -1;
    for (const bar of Array.from(doc.querySelectorAll?.('[data-testid="pane-titlebar-toolbar"]') || [])) {
      const r = validRect(bar);
      if (r && r.top < 80 && r.width > bestW) { bestW = r.width; bestBar = bar; }
    }
    if (bestBar) {
      if (capHost.parentElement !== bestBar || capHost !== bestBar.firstElementChild) {
        bestBar.insertBefore(capHost, bestBar.firstElementChild || null);
      }
      return true;
    }
    const anchor = doc.querySelector?.('[data-testid="titlebar-more-actions"]') || doc.querySelector?.('[data-testid="toggle-overview-panel"]');
    const titlebar = anchor?.closest?.('[class*="@container/titlebar"]');
    const group = anchor?.parentElement;
    if (titlebar && group && group.parentElement) {
      if (capHost.parentElement !== group.parentElement || capHost.nextSibling !== group) {
        group.parentElement.insertBefore(capHost, group);
      }
      return true;
    }
    return false;
  };
  return { validRect, positionBox, mountToTopbar, extractCid, detectDark, buildFrameUrl, modeLabel, modeShort, alertShort };
}

export function buildClientTopbarCapsuleScriptWithFn(coreFn, config = null) {
  const safe = sanitizeCapsuleConfig(config);
  return `(${coreFn.toString()})(globalThis, ${JSON.stringify(safe)}, ${JSON.stringify(DEFAULT_CAPSULE_ASSETS)}, ${capsuleLayoutHelpers.toString()}, ${capsuleRuntimeFactory.toString()})`;
}
