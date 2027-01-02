/**
 * 顶栏状态条实时查询控制器与 REST 路由模块 (capsule_api.mjs)。
 * 拆分自 main.mjs 以严守单文件 < 20 KB 门禁：
 * - 跟踪主窗口当前活跃会话 ID，供 radarTimer 精确扫描；
 * - 提供零扫盘快路径 buildConfig；
 * - 注册 POST /api/capsule，严格剥离 bridgeOrigin / bridgeToken，零凭据暴露。
 */

import { sanitizeConvId } from '../../scripts/core_state.mjs';
import { buildCapsuleRuntimeConfig } from './cdp_topbar_capsule_assets.mjs';

const RADAR_STALE_MS = 6000;

export function createCapsuleController({
  floatingBridge,
  loadState,
  getDefaultConvId,
  loadEffectiveState,
  getEffectiveConvMount = null,
  buildPublicMountsSnapshot = null,
  getRadarEngine = null,
  radarEngine = null,
  getCdpStatus = null,
} = {}) {
  let lastActiveConvId = '';

  const resolveRadar = () => (typeof getRadarEngine === 'function' ? getRadarEngine() : radarEngine);

  function observeTargetConv(convId = '') {
    lastActiveConvId = sanitizeConvId(convId, '');
  }

  function getActiveConvId() {
    return lastActiveConvId || (typeof getDefaultConvId === 'function' ? getDefaultConvId() : '');
  }

  function buildConfig(convId = '', { explicitConv = false, includeBridge = true } = {}) {
    const cleanConv = sanitizeConvId(convId, '');
    return buildCapsuleRuntimeConfig({
      convId: cleanConv,
      explicitConv,
      includeBridge,
      floatingBridge,
      loadState,
      getDefaultConvId,
      loadEffectiveState,
      getEffectiveConvMount,
      buildPublicMountsSnapshot,
      radarEngine: resolveRadar(),
    });
  }

  function registerRoutes(app, { isTrustedSidecarRequest, safeParseBody, jsonResponse }) {
    app.api(
      '/api/capsule',
      async (body, req) => {
        if (req?.__rpCapsuleAuthed !== true && !isTrustedSidecarRequest(req)) {
          return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
        }
        const parsed = safeParseBody(body);
        if (!parsed.ok) return parsed.response;
        const payload = parsed.payload && typeof parsed.payload === 'object' ? parsed.payload : {};
        const explicitConv = payload.conversationId !== undefined;
        const targetConv = explicitConv
          ? sanitizeConvId(payload.conversationId, '')
          : sanitizeConvId(typeof getDefaultConvId === 'function' ? getDefaultConvId() : '', '');
        if (explicitConv) {
          lastActiveConvId = targetConv;
        }
        const rEngine = resolveRadar();
        if (payload.refreshRadar === true && targetConv && rEngine?.refreshLive) {
          try {
            await rEngine.refreshLive(targetConv);
          } catch {}
        }
        const capsule = buildConfig(targetConv, { explicitConv: true, includeBridge: false });
        if (capsule && typeof capsule === 'object') {
          delete capsule.bridgeOrigin;
          delete capsule.bridgeToken;
        }
        let radarStale = false;
        if (
          payload.refreshRadar !== true &&
          targetConv &&
          getCdpStatus?.()?.portStatus === 'active' &&
          rEngine?.getSnapshot
        ) {
          const snap = rEngine.getSnapshot(targetConv);
          const updatedAt = Number(snap?.updatedAt || 0);
          radarStale = updatedAt === 0 || Date.now() - updatedAt > RADAR_STALE_MS;
        }
        return jsonResponse({ ok: true, capsule, radarStale });
      },
      'POST'
    );
  }

  function onTargetObserved({ origin = '', convId = '' } = {}) {
    if (origin && floatingBridge?.allowCapsuleOrigin) floatingBridge.allowCapsuleOrigin(origin);
    observeTargetConv(convId);
  }

  function startRadarTimer(intervalMs = 4000) {
    const t = setInterval(() => {
      const rEngine = resolveRadar();
      if (getCdpStatus?.()?.portStatus === 'active' && rEngine?.refreshLive) {
        void rEngine.refreshLive(getActiveConvId()).catch(() => {});
      }
    }, intervalMs);
    t.unref?.();
    return t;
  }

  return {
    observeTargetConv,
    onTargetObserved,
    getActiveConvId,
    buildConfig,
    registerRoutes,
    startRadarTimer,
  };
}
