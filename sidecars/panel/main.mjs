import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Response, SidecarApp } from 'sidecar_sdk';
import {
  PLUGIN_ROOT,
  PROMPT_FILES,
  assemblePromptPayload,
  getStatePaths,
  isValidDelimiter,
  listAllPrompts,
  loadState,
  resetCustomPrompts,
  saveCustomPrompt,
} from '../../scripts/core_state.mjs';
import {
  VALID_SCOPE_MODES,
  collectActiveDelimiters,
  getScopeInfo,
  loadEffectiveState,
  saveEffectiveState,
  setScopeMode,
} from '../../scripts/session_scope.mjs';
import { CdpCleanerDaemon } from './cdp_cleaner.mjs';
import { RadarEngine, computeMitigationPlan } from './radar_engine.mjs';
import { getRadarKeyStatus, saveRadarApiKey } from './radar_secret.mjs';

const execFileAsync = promisify(execFile);
const PANEL_DIR = path.dirname(fileURLToPath(import.meta.url));
const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
};

const app = new SidecarApp();
const cdpDaemon = new CdpCleanerDaemon({
  getState: () => loadState(),
  getExtraDelimiters: () => collectActiveDelimiters(),
  pollIntervalMs: 3000,
});
const radarEngine = new RadarEngine({
  onMitigated: async (nextState) => {
    await cdpDaemon.syncNow(nextState.delimiter, nextState.cdpCleanerEnabled);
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

function getReqHeader(req, name) {
  if (!req || !req.headers) return '';
  const h = req.headers;
  return String(
    typeof h.get === 'function' ? h.get(name) || '' : h[name] || h[name.toLowerCase()] || ''
  ).trim();
}

function isTrustedSidecarRequest(req) {
  if (!req || !req.headers) return true;
  const secSite = getReqHeader(req, 'sec-fetch-site').toLowerCase();
  if (secSite === 'cross-site') return false;
  const origin = getReqHeader(req, 'origin');
  if (!origin || origin === 'null' || origin.startsWith('plugin://')) return true;
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(origin);
}

function parseBody(data) {
  if (!data) return {};
  if (typeof data === 'object') return data;
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (!trimmed) return {};
    return JSON.parse(trimmed);
  }
  return {};
}

function getDefaultConvId() {
  return String(app?.config?.conversationId || '').trim();
}

function extractConvIdFromUrlLike(urlStr) {
  const s = String(urlStr || '').trim();
  const qIdx = s.indexOf('?');
  if (qIdx < 0) return '';
  try {
    return (new URLSearchParams(s.slice(qIdx)).get('conversationId') || '').trim();
  } catch {
    return '';
  }
}

function resolveRequestConvId(req, bodyObj = null) {
  if (bodyObj && typeof bodyObj.conversationId === 'string' && bodyObj.conversationId.trim()) {
    return bodyObj.conversationId.trim();
  }
  const hdrConv = getReqHeader(req, 'x-rp-conv-id');
  if (hdrConv) return hdrConv;
  const urlConv = extractConvIdFromUrlLike(req?.url);
  if (urlConv) return urlConv;
  const refConv = extractConvIdFromUrlLike(getReqHeader(req, 'referer'));
  if (refConv) return refConv;
  return getDefaultConvId();
}

function buildStateSnapshot(convId = '', stateOverride = null) {
  const cleanConv = String(convId || '').trim();
  const state = stateOverride || loadEffectiveState(cleanConv);
  const preview = assemblePromptPayload(state);
  const paths = getStatePaths();
  const scope = getScopeInfo(cleanConv);
  return {
    ok: true,
    scope,
    state,
    preview: {
      systemText: preview.systemText,
      userAnchorText: preview.userAnchorText,
      fullPreviewText: preview.fullPreviewText,
      badgeText: preview.badgeText,
      activeModules: preview.activeModules,
    },
    estimatedTokens: preview.estimatedTokens,
    cdp: cdpDaemon.getStatus(),
    radar: radarEngine.getSnapshot(cleanConv),
    radarKey: getRadarKeyStatus(),
    dataDir: paths.dataDir,
    platform: process.platform,
  };
}

async function runShortcutHelper(mode = 'status') {
  if (process.platform !== 'win32') {
    return { supported: false, message: '快捷方式脚本仅适用于 Windows 平台' };
  }
  const scriptPath = path.join(PLUGIN_ROOT, 'scripts', 'enable_cdp_shortcut.ps1');
  const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Json'];
  if (mode === 'status') psArgs.push('-StatusOnly');
  if (mode === 'undo') psArgs.push('-Undo');
  const { stdout } = await execFileAsync('powershell.exe', psArgs, {
    encoding: 'utf8',
    timeout: 8000,
    windowsHide: true,
  });
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const jsonLine = [...lines].reverse().find((l) => l.startsWith('{') && l.endsWith('}')) || '{}';
  return {
    supported: true,
    ...JSON.parse(jsonLine),
  };
}

app.page('/', () => {
  return new Response(readAsset('index.html'), {
    contentType: 'text/html; charset=utf-8',
    headers: NO_STORE_HEADERS,
  });
});

app.page('/styles.css', () => {
  return new Response(readAsset('styles.css'), {
    contentType: 'text/css; charset=utf-8',
    headers: NO_STORE_HEADERS,
  });
});

app.page('/radar_ui.js', () => {
  return new Response(readAsset('radar_ui.js'), {
    contentType: 'application/javascript; charset=utf-8',
    headers: NO_STORE_HEADERS,
  });
});

app.page('/app.js', () => {
  return new Response(readAsset('app.js'), {
    contentType: 'application/javascript; charset=utf-8',
    headers: NO_STORE_HEADERS,
  });
});

app.api(
  '/api/state',
  async (data, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const convId = resolveRequestConvId(req, parseBody(data));
    const state = loadEffectiveState(convId);
    if (cdpDaemon.getStatus().portStatus === 'idle') {
      void cdpDaemon.syncNow(state.delimiter, state.cdpCleanerEnabled);
    }
    if (radarEngine.getSnapshot(convId).updatedAt === 0) {
      void radarEngine.refreshLive(convId);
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
    try {
      const payload = parseBody(body);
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
      if (
        prev.delimiter !== next.delimiter ||
        prev.cdpCleanerEnabled !== next.cdpCleanerEnabled
      ) {
        await cdpDaemon.syncNow(next.delimiter, next.cdpCleanerEnabled);
      }
      return jsonResponse(buildStateSnapshot(convId, next));
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '状态保存失败' }, 400);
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
    try {
      const payload = parseBody(body);
      const convId = resolveRequestConvId(req, payload);
      const nextMode = String(payload.scopeMode || '').trim().toLowerCase();
      if (!VALID_SCOPE_MODES.includes(nextMode)) {
        return jsonResponse({ ok: false, error: '无效的作用域模式 (session|global)' }, 400);
      }
      const next = setScopeMode(nextMode, convId);
      await cdpDaemon.syncNow(next.delimiter, next.cdpCleanerEnabled);
      return jsonResponse(buildStateSnapshot(convId, next));
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '作用域切换失败' }, 400);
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
    const payload = parseBody(body);
    const convId = resolveRequestConvId(req, payload);
    const next = saveEffectiveState(convId, (curr) => ({
      ...curr,
      forceReanchorSeq: Number(curr.forceReanchorSeq || 0) + 1,
    }));
    return jsonResponse(buildStateSnapshot(convId, next));
  },
  'POST'
);

app.api(
  '/api/prompts',
  (_data, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    return jsonResponse({
      ok: true,
      files: PROMPT_FILES,
      prompts: listAllPrompts(),
    });
  },
  'GET'
);

app.api(
  '/api/prompts',
  (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    try {
      const payload = parseBody(body);
      const convId = resolveRequestConvId(req, payload);
      const action = String(payload.action || 'save').toLowerCase();
      if (action === 'reset') {
        resetCustomPrompts(payload.filename || '');
      } else {
        saveCustomPrompt(payload.filename, payload.content);
      }
      return jsonResponse({
        ok: true,
        files: PROMPT_FILES,
        prompts: listAllPrompts(),
        snapshot: buildStateSnapshot(convId),
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '词库更新失败' }, 400);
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
    const convId = resolveRequestConvId(req, parseBody(body));
    const state = loadEffectiveState(convId);
    await cdpDaemon.syncNow(state.delimiter, state.cdpCleanerEnabled);
    return jsonResponse(buildStateSnapshot(convId, state));
  },
  'POST'
);

app.api(
  '/api/cdp-shortcut',
  async (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    try {
      const payload = parseBody(body);
      const mode = ['enable', 'undo', 'status'].includes(payload.mode)
        ? payload.mode
        : 'status';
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
    try {
      const payload = parseBody(body);
      const convId = resolveRequestConvId(req, payload);
      await radarEngine.refreshLive(convId);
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
    try {
      const payload = parseBody(body);
      const convId = resolveRequestConvId(req, payload);
      saveRadarApiKey(payload.apiKey ?? '');
      void radarEngine.refreshLive(convId);
      return jsonResponse(buildStateSnapshot(convId));
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || 'API Key 保存失败' }, 400);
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
    try {
      const payload = parseBody(body);
      const convId = resolveRequestConvId(req, payload);
      const snap = radarEngine.getSnapshot(convId);
      const curr = loadEffectiveState(convId);
      const plan = computeMitigationPlan(curr, snap);
      if (!plan) {
        return jsonResponse({ ok: false, error: '当前雷达状态无需执行对冲动作' }, 400);
      }
      const next = saveEffectiveState(convId, (s) => plan.applyPatch(s));
      await cdpDaemon.syncNow(next.delimiter, next.cdpCleanerEnabled);
      return jsonResponse(buildStateSnapshot(convId, next));
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '对冲执行失败' }, 500);
    }
  },
  'POST'
);

cdpDaemon.start();
void radarEngine.refreshLive('');
const radarTimer = setInterval(() => {
  void radarEngine.refreshLive('');
}, 4000);
radarTimer.unref?.();

app.run();
