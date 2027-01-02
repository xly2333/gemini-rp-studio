/**
 * 动态换核与 MCP/技能实时热挂载 REST 路由模块 (mount_api.mjs)。
 * 拆分自 main.mjs 以严守单文件 < 20 KB 门禁；严格校验白名单且仅返回脱敏数据。
 */

import { listStudioAgents } from '../../scripts/agent_factory.mjs';
import { collectContextInventory } from '../../scripts/context_inventory.mjs';
import { loadState } from '../../scripts/core_state.mjs';
import {
  clearConvMount,
  normalizeMountKernel,
  setMountHostFlags,
  updateConvMount,
} from '../../scripts/session_mounts.mjs';
import {
  buildPublicMountsSnapshot,
  resolveWhiteListedMcps,
  resolveWhiteListedSkills,
} from './mount_compiler.mjs';

function validateKernelInput(rawKernel, env = process.env) {
  const cleaned = String(rawKernel || '').trim().toLowerCase();
  if (!cleaned || cleaned === 'inherit' || cleaned === 'global') return { ok: true, kernel: '' };
  if (cleaned === 'off' || cleaned === 'main' || cleaned === 'default' || cleaned === 'none') {
    return { ok: true, kernel: 'off' };
  }
  const norm = normalizeMountKernel(cleaned);
  if (!norm) return { ok: false, error: `无效的内核名称: ${rawKernel}` };
  const { launchable = [] } = listStudioAgents(env) || {};
  const exists = launchable.some((a) => String(a?.name || '').toLowerCase() === norm);
  if (!exists) return { ok: false, error: `未找到主代理内核: ${norm}` };
  return { ok: true, kernel: norm };
}

export function applyMountAction(convId, payload = {}, env = process.env) {
  const action = String(payload?.action || '').trim().toLowerCase();

  if (action === 'set_conv_kernel') {
    const check = validateKernelInput(payload.kernel, env);
    if (!check.ok) return { ok: false, status: 400, error: check.error };
    updateConvMount(convId, { kernel: check.kernel }, env);
    return { ok: true };
  }

  if (action === 'set_conv_mounts') {
    const inv = collectContextInventory(env);
    const patch = {};
    if (payload.mcpIds !== undefined) {
      if (!Array.isArray(payload.mcpIds)) {
        return { ok: false, status: 400, error: 'mcpIds 必须为数组' };
      }
      const mRes = resolveWhiteListedMcps(payload.mcpIds, env);
      if (mRes.ignoredIds.length > 0) {
        return { ok: false, status: 400, error: `未授权或未知的 MCP ID: ${mRes.ignoredIds.join(', ')}` };
      }
      patch.mcpIds = mRes.resolvedIds;
    }
    if (payload.skillIds !== undefined) {
      if (!Array.isArray(payload.skillIds)) {
        return { ok: false, status: 400, error: 'skillIds 必须为数组' };
      }
      const sRes = resolveWhiteListedSkills(payload.skillIds, env, inv);
      if (sRes.ignoredIds.length > 0) {
        return { ok: false, status: 400, error: `未授权或未知的技能 ID: ${sRes.ignoredIds.join(', ')}` };
      }
      patch.skillIds = sRes.resolvedIds;
    }
    updateConvMount(convId, patch, env);
    return { ok: true };
  }

  if (action === 'toggle_mcp') {
    const rawId = String(payload.mcpId || '').trim();
    const mRes = resolveWhiteListedMcps([rawId], env);
    if (mRes.resolvedIds.length === 0) {
      return { ok: false, status: 400, error: `未授权或未知的 MCP ID: ${rawId}` };
    }
    const targetId = mRes.resolvedIds[0];
    const enable = Boolean(payload.enabled);
    updateConvMount(
      convId,
      (curr) => {
        const set = new Set(curr.mcpIds);
        if (enable) set.add(targetId);
        else set.delete(targetId);
        return { ...curr, mcpIds: Array.from(set) };
      },
      env
    );
    return { ok: true };
  }

  if (action === 'toggle_skill') {
    const rawId = String(payload.skillId || '').trim();
    const sRes = resolveWhiteListedSkills([rawId], env);
    if (sRes.resolvedIds.length === 0) {
      return { ok: false, status: 400, error: `未授权或未知的技能 ID: ${rawId}` };
    }
    const targetId = sRes.resolvedIds[0];
    const enable = Boolean(payload.enabled);
    updateConvMount(
      convId,
      (curr) => {
        const set = new Set(curr.skillIds);
        if (enable) set.add(targetId);
        else set.delete(targetId);
        return { ...curr, skillIds: Array.from(set) };
      },
      env
    );
    return { ok: true };
  }

  if (action === 'set_host_flags') {
    const patch = {};
    if (typeof payload.aiSelfMountHintEnabled === 'boolean') {
      patch.aiSelfMountHintEnabled = payload.aiSelfMountHintEnabled;
    }
    if (typeof payload.aiAutoContinueEnabled === 'boolean') {
      patch.aiAutoContinueEnabled = payload.aiAutoContinueEnabled;
    }
    setMountHostFlags(patch, env);
    return { ok: true };
  }

  if (action === 'clear_conv') {
    clearConvMount(convId, env);
    return { ok: true };
  }

  return { ok: false, status: 400, error: `未知的挂载操作: ${action || '(empty)'}` };
}

export function registerMountRoutes(
  app,
  { isTrustedSidecarRequest, safeParseBody, resolveRequestConvId, jsonResponse, cdpDaemon, buildStateSnapshot },
  env = process.env
) {
  app.api(
    '/api/mounts',
    (data, req) => {
      if (!isTrustedSidecarRequest(req)) {
        return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
      }
      const parsed = safeParseBody(data);
      if (!parsed.ok) return parsed.response;
      const convId = resolveRequestConvId(req, parsed.payload);
      const state = loadState(env);
      return jsonResponse({
        ok: true,
        mounts: buildPublicMountsSnapshot(convId, state.defaultAgentSwapTarget, env),
      });
    },
    'GET'
  );

  app.api(
    '/api/mounts',
    async (body, req) => {
      if (!isTrustedSidecarRequest(req)) {
        return jsonResponse({ ok: false, error: 'Forbidden cross-origin request' }, 403);
      }
      const parsed = safeParseBody(body);
      if (!parsed.ok) return parsed.response;
      try {
        const payload = parsed.payload;
        const convId = resolveRequestConvId(req, payload);
        const result = applyMountAction(convId, payload, env);
        if (!result.ok) {
          return jsonResponse({ ok: false, error: result.error }, result.status || 400);
        }
        const gState = loadState(env);
        await cdpDaemon.syncNow(
          gState.delimiter,
          gState.cdpCleanerEnabled,
          gState.uiDecoratorEnabled,
          { agentBridgeEnabled: gState.customAgentBridgeEnabled }
        );
        const snapshot = buildStateSnapshot(convId, null);
        return jsonResponse({
          ok: true,
          mounts: snapshot.mounts,
          snapshot,
        });
      } catch (err) {
        return jsonResponse(
          { ok: false, error: err?.message || '动态挂载操作失败' },
          err?.status === 413 ? 413 : 400
        );
      }
    },
    'POST'
  );
}
