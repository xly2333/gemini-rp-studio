/**
 * 主代理工坊与初始上下文管理 Sidecar REST 路由模块。
 *
 * 拆分自 main.mjs 以严守单文件 < 20 KB 门禁：
 * - GET  /api/context-inventory : 返回脱敏本机初始上下文清单与主代理目录
 * - GET  /api/agents            : 返回内置模板、托管自定义代理与外部只读代理
 * - POST /api/agents            : 新建/更新托管主代理（或 action: "delete" 删除）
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
import { cloneSessionToNextNewChat } from '../../scripts/lore_and_presets.mjs';
import {
  clearConversationOverride,
  getScopeInfo,
  loadEffectiveState,
  saveEffectiveState,
  stagePresetForNextNewChat,
} from '../../scripts/session_scope.mjs';
import { launchAgentInDesktopWindow } from './cdp_agent_launcher.mjs';

export function applyLinkedProfileAfterLaunch(agentName, linkedProfile, convId, env = process.env) {
  const mode = String(linkedProfile || 'keep').toLowerCase();
  const scope = getScopeInfo(convId, env);

  if (mode === 'keep') {
    return 'kept';
  }

  if (scope.scopeMode === 'global') {
    const currGlobal = loadEffectiveState(convId, env);
    if (mode === 'tech') {
      if (currGlobal.profile !== 'tech' || currGlobal.spacerMode !== 0) {
        saveEffectiveState(convId, { profile: 'tech', spacerMode: 0 }, env, { forceGlobal: true });
      }
      return 'global_reset_tech';
    }
    if (currGlobal.profile !== mode) {
      saveEffectiveState(convId, { profile: mode }, env, { forceGlobal: true });
    }
    return `global_${mode}`;
  }

  if (mode === 'tech') {
    clearConversationOverride('', env);
    return 'cleared_tech';
  }

  const curr = loadEffectiveState(convId, env);
  if (agentName === 'rp-pure' || agentName === 'rp-worldbook') {
    if (curr.profile !== 'tech' || curr.spacerMode > 0) {
      cloneSessionToNextNewChat(convId, env);
      return 'cloned_to_next_new_chat';
    }
    stagePresetForNextNewChat({ ...curr, profile: mode }, env);
    return `staged_${mode}`;
  }

  stagePresetForNextNewChat({ ...curr, profile: mode }, env);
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
  }
) {
  let cachedSnapshot = null;
  let cachedAt = 0;
  const getCachedInventoryAndAgents = (force = false) => {
    const now = Date.now();
    if (!force && cachedSnapshot && now - cachedAt < 1500) {
      return cachedSnapshot;
    }
    const inventory = collectContextInventory(process.env);
    const agents = listStudioAgents(process.env, inventory);
    cachedSnapshot = { inventory, agents };
    cachedAt = now;
    return cachedSnapshot;
  };
  const invalidateCache = () => {
    cachedSnapshot = null;
    cachedAt = 0;
  };

  app.api(
    '/api/context-inventory',
    (_data, req) => {
      if (!isTrustedSidecarRequest(req)) {
        return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
      }
      try {
        const { inventory, agents } = getCachedInventoryAndAgents(false);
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
        const { agents } = getCachedInventoryAndAgents(false);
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
        const action = String(payload.action || 'save').toLowerCase();
        if (action === 'estimate') {
          const { inventory } = getCachedInventoryAndAgents(false);
          const budget = estimateAgentContextBudget(payload.agent || payload, inventory);
          return jsonResponse({ ok: true, budget });
        }
        if (action === 'delete') {
          const res = deleteCustomAgent(payload.name, process.env);
          invalidateCache();
          const { agents } = getCachedInventoryAndAgents(true);
          return jsonResponse({
            ok: true,
            deleted: res.deleted,
            agents,
          });
        }
        const saved = saveCustomAgent(payload.agent || payload, process.env);
        invalidateCache();
        const { agents } = getCachedInventoryAndAgents(true);
        return jsonResponse({
          ok: true,
          agent: saved.agent,
          markdownPreview: saved.markdownPreview,
          agents,
        });
      } catch (err) {
        return jsonResponse({ ok: false, error: err?.message || '主代理保存失败' }, 400);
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

        const launch = await launchAgentInDesktopWindow(agent, process.env);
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
        return jsonResponse({ ok: false, error: err?.message || '主代理启动失败' }, 500);
      }
    },
    'POST'
  );
}
