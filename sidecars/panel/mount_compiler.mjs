/**
 * 动态换核与 MCP/技能热挂载编译器 (Mount Compiler)。
 *
 * 严格遵循宿主实证契约：
 * - MCP 热挂载仅通过 customizationDiscoveryConfig.mcp.servers + toolConfig.mcp + { builtinName: 'mcp_servers' }，
 *   绝不手动把 call_mcp_tool / mcp_loader 写入 declarativeMixinConfig.tools；
 * - 凭据隔离：对外 snapshot 与提示词仅输出脱敏 ID/名称/工具数，rawConfig 仅进入发往本机 CDP 的运行时包。
 */

import { createHash } from 'node:crypto';
import path from 'node:path';
import { listStudioAgents } from '../../scripts/agent_factory.mjs';
import { collectRawMcpCatalog } from '../../scripts/context_catalog.mjs';
import { collectContextInventory } from '../../scripts/context_inventory.mjs';
import { PLUGIN_ROOT } from '../../scripts/core_state.mjs';
import { getEffectiveConvMount, loadSessionMounts } from '../../scripts/session_mounts.mjs';
import { buildDefaultSwapProfile, sanitizeSwapTarget } from './default_swap_profile.mjs';

const MAX_BUNDLE_CONVS = 40;

export function resolveWhiteListedMcps(mcpIds = [], env = process.env) {
  const catalog = collectRawMcpCatalog(env);
  const byId = new Map(catalog.map((m) => [m.id, m]));
  const servers = [];
  const resolvedIds = [];
  const ignoredIds = [];
  const seen = new Set();

  for (const rawId of Array.isArray(mcpIds) ? mcpIds : []) {
    const id = String(rawId || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const hit = byId.get(id);
    if (!hit || !hit.rawConfig) {
      ignoredIds.push(id);
      continue;
    }
    const rc = hit.rawConfig;
    const spec = { serverName: hit.id };
    if (rc.url) {
      spec.serverUrl = rc.url;
      if (rc.headers && Object.keys(rc.headers).length > 0) spec.headers = { ...rc.headers };
    } else if (rc.command) {
      spec.command = rc.command;
      if (Array.isArray(rc.args) && rc.args.length > 0) spec.args = [...rc.args];
      if (rc.env && Object.keys(rc.env).length > 0) spec.env = { ...rc.env };
    } else {
      ignoredIds.push(id);
      continue;
    }
    servers.push(spec);
    resolvedIds.push(hit.id);
  }
  return { servers, resolvedIds, ignoredIds };
}

export function resolveWhiteListedSkills(skillIds = [], env = process.env, inventory = null) {
  const inv = inventory || collectContextInventory(env);
  const skills = Array.isArray(inv?.skills) ? inv.skills : [];
  const byId = new Map(skills.map((s) => [s.id, s]));
  const byNameCounts = new Map();
  const byName = new Map();
  for (const s of skills) {
    byNameCounts.set(s.name, (byNameCounts.get(s.name) || 0) + 1);
    if (!byName.has(s.name)) byName.set(s.name, s);
  }

  const skillsPaths = [];
  const resolvedIds = [];
  const ignoredIds = [];
  const seen = new Set();

  for (const rawId of Array.isArray(skillIds) ? skillIds : []) {
    const id = String(rawId || '').trim();
    if (!id) continue;
    let hit = byId.get(id) || null;
    if (!hit && byNameCounts.get(id) === 1) {
      hit = byName.get(id) || null;
    }
    if (!hit || !hit.path) {
      if (!seen.has(id)) ignoredIds.push(id);
      seen.add(id);
      continue;
    }
    if (seen.has(hit.id)) continue;
    seen.add(hit.id);
    skillsPaths.push({ absolute: hit.path });
    resolvedIds.push(hit.id);
  }
  return { skillsPaths, resolvedIds, ignoredIds };
}

export function buildAvailableMountsHint(
  inventory,
  agents,
  activeMcpIds = [],
  activeSkillIds = []
) {
  const activeMcps = new Set(activeMcpIds);
  const activeSkills = new Set(activeSkillIds);
  const mcpList = (Array.isArray(inventory?.mcpServers) ? inventory.mcpServers : [])
    .filter((m) => m && !activeMcps.has(m.id))
    .map((m) => `${m.id}(${m.toolCount || 0})`)
    .slice(0, 12);
  const kernelList = (Array.isArray(agents?.launchable) ? agents.launchable : [])
    .map((a) => a.name)
    .filter((n) => n && n !== 'main')
    .slice(0, 10);
  const skillNames = (Array.isArray(inventory?.skills) ? inventory.skills : [])
    .filter((s) => s && !activeSkills.has(s.id))
    .map((s) => s.name)
    .slice(0, 10);
  const ctlPath = path.join(PLUGIN_ROOT, 'scripts', 'ctl.mjs').replace(/\\/g, '/');
  const head = '<available_mounts>';
  const tailLines = [
    `list: node "${ctlPath}" mount list`,
    `mount: node "${ctlPath}" mount add --mcp <id> [--skill <id>] [--auto-continue]`,
    '</available_mounts>',
  ];
  const fixedLen = head.length + tailLines.join('\n').length + 2;
  const budget = Math.max(0, 580 - fixedLen);
  const clipLine = (label, items, maxLen) => {
    const prefix = `${label}: `;
    if (maxLen <= prefix.length + 4) return `${prefix}none`;
    const body = items.length ? items.join(', ') : 'none';
    const avail = maxLen - prefix.length;
    return body.length <= avail ? `${prefix}${body}` : `${prefix}${body.slice(0, Math.max(0, avail - 3)).replace(/[,\s]+$/, '')}...`;
  };
  const perLine = Math.max(24, Math.floor((budget - 2) / 3));
  const midLines = [
    clipLine('kernels', kernelList, perLine),
    clipLine('unmounted_mcps', mcpList, perLine),
    clipLine('unmounted_skills', skillNames, Math.max(24, budget - 2 - perLine * 2)),
  ];
  return [head, ...midLines, ...tailLines].join('\n');
}

function appendHintToPromptContent(content, hint) {
  if (!hint) return String(content || '');
  const base = String(content || '').trim();
  return base ? `${base}\n\n${hint}` : hint;
}

export function compileMountProfile(
  {
    kernelTarget = '',
    explicitOff = false,
    mcpIds = [],
    skillIds = [],
    aiSelfMountHintEnabled = false,
  } = {},
  env = process.env,
  deps = {}
) {
  const safeKernel = explicitOff ? '' : sanitizeSwapTarget(kernelTarget);
  const inventory = deps.inventory || collectContextInventory(env);
  const agents = deps.agents || listStudioAgents(env, inventory);
  const mcpRes = resolveWhiteListedMcps(mcpIds, env);
  const skillRes = resolveWhiteListedSkills(skillIds, env, inventory);
  const hasMcps = mcpRes.servers.length > 0;
  const hasSkills = skillRes.skillsPaths.length > 0;

  if (explicitOff && !hasMcps && !hasSkills) {
    return {
      mode: 'off',
      target: 'off',
      toolCount: 0,
      hasSubagentTool: false,
      hasDynamicOverlay: false,
      mountedMcpIds: [],
      mountedSkillIds: [],
      profileHash: 'off',
    };
  }

  const baseProfile = safeKernel ? buildDefaultSwapProfile(safeKernel, env) : null;
  const hint = aiSelfMountHintEnabled
    ? buildAvailableMountsHint(inventory, agents, mcpRes.resolvedIds, skillRes.resolvedIds)
    : '';

  const discoveryConfig = {};
  if (hasMcps) discoveryConfig.mcp = { inheritUser: false, servers: mcpRes.servers };
  if (hasSkills) discoveryConfig.skills = { inheritUser: false, skillsPaths: skillRes.skillsPaths };
  if (baseProfile?.hasSubagentTool) {
    discoveryConfig.agents = {
      builtinAgentNames: ['browser', 'research', 'image-generator', 'self'],
      inheritUser: true,
    };
  }
  const hasDiscovery = Object.keys(discoveryConfig).length > 0;

  if (!baseProfile) {
    if (!hasDiscovery && !hint) return null;
    const mcpToolConfig = hasMcps ? { forceDisable: false, nonBlockingTurnLoad: false } : null;
    const overlayHash = createHash('sha256')
      .update(
        JSON.stringify({
          mode: 'overlay_only',
          mcpIds: mcpRes.resolvedIds,
          skillIds: skillRes.resolvedIds,
          hint,
        })
      )
      .digest('hex')
      .slice(0, 12);
    return {
      mode: 'overlay_only',
      target: '',
      description: '动态热挂载叠加层',
      source: 'overlay',
      toolCount: 0,
      hasSubagentTool: false,
      hasDynamicOverlay: true,
      mountedMcpIds: mcpRes.resolvedIds,
      mountedSkillIds: skillRes.resolvedIds,
      profileHash: overlayHash,
      customAgentSpec: null,
      singleMixinConfig: null,
      orcMixinConfig: null,
      discoveryConfig: hasDiscovery ? discoveryConfig : null,
      mcpToolConfig,
      hintText: hint,
      orcPromptCustomization: null,
    };
  }

  const baseSpec = baseProfile.customAgentSpec;
  const basePrompt = String(baseSpec?.customAgent?.systemPromptSections?.[0]?.content || '');
  const promptWithHint = appendHintToPromptContent(basePrompt, hint);
  const baseTools = Array.isArray(baseSpec?.customAgent?.toolNames)
    ? baseSpec.customAgent.toolNames.filter((t) => t && t !== 'call_mcp_tool' && t !== 'mcp_loader')
    : [];

  const customAgentSpec = {
    ...baseSpec,
    customAgent: {
      ...baseSpec.customAgent,
      toolNames: baseTools,
      systemPromptSections: [{ title: 'System Prompt', content: promptWithHint }],
    },
  };

  const singlePromptSections = [{ custom: { title: 'System Prompt', content: promptWithHint } }];
  if (hasSkills) singlePromptSections.push({ builtinName: 'skills' });
  if (hasMcps) singlePromptSections.push({ builtinName: 'mcp_servers' });

  const singleMixinConfig = {
    promptSections: singlePromptSections,
    tools: baseTools.map((name) => ({ name, builtin: true })),
    preInvocationHooks: [{ name: 'context_summary', builtin: true }],
  };

  const orcTools = Array.from(new Set([...baseTools, 'enter_plan_mode', 'exit_plan_mode']));
  const orcPromptSections = [
    { custom: { title: 'System Prompt', content: promptWithHint } },
    { builtinName: 'plan_execute_protocol' },
  ];
  if (hasSkills) orcPromptSections.push({ builtinName: 'skills' });
  if (hasMcps) orcPromptSections.push({ builtinName: 'mcp_servers' });

  const orcMixinConfig = {
    promptSections: orcPromptSections,
    tools: orcTools.map((name) => ({ name, builtin: true })),
    preInvocationHooks: [
      { name: 'context_summary', builtin: true },
      { name: 'plan_mode_review', builtin: true },
    ],
    preToolHooks: [{ name: 'plan_mode_gate', builtin: true }],
  };

  const allAgents = [
    ...(agents?.customAgents || []),
    ...(agents?.builtinTemplates || []),
    ...(agents?.externalAgents || []),
  ];
  const agentMeta = allAgents.find((a) => String(a?.name || '').toLowerCase() === baseProfile.target);
  const inheritMcp = Boolean(agentMeta?.inheritMcp);
  const mcpToolConfig = hasMcps
    ? { forceDisable: false, nonBlockingTurnLoad: false }
    : !inheritMcp
      ? { forceDisable: true }
      : null;

  const orcPromptCustomization = {
    ...baseProfile.orcPromptCustomization,
    replacePromptSections: (baseProfile.orcPromptCustomization?.replacePromptSections || []).map((s) =>
      s.title === 'identity' && hint ? { ...s, content: appendHintToPromptContent(s.content, hint) } : s
    ),
  };

  const hasDynamicOverlay = hasMcps || hasSkills;
  const profileHash = createHash('sha256')
    .update(
      JSON.stringify({
        target: baseProfile.target,
        baseHash: baseProfile.profileHash,
        mcpIds: mcpRes.resolvedIds,
        skillIds: skillRes.resolvedIds,
        hint,
      })
    )
    .digest('hex')
    .slice(0, 12);

  return {
    mode: 'swap',
    target: baseProfile.target,
    description: baseProfile.description,
    source: baseProfile.source,
    toolCount: baseTools.length,
    hasSubagentTool: baseProfile.hasSubagentTool,
    hasDynamicOverlay,
    mountedMcpIds: mcpRes.resolvedIds,
    mountedSkillIds: skillRes.resolvedIds,
    profileHash,
    customAgentSpec,
    singleMixinConfig,
    orcMixinConfig,
    discoveryConfig: hasDiscovery ? discoveryConfig : null,
    mcpToolConfig,
    hintText: hint,
    orcPromptCustomization,
  };
}

export function buildSwapRuntimeBundle(globalTarget = '', env = process.env) {
  const store = loadSessionMounts(env);
  const inventory = collectContextInventory(env);
  const agents = listStudioAgents(env, inventory);
  const deps = { inventory, agents };
  const safeGlobal = sanitizeSwapTarget(globalTarget);

  const globalDefault =
    safeGlobal || store.aiSelfMountHintEnabled
      ? compileMountProfile(
          {
            kernelTarget: safeGlobal,
            aiSelfMountHintEnabled: store.aiSelfMountHintEnabled,
          },
          env,
          deps
        )
      : null;

  let pendingNewConv = null;
  if (store.pendingNewConv) {
    const p = store.pendingNewConv;
    const explicitOff = p.kernel === 'off';
    const effKernel = explicitOff ? '' : p.kernel || safeGlobal;
    pendingNewConv = compileMountProfile(
      {
        kernelTarget: effKernel,
        explicitOff,
        mcpIds: p.mcpIds,
        skillIds: p.skillIds,
        aiSelfMountHintEnabled: store.aiSelfMountHintEnabled,
      },
      env,
      deps
    );
  }

  const byConv = {};
  const entries = Object.entries(store.conversations || {})
    .sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0))
    .slice(0, MAX_BUNDLE_CONVS);

  for (const [cid, ent] of entries) {
    const explicitOff = ent.kernel === 'off';
    const effKernel = explicitOff ? '' : ent.kernel || safeGlobal;
    const compiled = compileMountProfile(
      {
        kernelTarget: effKernel,
        explicitOff,
        mcpIds: ent.mcpIds,
        skillIds: ent.skillIds,
        aiSelfMountHintEnabled: store.aiSelfMountHintEnabled,
      },
      env,
      deps
    );
    if (compiled) byConv[cid] = compiled;
  }

  const bundleHash = createHash('sha256')
    .update(
      JSON.stringify({
        g: globalDefault?.profileHash || '',
        p: pendingNewConv?.profileHash || '',
        c: Object.entries(byConv).map(([k, v]) => [k, v.profileHash]),
        h: store.aiSelfMountHintEnabled,
      })
    )
    .digest('hex')
    .slice(0, 12);

  return {
    version: '1.8.0',
    globalDefault,
    pendingNewConv,
    byConv,
    bundleHash,
  };
}

export function buildPublicMountsSnapshot(convId = '', globalTarget = '', env = process.env) {
  const store = loadSessionMounts(env);
  const conv = getEffectiveConvMount(convId, env);
  const inventory = collectContextInventory(env);
  const agents = listStudioAgents(env, inventory);
  const safeGlobal = sanitizeSwapTarget(globalTarget);

  const effectiveKernel = conv.kernel === 'off' ? 'off' : conv.kernel || safeGlobal || '';

  return {
    conversationId: String(convId || '').trim(),
    globalDefaultKernel: safeGlobal,
    convKernel: conv.kernel,
    effectiveKernel,
    hasConvOverride: conv.hasOverride,
    isPendingNewConv: conv.isPending,
    mountedMcpIds: conv.mcpIds,
    mountedSkillIds: conv.skillIds,
    aiSelfMountHintEnabled: store.aiSelfMountHintEnabled,
    aiAutoContinueEnabled: store.aiAutoContinueEnabled,
    availableKernels: (agents?.launchable || [])
      .filter((a) => a && a.name && a.name !== 'main')
      .map((a) => ({
        name: a.name,
        source: a.source || 'managed',
        description: a.description || a.name,
        estTokens: Number(a.estTokens || 0),
      })),
    availableMcps: (inventory?.mcpServers || []).map((m) => ({
      id: m.id,
      name: m.name,
      transport: m.transport,
      sourceLabel: m.sourceLabel,
      globallyEnabled: Boolean(m.globallyEnabled),
      toolCount: Number(m.toolCount || 0),
      summary: m.summary || '',
    })),
    availableSkills: (inventory?.skills || []).map((s) => ({
      id: s.id,
      name: s.name,
      source: s.source,
      sourceLabel: s.sourceLabel,
      desc: s.desc || '',
      activeByDefault: Boolean(s.activeByDefault),
    })),
  };
}
