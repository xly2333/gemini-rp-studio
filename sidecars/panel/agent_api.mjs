/**
 * 主代理工坊与初始上下文管理 Sidecar REST 路由模块。
 *
 * 拆分自 main.mjs 以严守单文件 < 20 KB 门禁：
 * - GET  /api/context-inventory : 返回脱敏本机初始上下文清单与主代理目录
 * - GET  /api/agents            : 返回内置模板、托管自定义代理与外部只读代理
 * - POST /api/agents            : 新建/更新托管主代理（仅允许 save | estimate | delete）
 * - POST /api/launch-agent      : 动态一键无刷新拉起任意主代理并按 linkedProfile 联动档位
 */

import {
  deleteCustomAgent,
  getLaunchableAgentsMap,
  listStudioAgents,
  saveCustomAgent,
} from '../../scripts/agent_factory.mjs';
import {
  collectContextInventory,
  estimateAgentContextBudget,
} from '../../scripts/context_inventory.mjs';
import * as lorePresets from '../../scripts/lore_and_presets.mjs';
import {
  clearConversationOverride,
  getScopeInfo,
  loadEffectiveState,
  saveEffectiveState,
  stagePresetForNextNewChat,
} from '../../scripts/session_scope.mjs';
import { launchAgentInDesktopWindow } from './cdp_agent_launcher.mjs';

const CACHE_TTL_MS = 1500;
let cachedSnapshot = null;
let cachedKey = '';
let cachedAt = 0;

function buildCacheKey(env = process.env) {
  return [
    env?.RP_STUDIO_GEMINI_DIR || env?.ANTIGRAVITY_GEMINI_DIR || '',
    env?.RP_STUDIO_AGENTS_DIR || '',
    env?.RP_STUDIO_DATA_DIR || env?.PLUGIN_DATA || '',
    env?.RP_STUDIO_HOME_DIR || '',
  ].join('\0');
}

export function invalidateAgentStudioCache() {
  cachedSnapshot = null;
  cachedKey = '';
  cachedAt = 0;
}

function getCachedInventoryAndAgents(env = process.env, force = false) {
  const key = buildCacheKey(env);
  const now = Date.now();
  if (!force && cachedSnapshot && cachedKey === key && now - cachedAt < CACHE_TTL_MS) {
    return cachedSnapshot;
  }
  const inventory = collectContextInventory(env);
  const agents = listStudioAgents(env, inventory);
  cachedSnapshot = { inventory, agents };
  cachedKey = key;
  cachedAt = now;
  return cachedSnapshot;
}

/**
 * 供 main.mjs buildStateSnapshot 复用的 1.5s TTL 可启动主代理缓存，避免每 4 秒同步扫盘。
 */
export function getCachedLaunchableAgents(env = process.env) {
  return getCachedInventoryAndAgents(env, false).agents.launchable;
}

function extractRedactedFrontmatter(markdown) {
  const norm = String(markdown || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const m = norm.match(/^---\n([\s\S]*?)\n---/);
  return m ? `---\n${m[1]}\n---\n` : '';
}

function clearPendingLore(env = process.env) {
  if (typeof lorePresets.clearPendingNewConvLore === 'function') {
    lorePresets.clearPendingNewConvLore(env);
    return;
  }
  if (
    typeof lorePresets.loadLoreStore === 'function' &&
    typeof lorePresets.saveLoreEntry === 'function' &&
    lorePresets.loadLoreStore(env).pendingNewConvLore
  ) {
    lorePresets.saveLoreEntry('', { text: '', injectMode: 'reanchor' }, env);
  }
}

export function applyLinkedProfileAfterLaunch(agentName, linkedProfile, convId, env = process.env) {
  const mode = String(linkedProfile || 'keep').toLowerCase();
  const scope = getScopeInfo(convId, env);

  if (mode === 'keep' || !['tech', 'rp_lite', 'rp_full'].includes(mode)) {
    return 'kept';
  }

  if (scope.scopeMode === 'global') {
    const currGlobal = loadEffectiveState(convId, env);
    if (mode === 'tech') {
      if (
        currGlobal.profile !== 'tech' ||
        currGlobal.spacerMode !== 0 ||
        currGlobal.forceReanchorSeq !== 0 ||
        currGlobal.lastMitigation !== null
      ) {
        saveEffectiveState(
          convId,
          { profile: 'tech', spacerMode: 0, forceReanchorSeq: 0, lastMitigation: null },
          env,
          { forceGlobal: true }
        );
      }
      clearPendingLore(env);
      return 'global_reset_tech';
    }
    if (currGlobal.profile !== mode) {
      saveEffectiveState(
        convId,
        { profile: mode, forceReanchorSeq: 0, lastMitigation: null },
        env,
        { forceGlobal: true }
      );
    }
    return `global_${mode}`;
  }

  if (mode === 'tech') {
    clearConversationOverride('', env);
    clearPendingLore(env);
    return 'cleared_tech';
  }

  const isFromExistingConv = Boolean(scope.conversationId);
  const curr = loadEffectiveState(convId, env);
  if (agentName === 'rp-pure' || agentName === 'rp-worldbook') {
    if (curr.profile !== 'tech' || curr.spacerMode > 0) {
      lorePresets.cloneSessionToNextNewChat(convId, env);
      if (curr.profile === 'tech') {
        stagePresetForNextNewChat(
          { ...curr, profile: mode, forceReanchorSeq: 0, lastMitigation: null },
          env
        );
      }
      return 'cloned_to_next_new_chat';
    }
    stagePresetForNextNewChat(
      { ...curr, profile: mode, forceReanchorSeq: 0, lastMitigation: null },
      env
    );
    if (isFromExistingConv) clearPendingLore(env);
    return `staged_${mode}`;
  }

  stagePresetForNextNewChat(
    { ...curr, profile: mode, forceReanchorSeq: 0, lastMitigation: null },
    env
  );
  if (isFromExistingConv) clearPendingLore(env);
  return `staged_${mode}`;
}

export function registerAgentRoutes(
  app,
  {
    isTrustedSidecarRequest,
    jsonResponse,
    parseBody,
    resolveRequestConvId,
    buildStateSnapshot,
    onAgentChanged = null,
  }
) {
  app.api(
    '/api/context-inventory',
    (_data, req) => {
      if (!isTrustedSidecarRequest(req)) {
        return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
      }
      try {
        const { inventory, agents } = getCachedInventoryAndAgents(process.env, false);
        return jsonResponse({ ok: true, inventory, agents });
      } catch (err) {
        return jsonResponse({ ok: false, error: err?.message || '上下文盘点失败' }, 500);
      }
    },
    'GET'
  );

  app.api(
    '/api/agents',
    (_data, req) => {
      if (!isTrustedSidecarRequest(req)) {
        return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
      }
      try {
        const { agents } = getCachedInventoryAndAgents(process.env, false);
        return jsonResponse({ ok: true, agents });
      } catch (err) {
        return jsonResponse({ ok: false, error: err?.message || '读取主代理列表失败' }, 500);
      }
    },
    'GET'
  );

  app.api(
    '/api/agents',
    (body, req) => {
      if (!isTrustedSidecarRequest(req)) {
        return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
      }
      try {
        const payload = parseBody(body);
        const action =
          payload.action === undefined || payload.action === null || payload.action === ''
            ? 'save'
            : String(payload.action).trim().toLowerCase();
        if (action === 'estimate') {
          const { inventory } = getCachedInventoryAndAgents(process.env, false);
          const budget = estimateAgentContextBudget(payload.agent || payload, inventory);
          return jsonResponse({ ok: true, budget });
        }
        if (action === 'delete') {
          const res = deleteCustomAgent(payload.name, process.env);
          invalidateAgentStudioCache();
          onAgentChanged?.();
          const { agents } = getCachedInventoryAndAgents(process.env, true);
          return jsonResponse({
            ok: true,
            deleted: res.deleted,
            agents,
          });
        }
        if (action !== 'save') {
          return jsonResponse({ ok: false, error: `未知的主代理操作: ${action}` }, 400);
        }
        const saved = saveCustomAgent(payload.agent || payload, process.env);
        invalidateAgentStudioCache();
        onAgentChanged?.();
        const { agents } = getCachedInventoryAndAgents(process.env, true);
        return jsonResponse({
          ok: true,
          agent: saved.agent,
          markdownPreview: extractRedactedFrontmatter(saved.markdownPreview),
          agents,
        });
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err?.message || '主代理保存失败' },
          err?.status === 413 ? 413 : 400
        );
      }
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
        const launchable = getLaunchableAgentsMap(process.env);
        if (!launchable.has(agent)) {
          return jsonResponse(
            {
              ok: false,
              error: `未找到目标主代理 "${agent}"（可用: ${Array.from(launchable.keys()).join(', ')}）`,
            },
            400
          );
        }

        const launch = await launchAgentInDesktopWindow(agent, process.env, { convId });
        if (!launch.ok) {
          return jsonResponse(
            { ok: false, error: launch.error || '桌面端路由切换失败', launch },
            503
          );
        }

        const meta = launchable.get(agent);
        const presetAction = applyLinkedProfileAfterLaunch(
          agent,
          meta?.linkedProfile || (agent === 'main' ? 'tech' : 'keep'),
          convId,
          process.env
        );
        return jsonResponse({
          ...buildStateSnapshot(convId),
          launch: { ...launch, presetAction },
        });
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err?.message || '主代理启动失败' },
          err?.status === 413 ? 413 : 500
        );
      }
    },
    'POST'
  );
}
