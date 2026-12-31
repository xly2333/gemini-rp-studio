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
  saveState,
} from '../../scripts/core_state.mjs';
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

function isTrustedSidecarRequest(req) {
  if (!req || !req.headers) return true;
  const h = req.headers;
  const getH = (name) =>
    typeof h.get === 'function' ? h.get(name) : h[name] || h[name.toLowerCase()] || '';
  const secSite = String(getH('sec-fetch-site') || '').trim().toLowerCase();
  if (secSite === 'cross-site') return false;
  const origin = String(getH('origin') || '').trim();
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

function buildStateSnapshot(stateInput) {
  const state = stateInput || loadState();
  const preview = assemblePromptPayload(state);
  const paths = getStatePaths();
  return {
    ok: true,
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
    radar: radarEngine.getSnapshot(),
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
  async (_data, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const state = loadState();
    if (cdpDaemon.getStatus().portStatus === 'idle') {
      void cdpDaemon.syncNow(state.delimiter, state.cdpCleanerEnabled);
    }
    if (radarEngine.getSnapshot().updatedAt === 0) {
      void radarEngine.refreshLive(getDefaultConvId());
    }
    return jsonResponse(buildStateSnapshot(state));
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
      const patch = parseBody(body);
      if (patch.delimiter !== undefined && !isValidDelimiter(patch.delimiter)) {
        return jsonResponse(
          {
            ok: false,
            error: '分隔符须为 1–6 位纯标点符号（如 @@、%%、~~），不可包含空格、字母、数字或中文。',
          },
          400
        );
      }
      const prev = loadState();
      const next = saveState(patch);
      if (
        prev.delimiter !== next.delimiter ||
        prev.cdpCleanerEnabled !== next.cdpCleanerEnabled
      ) {
        await cdpDaemon.syncNow(next.delimiter, next.cdpCleanerEnabled);
      }
      return jsonResponse(buildStateSnapshot(loadState()));
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '状态保存失败' }, 400);
    }
  },
  'POST'
);

app.api(
  '/api/reanchor',
  (_body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const next = saveState((curr) => ({
      ...curr,
      forceReanchorSeq: Number(curr.forceReanchorSeq || 0) + 1,
    }));
    return jsonResponse(buildStateSnapshot(next));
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
        snapshot: buildStateSnapshot(loadState()),
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '词库更新失败' }, 400);
    }
  },
  'POST'
);

app.api(
  '/api/cdp-sync',
  async (_body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    const state = loadState();
    await cdpDaemon.syncNow(state.delimiter, state.cdpCleanerEnabled);
    return jsonResponse(buildStateSnapshot(loadState()));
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
      const convId = String(payload.conversationId || '').trim() || getDefaultConvId();
      await radarEngine.refreshLive(convId);
      return jsonResponse(buildStateSnapshot(loadState()));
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
      saveRadarApiKey(payload.apiKey ?? '');
      void radarEngine.refreshLive(getDefaultConvId());
      return jsonResponse(buildStateSnapshot(loadState()));
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || 'API Key 保存失败' }, 400);
    }
  },
  'POST'
);

app.api(
  '/api/radar/mitigate',
  async (_body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    try {
      const snap = radarEngine.getSnapshot();
      const curr = loadState();
      const plan = computeMitigationPlan(curr, snap);
      if (!plan) {
        return jsonResponse({ ok: false, error: '当前雷达状态无需执行对冲动作' }, 400);
      }
      const next = saveState((s) => plan.applyPatch(s));
      await cdpDaemon.syncNow(next.delimiter, next.cdpCleanerEnabled);
      return jsonResponse(buildStateSnapshot(loadState()));
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '对冲执行失败' }, 500);
    }
  },
  'POST'
);

cdpDaemon.start();
void radarEngine.refreshLive(getDefaultConvId());
const radarTimer = setInterval(() => {
  void radarEngine.refreshLive(getDefaultConvId());
}, 4000);
radarTimer.unref?.();

app.run();
