/**
 * 本机初始上下文全景只读盘点与自定义主代理 Token 预算估算器。
 *
 * 安全红线：
 * 1. 对外返回的盘点对象严格脱敏，绝不暴露 mcp_config.json 中的 env 值、headers 凭据或任何明文 Token；
 * 2. 仅 collectRawMcpCatalog() 供后端 agent_factory.mjs 本地装配 ~/.gemini/config/agents/*.md 使用。
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { PLUGIN_ROOT, estimateTokens } from './core_state.mjs';
import {
  BUILTIN_TOOL_CATALOG,
  BUILTIN_TOOL_GROUPS,
  DEFAULT_SYSTEM_COMPONENTS,
  HOST_FIXED_OVERHEAD,
  TOOL_PRESETS,
  collectRawMcpCatalog,
  normalizePathKey,
  readSkillMeta,
  resolveGeminiDir,
  resolveGlobalAgentsDir,
  safeFileBytes,
  safeListDir,
  safeReadJson,
  toPosixPath,
} from './context_catalog.mjs';

export {
  BUILTIN_TOOL_CATALOG,
  BUILTIN_TOOL_GROUPS,
  DEFAULT_SYSTEM_COMPONENTS,
  HOST_FIXED_OVERHEAD,
  TOOL_PRESETS,
  collectRawMcpCatalog,
  normalizePathKey,
  resolveGeminiDir,
  resolveGlobalAgentsDir,
};

/**
 * 脱敏盘点本机所有影响初始上下文的配置项，安全供 HTTP API / 前端展示使用。
 */
export function collectContextInventory(env = process.env) {
  const geminiDir = resolveGeminiDir(env);
  const cfgDir = path.join(geminiDir, 'config');
  const configJson = safeReadJson(path.join(cfgDir, 'config.json')) || {};
  const pluginToggles = configJson.plugins || {};

  // 1. 脱敏 MCP 列表（彻底剥离 rawConfig / env / headers）
  const mcpServers = collectRawMcpCatalog(env).map(({ rawConfig: _drop, ...safe }) => safe);

  // 2. Rules 盘点
  const rules = [];
  const globalAgentsMd = path.join(cfgDir, 'AGENTS.md');
  if (existsSync(globalAgentsMd)) {
    try {
      const text = readFileSync(globalAgentsMd, 'utf8');
      rules.push({
        id: 'global:AGENTS.md',
        label: '全局 AGENTS.md（本机 AI 全局规范）',
        path: toPosixPath(globalAgentsMd),
        source: 'global',
        bytes: Buffer.byteLength(text, 'utf8'),
        estTokens: estimateTokens(text),
        activeByDefault: true,
      });
    } catch {
      // 降级容错：AGENTS.md 不可读时跳过，不中断全景盘点
    }
  }

  // 3. Skills 盘点（全局 + 插件 + 官方内置只读摘要）
  const skills = [];
  for (const ent of safeListDir(path.join(cfgDir, 'skills'))) {
    if (!ent.isDirectory()) continue;
    const skillDir = path.join(cfgDir, 'skills', ent.name);
    const skillMd = path.join(skillDir, 'SKILL.md');
    if (!existsSync(skillMd)) continue;
    const meta = readSkillMeta(skillMd);
    skills.push({
      id: `global:${ent.name}`,
      name: ent.name,
      path: toPosixPath(skillDir),
      source: 'global',
      sourceLabel: '全局 Skill',
      desc: meta.desc,
      estTokens: meta.estTokens,
      activeByDefault: true,
      selectable: true,
    });
  }

  // 4. 插件盘点（提取插件内的 Rules / Skills / Hooks）
  const plugins = [];
  const hooks = [];
  const pluginsDir = path.join(cfgDir, 'plugins');
  for (const ent of safeListDir(pluginsDir)) {
    if (!ent.isDirectory()) continue;
    const dir = path.join(pluginsDir, ent.name);
    const manifest = safeReadJson(path.join(dir, 'plugin.json')) || {};
    const enabled =
      pluginToggles[ent.name]?.enabled !== undefined
        ? Boolean(pluginToggles[ent.name].enabled)
        : !manifest.disabled;
    const displayName = manifest.displayName || manifest.name || ent.name;

    let ruleCount = 0;
    for (const r of safeListDir(path.join(dir, 'rules'))) {
      if (!r.isFile() || !r.name.endsWith('.md')) continue;
      ruleCount += 1;
      const rPath = path.join(dir, 'rules', r.name);
      const bytes = safeFileBytes(rPath);
      rules.push({
        id: `plugin:${ent.name}:${r.name}`,
        label: `${displayName} / ${r.name}`,
        path: toPosixPath(rPath),
        source: `plugin:${ent.name}`,
        bytes,
        estTokens: Math.max(30, Math.round(bytes / 3.5)),
        activeByDefault: enabled,
      });
    }

    let skillCount = 0;
    for (const s of safeListDir(path.join(dir, 'skills'))) {
      if (!s.isDirectory()) continue;
      const sDir = path.join(dir, 'skills', s.name);
      const sMd = path.join(sDir, 'SKILL.md');
      if (!existsSync(sMd)) continue;
      skillCount += 1;
      const meta = readSkillMeta(sMd);
      skills.push({
        id: `plugin:${ent.name}:${s.name}`,
        name: s.name,
        path: toPosixPath(sDir),
        source: `plugin:${ent.name}`,
        sourceLabel: `插件 ${displayName}`,
        desc: meta.desc,
        estTokens: meta.estTokens,
        activeByDefault: enabled,
        selectable: true,
      });
    }

    const hooksPath = path.join(dir, 'hooks.json');
    const hasHooks = existsSync(hooksPath);
    if (hasHooks) {
      hooks.push({
        id: `plugin:${ent.name}:hooks`,
        label: `${displayName} 钩子 (hooks.json)`,
        path: toPosixPath(hooksPath),
        pluginDir: ent.name,
        activeByDefault: enabled,
      });
    }

    plugins.push({
      dirName: ent.name,
      displayName,
      enabled,
      ruleCount,
      skillCount,
      hasHooks,
      mcpCount: mcpServers.filter((m) => m.source === `plugin:${ent.name}`).length,
    });
  }

  // 若运行在工作区测试且插件未安装到模拟目录，确保本插件 hooks.json 始终可选
  const selfHooksPath = toPosixPath(path.join(PLUGIN_ROOT, 'hooks.json'));
  if (!hooks.some((h) => h.pluginDir === 'gemini-rp-studio') && existsSync(path.join(PLUGIN_ROOT, 'hooks.json'))) {
    hooks.push({
      id: 'plugin:gemini-rp-studio:hooks',
      label: 'RP Studio 钩子 (hooks.json)',
      path: selfHooksPath,
      pluginDir: 'gemini-rp-studio',
      activeByDefault: true,
    });
  }

  // 5. 官方内置技能统计（仅供全景面板展示）
  const builtinSkillsDir = path.join(geminiDir, 'antigravity', 'builtin', 'skills');
  const builtinSkillNames = safeListDir(builtinSkillsDir)
    .filter((d) => d.isDirectory())
    .map((d) => d.name);

  const hostFloorTokens = HOST_FIXED_OVERHEAD.reduce((s, x) => s + x.estTokens, 0);
  const defaultSystemTokens = DEFAULT_SYSTEM_COMPONENTS.reduce((s, x) => s + x.estTokens, 0);
  const defaultToolsTokens = BUILTIN_TOOL_CATALOG.reduce((s, x) => s + x.estTokens, 0) - 180;
  const activeRulesTokens = rules
    .filter((r) => r.activeByDefault)
    .reduce((s, x) => s + x.estTokens, 0);
  const activeSkillsTokens =
    skills.filter((sk) => sk.activeByDefault).reduce((s, x) => s + x.estTokens, 0) +
    builtinSkillNames.length * 75;
  const activeMcpTokens = mcpServers.reduce(
    (s, m) => s + (m.globallyEnabled ? m.estimatedTokens : m.source === 'global' ? 12 : 0),
    0
  );

  return {
    geminiDir: toPosixPath(geminiDir),
    globalAgentsDir: toPosixPath(resolveGlobalAgentsDir(env)),
    hostFixedOverhead: HOST_FIXED_OVERHEAD,
    defaultSystemComponents: DEFAULT_SYSTEM_COMPONENTS,
    toolGroups: BUILTIN_TOOL_GROUPS,
    builtinTools: BUILTIN_TOOL_CATALOG,
    toolPresets: TOOL_PRESETS,
    mcpServers,
    rules,
    skills,
    builtinSkillCount: builtinSkillNames.length,
    hooks,
    plugins,
    defaultAgentSummary: {
      totalEstTokens:
        hostFloorTokens +
        defaultSystemTokens +
        defaultToolsTokens +
        activeRulesTokens +
        activeSkillsTokens +
        activeMcpTokens,
      breakdown: {
        hostFloor: hostFloorTokens,
        defaultSystem: defaultSystemTokens,
        tools: defaultToolsTokens,
        mcp: activeMcpTokens,
        rules: activeRulesTokens,
        skills: activeSkillsTokens,
      },
    },
  };
}

/**
 * 实时计算任意自定义主代理配置的预计首轮初始上下文 Token 预算。
 */
export function estimateAgentContextBudget(draft = {}, inventory = null) {
  const inv = inventory || collectContextInventory();
  const hostFloor = HOST_FIXED_OVERHEAD.reduce((s, x) => s + x.estTokens, 0);
  const defaultSystem = draft.excludeDefaultComponents
    ? 0
    : DEFAULT_SYSTEM_COMPONENTS.reduce((s, x) => s + x.estTokens, 0);
  const customBody = estimateTokens(String(draft.body || '').trim());

  const toolMap = new Map(BUILTIN_TOOL_CATALOG.map((t) => [t.name, t.estTokens]));
  const selectedTools = Array.isArray(draft.tools) ? draft.tools : [];
  let toolsTokens = 0;
  for (const name of new Set(selectedTools)) {
    if (name === 'manage_task') continue;
    toolsTokens += toolMap.get(name) || 160;
  }

  const mcpMap = new Map((inv.mcpServers || []).map((m) => [m.id, m]));
  const selectedMcp = Array.isArray(draft.mcpServerIds) ? draft.mcpServerIds : [];
  let mcpTokens = 0;
  if (draft.inheritMcp) {
    for (const m of inv.mcpServers || []) {
      if (m.globallyEnabled) mcpTokens += m.estimatedTokens;
    }
  }
  for (const id of new Set(selectedMcp)) {
    const m = mcpMap.get(id);
    if (!m) continue;
    if (draft.inheritMcp && m.globallyEnabled) continue;
    mcpTokens += m.estimatedTokens;
  }

  const ruleMap = new Map((inv.rules || []).map((r) => [normalizePathKey(r.path), r]));
  const skillMap = new Map((inv.skills || []).map((sk) => [normalizePathKey(sk.path), sk]));
  let rulesTokens = 0;
  let skillsTokens = 0;
  if (draft.inheritCustomizations) {
    rulesTokens = (inv.rules || [])
      .filter((r) => r.activeByDefault)
      .reduce((s, x) => s + x.estTokens, 0);
    skillsTokens =
      (inv.skills || [])
        .filter((sk) => sk.activeByDefault)
        .reduce((s, x) => s + x.estTokens, 0) +
      Number(inv.builtinSkillCount || 0) * 75;
  }
  const seenRules = new Set();
  for (const p of Array.isArray(draft.rules) ? draft.rules : []) {
    const key = normalizePathKey(p);
    if (!key || seenRules.has(key)) continue;
    seenRules.add(key);
    const item = ruleMap.get(key);
    if (draft.inheritCustomizations && item?.activeByDefault) continue;
    rulesTokens += item ? item.estTokens : 180;
  }
  const seenSkills = new Set();
  for (const p of Array.isArray(draft.skills) ? draft.skills : []) {
    const key = normalizePathKey(p);
    if (!key || seenSkills.has(key)) continue;
    seenSkills.add(key);
    const item = skillMap.get(key);
    if (draft.inheritCustomizations && item?.activeByDefault) continue;
    skillsTokens += item ? item.estTokens : 60;
  }

  const hooksSelected = Array.isArray(draft.hooks) && draft.hooks.length > 0;
  const linked = String(draft.linkedProfile || 'keep');
  const hooksTokens =
    hooksSelected && linked === 'rp_lite'
      ? 185
      : hooksSelected && linked === 'rp_full'
        ? 460
        : 0;

  const total =
    hostFloor +
    defaultSystem +
    customBody +
    toolsTokens +
    mcpTokens +
    rulesTokens +
    skillsTokens +
    hooksTokens;

  return {
    total,
    breakdown: {
      hostFloor,
      defaultSystem,
      customBody,
      tools: toolsTokens,
      mcp: mcpTokens,
      rules: rulesTokens,
      skills: skillsTokens,
      hooks: hooksTokens,
    },
  };
}
