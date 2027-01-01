import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Response, SidecarApp } from 'sidecar_sdk';
import {
  PROMPT_FILES,
  assemblePromptPayload,
  getStatePaths,
  isValidDelimiter,
  listAllPrompts,
  loadState,
  resetCustomPrompts,
  sanitizeConvId,
  saveCustomPrompt,
  validatePromptSyntax,
} from '../../scripts/core_state.mjs';
import {
  cloneSessionToNextNewChat,
  exportSessionPreset,
  getLoreEntry,
  importSessionPreset,
  resetConversationMemory,
  resolveActiveLoreText,
  saveLoreEntry,
} from '../../scripts/lore_and_presets.mjs';
import {
  VALID_SCOPE_MODES,
  collectActiveDelimiters,
  getScopeInfo,
  loadEffectiveState,
  saveEffectiveState,
  setScopeMode,
} from '../../scripts/session_scope.mjs';
import { getCachedLaunchableAgents, registerAgentRoutes } from './agent_api.mjs';
import { CdpCleanerDaemon } from './cdp_cleaner.mjs';
import { buildCapsuleRuntimeConfig } from './cdp_topbar_capsule_assets.mjs';
import { createFloatingBridge } from './floating_bridge.mjs';
import { buildPublicMountsSnapshot, buildSwapRuntimeBundle } from './mount_compiler.mjs';
import { registerMountRoutes } from './mount_api.mjs';
import {
  isTrustedSidecarRequest,
  parseBody,
  resolveRequestConvId as resolveConvCore,
} from './http_security.mjs';
import { RadarEngine, computeMitigationPlan } from './radar_engine.mjs';
import { getRadarKeyStatus, saveRadarApiKey } from './radar_secret.mjs';
import { runShortcutHelper } from './shortcut_helper.mjs';

const PANEL_DIR = path.dirname(fileURLToPath(import.meta.url));
const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
};

const app = new SidecarApp();
const bridgePages = new Map();
const bridgeApis = new Map();
const rawAppPage = app.page.bind(app);
const rawAppApi = app.api.bind(app);
app.page = (route, handler) => {
  bridgePages.set(route, handler);
  return rawAppPage(route, handler);
};
app.api = (route, handler, method = 'GET') => {
  bridgeApis.set(`${String(method || 'GET').toUpperCase()}:${route}`, handler);
  return rawAppApi(route, handler, method);
};
const floatingBridge = createFloatingBridge({ pages: bridgePages, apis: bridgeApis });

const cdpDaemon = new CdpCleanerDaemon({
  getState: () => loadState(),
  getExtraDelimiters: () => collectActiveDelimiters(),
  getDefaultSwapProfile: () => buildSwapRuntimeBundle(loadState().defaultAgentSwapTarget),
  getCapsuleConfig: (targetConvId = '') =>
    buildCapsuleRuntimeConfig({
      convId: targetConvId || getDefaultConvId(),
      floatingBridge,
      loadState,
      getDefaultConvId,
      loadEffectiveState,
      buildPublicMountsSnapshot,
      radarEngine,
    }),
  pollIntervalMs: 3000,
});
const radarEngine = new RadarEngine({
  onMitigated: async (nextState) => {
    await cdpDaemon.syncNow(
      nextState.delimiter,
      nextState.cdpCleanerEnabled,
      nextState.uiDecoratorEnabled,
      { agentBridgeEnabled: nextState.customAgentBridgeEnabled }
    );
  },
});

function readAsset(filename) {
  return readFileSync(path.join(PANEL_DIR, filename), 'utf8');
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    contentType: 'application/json; charset=utf-8',
    headers: NO_STORE_HEADERS,
  });
}

function safeParseBody(raw) {
  try {
    return { ok: true, payload: parseBody(raw) };
  } catch (err) {
    return {
      ok: false,
      response: jsonResponse(
        { ok: false, error: err?.message || '请求载荷解析失败' },
        err?.status === 413 ? 413 : 400
      ),
    };
  }
}

function getDefaultConvId() {
  return sanitizeConvId(app?.config?.conversationId, '');
}

function resolveRequestConvId(req, bodyObj = null) {
  return resolveConvCore(req, bodyObj, getDefaultConvId());
}

function buildStateSnapshot(convId = '', stateOverride = null) {
  const cleanConv = sanitizeConvId(convId, '');
  const state = stateOverride || loadEffectiveState(cleanConv);
  const scope = getScopeInfo(cleanConv);
  const lore = getLoreEntry(cleanConv);
  const loreText = resolveActiveLoreText(cleanConv, state, null, process.env, {
    forPreview: true,
  });
  const preview = assemblePromptPayload(state, {
    loreText,
    modelHint: scope.detectedModel || '',
  });
  const paths = getStatePaths();
  return {
    ok: true,
    scope,
    state,
    lore,
    preview: {
      systemText: preview.systemText,
      userAnchorText: preview.userAnchorText,
      fullPreviewText: preview.fullPreviewText,
      badgeText: preview.badgeText,
      activeModules: preview.activeModules,
      effectiveProse: preview.effectiveProse,
    },
    estimatedTokens: preview.estimatedTokens,
    cdp: cdpDaemon.getStatus(),
    radar: radarEngine.getSnapshot(cleanConv),
    radarKey: getRadarKeyStatus(),
    launchableAgents: getCachedLaunchableAgents(process.env),
    mounts: buildPublicMountsSnapshot(cleanConv, state.defaultAgentSwapTarget),
    dataDir: paths.dataDir,
    platform: process.platform,
  };
}

for (const [route, file, type] of [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/styles.css', 'styles.css', 'text/css; charset=utf-8'],
  ['/agent_studio.css', 'agent_studio.css', 'text/css; charset=utf-8'],
  ['/radar_ui.js', 'radar_ui.js', 'application/javascript; charset=utf-8'],
  ['/workbench_ui.js', 'workbench_ui.js', 'application/javascript; charset=utf-8'],
  ['/agent_inventory_ui.js', 'agent_inventory_ui.js', 'application/javascript; charset=utf-8'],
  ['/agent_form_ui.js', 'agent_form_ui.js', 'application/javascript; charset=utf-8'],
  ['/agent_studio_ui.js', 'agent_studio_ui.js', 'application/javascript; charset=utf-8'],
  ['/swap_ui.js', 'swap_ui.js', 'application/javascript; charset=utf-8'],
  ['/app.js', 'app.js', 'application/javascript; charset=utf-8'],
]) {
  app.page(route, () => new Response(readAsset(file), { contentType: type, headers: NO_STORE_HEADERS }));
}

app.api(
  '/api/state',
  async (data, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    let queryPayload = {};
    if (data && typeof data === 'object') {
      queryPayload = data;
    } else if (typeof data === 'string' && data.trim()) {
      const parsed = safeParseBody(data);
      queryPayload = parsed.ok ? parsed.payload : {};
    }
    const convId = resolveRequestConvId(req, queryPayload);
    const state = loadEffectiveState(convId);
    if (cdpDaemon.getStatus().portStatus === 'idle') {
      void cdpDaemon
        .syncNow(state.delimiter, state.cdpCleanerEnabled, state.uiDecoratorEnabled, {
          agentBridgeEnabled: state.customAgentBridgeEnabled,
        })
        .catch(() => {});
    }
    if (radarEngine.getSnapshot(convId).updatedAt === 0) {
      void radarEngine.refreshLive(convId).catch(() => {});
    }
    return jsonResponse(buildStateSnapshot(convId, state));
  },
  'GET'
);

app.api(
  '/api/state',
  async (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const parsed = safeParseBody(body);
    if (!parsed.ok) return parsed.response;
    try {
      const payload = parsed.payload;
      const convId = resolveRequestConvId(req, payload);
      const { conversationId: _ignoredConv, ...patch } = payload;
      if (patch.delimiter !== undefined && !isValidDelimiter(patch.delimiter)) {
        return jsonResponse(
          {
            ok: false,
            error: '分隔符须为 1–6 位纯标点符号（如 @@、%%、~~），不可包含空格、字母、数字或中文。',
          },
          400
        );
      }
      const prev = loadEffectiveState(convId);
      const next = saveEffectiveState(convId, patch);
      let synced = false;
      if (
        prev.profile !== next.profile ||
        prev.spacerMode !== next.spacerMode ||
        prev.delimiter !== next.delimiter ||
        prev.cdpCleanerEnabled !== next.cdpCleanerEnabled ||
        prev.uiDecoratorEnabled !== next.uiDecoratorEnabled ||
        prev.customAgentBridgeEnabled !== next.customAgentBridgeEnabled ||
        prev.defaultAgentSwapTarget !== next.defaultAgentSwapTarget
      ) {
        await cdpDaemon.syncNow(
          next.delimiter,
          next.cdpCleanerEnabled,
          next.uiDecoratorEnabled,
          { agentBridgeEnabled: next.customAgentBridgeEnabled }
        );
        synced = true;
      }
      return jsonResponse(buildStateSnapshot(convId, synced ? null : next));
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err?.message || '状态保存失败' },
        err?.status === 413 ? 413 : 400
      );
    }
  },
  'POST'
);

app.api(
  '/api/scope',
  async (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const parsed = safeParseBody(body);
    if (!parsed.ok) return parsed.response;
    try {
      const payload = parsed.payload;
      const convId = resolveRequestConvId(req, payload);
      const nextMode = String(payload.scopeMode || '').trim().toLowerCase();
      if (!VALID_SCOPE_MODES.includes(nextMode)) {
        return jsonResponse({ ok: false, error: '无效的作用域模式 (session|global)' }, 400);
      }
      const next = setScopeMode(nextMode, convId);
      await cdpDaemon.syncNow(next.delimiter, next.cdpCleanerEnabled, next.uiDecoratorEnabled, {
        agentBridgeEnabled: next.customAgentBridgeEnabled,
      });
      return jsonResponse(buildStateSnapshot(convId, null));
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err?.message || '作用域切换失败' },
        err?.status === 413 ? 413 : 400
      );
    }
  },
  'POST'
);

app.api(
  '/api/reanchor',
  (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const parsed = safeParseBody(body);
    if (!parsed.ok) return parsed.response;
    try {
      const convId = resolveRequestConvId(req, parsed.payload);
      const next = saveEffectiveState(convId, (curr) => ({
        ...curr,
        forceReanchorSeq: Number(curr.forceReanchorSeq || 0) + 1,
      }));
      return jsonResponse(buildStateSnapshot(convId, next));
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err?.message || '强制重锚失败' },
        err?.status === 413 ? 413 : 400
      );
    }
  },
  'POST'
);

app.api(
  '/api/prompts',
  (_data, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    return jsonResponse({ ok: true, files: PROMPT_FILES, prompts: listAllPrompts() });
  },
  'GET'
);

app.api(
  '/api/prompts',
  (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const parsed = safeParseBody(body);
    if (!parsed.ok) return parsed.response;
    try {
      const payload = parsed.payload;
      const convId = resolveRequestConvId(req, payload);
      const action = String(payload.action || 'save').toLowerCase();
      let validation = null;
      if (action === 'validate') {
        const catalog = listAllPrompts();
        const base = catalog[payload.filename]?.defaultContent || '';
        validation = validatePromptSyntax(payload.filename, payload.content, base);
        return jsonResponse({ ok: true, validation });
      }
      if (action === 'reset') {
        resetCustomPrompts(payload.filename || '');
      } else {
        const res = saveCustomPrompt(payload.filename, payload.content);
        validation = res.validation || null;
      }
      return jsonResponse({
        ok: true,
        files: PROMPT_FILES,
        prompts: listAllPrompts(),
        validation,
        snapshot: buildStateSnapshot(convId),
      });
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err?.message || '词库更新失败' },
        err?.status === 413 ? 413 : 400
      );
    }
  },
  'POST'
);

app.api(
  '/api/lore',
  (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const parsed = safeParseBody(body);
    if (!parsed.ok) return parsed.response;
    try {
      const payload = parsed.payload;
      const convId = resolveRequestConvId(req, payload);
      saveLoreEntry(convId, {
        text: payload.text,
        injectMode: payload.injectMode,
      });
      return jsonResponse(buildStateSnapshot(convId));
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err?.message || '设定便签保存失败' },
        err?.status === 413 ? 413 : 400
      );
    }
  },
  'POST'
);

app.api(
  '/api/preset',
  async (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const parsed = safeParseBody(body);
    if (!parsed.ok) return parsed.response;
    try {
      const payload = parsed.payload;
      const convId = resolveRequestConvId(req, payload);
      const action = String(payload.action || 'export').toLowerCase();
      if (action === 'export') {
        return jsonResponse({ ok: true, preset: exportSessionPreset(convId) });
      }
      if (action === 'clone_new_chat') {
        cloneSessionToNextNewChat(convId);
        return jsonResponse({
          ...buildStateSnapshot(convId),
          clonedToNewChat: true,
        });
      }
      if (action === 'reset_session') {
        const next = resetConversationMemory(convId, process.env, {
          clearLore: Boolean(payload.clearLore),
        });
        return jsonResponse(buildStateSnapshot(convId, next));
      }
      if (action === 'import') {
        const { state } = importSessionPreset(convId, payload.preset);
        await cdpDaemon.syncNow(
          state.delimiter,
          state.cdpCleanerEnabled,
          state.uiDecoratorEnabled,
          { agentBridgeEnabled: state.customAgentBridgeEnabled }
        );
        return jsonResponse(buildStateSnapshot(convId, null));
      }
      return jsonResponse({ ok: false, error: `未知的预设操作: ${action}` }, 400);
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err?.message || '预设操作失败' },
        err?.status === 413 ? 413 : 400
      );
    }
  },
  'POST'
);

app.api(
  '/api/cdp-sync',
  async (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const parsed = safeParseBody(body);
    if (!parsed.ok) return parsed.response;
    try {
      const convId = resolveRequestConvId(req, parsed.payload);
      const state = loadEffectiveState(convId);
      await cdpDaemon.syncNow(
        state.delimiter,
        state.cdpCleanerEnabled,
        state.uiDecoratorEnabled,
        { force: true, agentBridgeEnabled: state.customAgentBridgeEnabled, invalidateBridgeCache: true }
      );
      return jsonResponse(buildStateSnapshot(convId, null));
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err?.message || 'CDP 同步失败' },
        err?.status === 413 ? 413 : 400
      );
    }
  },
  'POST'
);

registerAgentRoutes(app, {
  isTrustedSidecarRequest,
  jsonResponse,
  parseBody,
  resolveRequestConvId,
  buildStateSnapshot,
  onAgentChanged: () => {
    const st = loadState();
    void cdpDaemon
      .syncNow(st.delimiter, st.cdpCleanerEnabled, st.uiDecoratorEnabled, {
        agentBridgeEnabled: st.customAgentBridgeEnabled,
        invalidateBridgeCache: true,
      })
      .catch(() => {});
  },
});

app.api(
  '/api/cdp-shortcut',
  async (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const parsed = safeParseBody(body);
    if (!parsed.ok) return parsed.response;
    try {
      const payload = parsed.payload;
      const mode = ['enable', 'undo', 'status'].includes(payload.mode) ? payload.mode : 'status';
      const result = await runShortcutHelper(mode);
      return jsonResponse({ ok: true, result });
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '快捷方式操作失败' }, 500);
    }
  },
  'POST'
);

app.api(
  '/api/radar/scan',
  async (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const parsed = safeParseBody(body);
    if (!parsed.ok) return parsed.response;
    try {
      const convId = resolveRequestConvId(req, parsed.payload);
      await radarEngine.refreshLive(convId, { force: true });
      return jsonResponse(buildStateSnapshot(convId));
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '雷达扫描失败' }, 500);
    }
  },
  'POST'
);

app.api(
  '/api/radar/key',
  async (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const parsed = safeParseBody(body);
    if (!parsed.ok) return parsed.response;
    try {
      const payload = parsed.payload;
      if (typeof payload.apiKey !== 'string') {
        return jsonResponse({ ok: false, error: '缺少 apiKey 字段' }, 400);
      }
      const convId = resolveRequestConvId(req, payload);
      saveRadarApiKey(payload.apiKey);
      await radarEngine.refreshLive(convId, { force: true });
      return jsonResponse(buildStateSnapshot(convId));
    } catch (err) {
      return jsonResponse(
        { ok: false, error: err?.message || 'API Key 保存失败' },
        err?.status === 413 ? 413 : 400
      );
    }
  },
  'POST'
);

app.api(
  '/api/radar/mitigate',
  async (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const parsed = safeParseBody(body);
    if (!parsed.ok) return parsed.response;
    try {
      const payload = parsed.payload;
      const reqConv = resolveRequestConvId(req, payload);
      const targetConv = reqConv || getDefaultConvId();
      if (!targetConv) {
        return jsonResponse({ ok: false, error: '未定位到具体会话，无法执行对冲' }, 400);
      }
      const snap = radarEngine.getSnapshot(targetConv);
      if (snap.conversationId && snap.conversationId !== targetConv) {
        return jsonResponse({ ok: false, error: '雷达快照与目标会话不匹配，已阻止跨会话对冲' }, 400);
      }
      const curr = loadEffectiveState(targetConv);
      const plan = computeMitigationPlan(curr, snap);
      if (!plan) {
        return jsonResponse({ ok: false, error: '当前雷达状态无需执行对冲动作' }, 400);
      }
      const next = saveEffectiveState(targetConv, (s) => plan.applyPatch(s));
      await cdpDaemon.syncNow(next.delimiter, next.cdpCleanerEnabled, next.uiDecoratorEnabled, {
        agentBridgeEnabled: next.customAgentBridgeEnabled,
      });
      if (typeof radarEngine.markMitigated === 'function') {
        radarEngine.markMitigated(targetConv, snap.stepIdx, snap.signal, plan.actionSummary);
      }
      return jsonResponse(buildStateSnapshot(targetConv, null));
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '对冲执行失败' }, 500);
    }
  },
  'POST'
);

registerMountRoutes(app, {
  isTrustedSidecarRequest,
  safeParseBody,
  resolveRequestConvId,
  jsonResponse,
  cdpDaemon,
  buildStateSnapshot,
});

void floatingBridge.start().catch(() => {});
cdpDaemon.start();
const radarTimer = setInterval(() => {
  if (cdpDaemon.getStatus().portStatus === 'active') {
    void radarEngine.refreshLive(getDefaultConvId()).catch(() => {});
  }
}, 4000);
radarTimer.unref?.();
app.run();
