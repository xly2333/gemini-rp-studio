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
  clearConversationOverride,
  collectActiveDelimiters,
  getScopeInfo,
  loadEffectiveState,
  saveEffectiveState,
  setScopeMode,
  stagePresetForNextNewChat,
} from '../../scripts/session_scope.mjs';
import {
  VALID_LAUNCH_AGENTS,
  launchAgentInDesktopWindow,
} from './cdp_agent_launcher.mjs';
import { CdpCleanerDaemon } from './cdp_cleaner.mjs';
import {
  isTrustedSidecarRequest,
  parseBody,
  resolveRequestConvId as resolveConvCore,
} from './http_security.mjs';
import { RadarEngine, computeMitigationPlan } from './radar_engine.mjs';
import { getRadarKeyStatus, saveRadarApiKey } from './radar_secret.mjs';

const execFileAsync = promisify(execFile);
const PANEL_DIR = path.dirname(fileURLToPath(import.meta.url));
const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
};

const app = new SidecarApp();
let shortcutInFlight = null;

const cdpDaemon = new CdpCleanerDaemon({
  getState: () => loadState(),
  getExtraDelimiters: () => collectActiveDelimiters(),
  pollIntervalMs: 3000,
});
const radarEngine = new RadarEngine({
  onMitigated: async (nextState) => {
    await cdpDaemon.syncNow(
      nextState.delimiter,
      nextState.cdpCleanerEnabled,
      nextState.uiDecoratorEnabled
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
    dataDir: paths.dataDir,
    platform: process.platform,
  };
}

async function runShortcutHelper(mode = 'status') {
  if (process.platform !== 'win32') {
    return { supported: false, message: '快捷方式脚本仅适用于 Windows 平台' };
  }
  if (shortcutInFlight) {
    return shortcutInFlight;
  }
  shortcutInFlight = (async () => {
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
    const jsonLine =
      [...lines].reverse().find((l) => l.startsWith('{') && l.endsWith('}')) || '{}';
    return {
      supported: true,
      ...JSON.parse(jsonLine),
    };
  })().finally(() => {
    shortcutInFlight = null;
  });
  return shortcutInFlight;
}

for (const [route, file, type] of [
  ['/', 'index.html', 'text/html; charset=utf-8'],
  ['/styles.css', 'styles.css', 'text/css; charset=utf-8'],
  ['/radar_ui.js', 'radar_ui.js', 'application/javascript; charset=utf-8'],
  ['/workbench_ui.js', 'workbench_ui.js', 'application/javascript; charset=utf-8'],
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
    const convId = resolveRequestConvId(req, parseBody(data));
    const state = loadEffectiveState(convId);
    if (cdpDaemon.getStatus().portStatus === 'idle') {
      void cdpDaemon.syncNow(
        state.delimiter,
        state.cdpCleanerEnabled,
        state.uiDecoratorEnabled
      );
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
        prev.cdpCleanerEnabled !== next.cdpCleanerEnabled ||
        prev.uiDecoratorEnabled !== next.uiDecoratorEnabled
      ) {
        await cdpDaemon.syncNow(
          next.delimiter,
          next.cdpCleanerEnabled,
          next.uiDecoratorEnabled
        );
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
      await cdpDaemon.syncNow(next.delimiter, next.cdpCleanerEnabled, next.uiDecoratorEnabled);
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
    try {
      const payload = parseBody(body);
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
      return jsonResponse({ ok: false, error: err?.message || '词库更新失败' }, 400);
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
    try {
      const payload = parseBody(body);
      const convId = resolveRequestConvId(req, payload);
      saveLoreEntry(convId, {
        text: payload.text,
        injectMode: payload.injectMode,
      });
      return jsonResponse(buildStateSnapshot(convId));
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '设定便签保存失败' }, 400);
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
    try {
      const payload = parseBody(body);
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
          state.uiDecoratorEnabled
        );
        return jsonResponse(buildStateSnapshot(convId, state));
      }
      return jsonResponse({ ok: false, error: `未知的预设操作: ${action}` }, 400);
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '预设操作失败' }, 400);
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
    await cdpDaemon.syncNow(
      state.delimiter,
      state.cdpCleanerEnabled,
      state.uiDecoratorEnabled
    );
    return jsonResponse(buildStateSnapshot(convId, state));
  },
  'POST'
);

app.api(
  '/api/launch-agent',
  async (body, req) => {
    if (!isTrustedSidecarRequest(req)) {
      return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
    }
    try {
      const payload = parseBody(body);
      const convId = resolveRequestConvId(req, payload);
      const agent = String(payload.agent || '').trim().toLowerCase();
      if (!VALID_LAUNCH_AGENTS.includes(agent)) {
        return jsonResponse(
          { ok: false, error: '目标主代理无效（支持 rp-pure | rp-worldbook | main）' },
          400
        );
      }
      const launch = await launchAgentInDesktopWindow(agent);
      if (!launch.ok) {
        return jsonResponse(
          { ok: false, error: launch.error || '桌面端路由切换失败', launch },
          503
        );
      }
      const scope = getScopeInfo(convId);
      if (scope.scopeMode === 'global') {
        const currGlobal = loadEffectiveState(convId);
        if (agent === 'main' && (currGlobal.profile !== 'tech' || currGlobal.spacerMode !== 0)) {
          saveEffectiveState(
            convId,
            { profile: 'tech', spacerMode: 0 },
            process.env,
            { forceGlobal: true }
          );
        } else if (agent !== 'main' && currGlobal.profile === 'tech') {
          saveEffectiveState(
            convId,
            { profile: 'rp_full' },
            process.env,
            { forceGlobal: true }
          );
        }
      } else if (agent === 'main') {
        clearConversationOverride('');
      } else {
        const curr = loadEffectiveState(convId);
        if (curr.profile !== 'tech' || curr.spacerMode > 0) {
          cloneSessionToNextNewChat(convId);
        } else {
          stagePresetForNextNewChat({ ...curr, profile: 'rp_full' });
        }
      }
      return jsonResponse({
        ...buildStateSnapshot(convId),
        launch,
      });
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '纯净主代理启动失败' }, 500);
    }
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
      await radarEngine.refreshLive(convId);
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
      const reqConv = resolveRequestConvId(req, payload);
      const snap = radarEngine.getSnapshot(reqConv);
      const targetConv = reqConv || sanitizeConvId(snap.conversationId, '');
      if (!targetConv) {
        return jsonResponse({ ok: false, error: '未定位到具体会话，无法执行对冲' }, 400);
      }
      const curr = loadEffectiveState(targetConv);
      const plan = computeMitigationPlan(curr, snap);
      if (!plan) {
        return jsonResponse({ ok: false, error: '当前雷达状态无需执行对冲动作' }, 400);
      }
      const next = saveEffectiveState(targetConv, (s) => plan.applyPatch(s));
      await cdpDaemon.syncNow(next.delimiter, next.cdpCleanerEnabled, next.uiDecoratorEnabled);
      return jsonResponse(buildStateSnapshot(targetConv, next));
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || '对冲执行失败' }, 500);
    }
  },
  'POST'
);

cdpDaemon.start();
const radarTimer = setInterval(() => {
  const ps = cdpDaemon.getStatus().portStatus;
  if (ps === 'active' || ps === 'paused') {
    void radarEngine.refreshLive('');
  }
}, 4000);
radarTimer.unref?.();
app.run();
