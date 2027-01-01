/**
 * 自定义主代理与模式工坊引擎 (Agent Factory)。
 *
 * 职责：
 * 1. 将用户勾选的工具、MCP、规则、技能、钩子与默认系统组件开关编译为 ~/.gemini/config/agents/<name>.md；
 * 2. 在 PLUGIN_DATA/custom_agents.json 维护托管索引与联动 RP Profile 配置；
 * 3. MCP 的 env / headers 仅在后端本地从原始 mcp_config.json 读取装配，绝不经前端传递或回显。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  buildAttachedContextBlock,
  expandAgentPath,
  formatManagedRulesComment,
  MANAGED_RULES_PREFIX,
  parseManagedRulesComment,
  pushYamlStringList,
  stripAttachedContextBlock,
  toAgentFrontmatterPath,
  writeTextAtomic,
  yamlScalar,
} from './agent_context_attach.mjs';
import {
  BUILTIN_TOOL_CATALOG,
  collectContextInventory,
  collectRawMcpCatalog,
  estimateAgentContextBudget,
  resolveGlobalAgentsDir,
} from './context_inventory.mjs';
import { PLUGIN_ROOT, resolveDataDir, withFileLock, writeJsonAtomic } from './state_io.mjs';

export const AGENT_NAME_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
export const BUILTIN_RP_AGENTS = ['rp-pure', 'rp-worldbook'];
export const RESERVED_AGENT_NAMES = new Set([
  'main',
  'default',
  'self',
  'research',
  'browser',
  'image-generator',
  ...BUILTIN_RP_AGENTS,
]);
export const VALID_AGENT_MODELS = ['inherit', 'flash_lite', 'flash', 'pro'];
export const VALID_LINKED_PROFILES = ['keep', 'tech', 'rp_lite', 'rp_full'];
export const MANAGED_MARKER = '# managed-by: rp-studio-agent-factory';

const VALID_TOOL_SET = new Set(BUILTIN_TOOL_CATALOG.map((t) => t.name));

function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

function getIndexPath(env = process.env) {
  return path.join(resolveDataDir(env), 'custom_agents.json');
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!existsSync(filePath)) return fallback;
    const raw = readFileSync(filePath, 'utf8');
    const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    return JSON.parse(clean);
  } catch {
    return fallback;
  }
}

function loadManagedIndex(env = process.env) {
  const raw = readJsonSafe(getIndexPath(env), null);
  if (!raw || typeof raw !== 'object' || !raw.agents || typeof raw.agents !== 'object') {
    return { version: 1, agents: {} };
  }
  return { version: 1, agents: { ...raw.agents } };
}

function saveManagedIndex(indexObj, env = process.env) {
  const indexPath = getIndexPath(env);
  mkdirSync(path.dirname(indexPath), { recursive: true });
  writeJsonAtomic(
    indexPath,
    {
      version: 1,
      agents: indexObj.agents || {},
    },
    0o600
  );
}

/**
 * 将规范化后的主代理配置渲染为严格合法的 Antigravity agents/*.md 文档。
 */
export function renderAgentMarkdown(spec, resolvedMcpEntries = [], options = {}) {
  const { agentsDir = '', env = process.env } = options || {};
  const excludeDefaults = Boolean(spec.excludeDefaultComponents);

  const serializedRules = (Array.isArray(spec.rules) ? spec.rules : [])
    .map((p) => toAgentFrontmatterPath(p, { agentsDir, env }))
    .filter(Boolean);
  const serializedSkills = (Array.isArray(spec.skills) ? spec.skills : [])
    .map((p) => toAgentFrontmatterPath(p, { agentsDir, env }))
    .filter(Boolean);
  const serializedHooks = (Array.isArray(spec.hooks) ? spec.hooks : [])
    .map((p) => toAgentFrontmatterPath(p, { agentsDir, env }))
    .filter(Boolean);

  const lines = [
    '---',
    MANAGED_MARKER,
    `name: ${yamlScalar(spec.name)}`,
    `description: ${yamlScalar(spec.description)}`,
    `mainAgent: ${spec.mainAgent !== false}`,
    `subagent: ${Boolean(spec.subagent)}`,
    `excludeDefaultComponents: ${excludeDefaults}`,
    `inheritCustomizations: ${Boolean(spec.inheritCustomizations)}`,
    `inheritMcp: ${Boolean(spec.inheritMcp)}`,
  ];

  if (excludeDefaults && serializedRules.length > 0) {
    lines.push(formatManagedRulesComment(serializedRules));
  }

  if (spec.model && spec.model !== 'inherit') {
    lines.push(`model: ${yamlScalar(spec.model)}`);
  }

  pushYamlStringList(lines, 'tools', spec.tools, true);
  if (!excludeDefaults) {
    pushYamlStringList(lines, 'rules', serializedRules, false);
  }
  pushYamlStringList(lines, 'skills', serializedSkills, false);
  pushYamlStringList(lines, 'hooks', serializedHooks, true);
  pushYamlStringList(lines, 'plugins', spec.plugins, false);

  if (Array.isArray(resolvedMcpEntries) && resolvedMcpEntries.length > 0) {
    lines.push('mcpServers:');
    for (const srv of resolvedMcpEntries) {
      lines.push(`  - name: ${yamlScalar(srv.name)}`);
      if (srv.command) {
        lines.push(`    command: ${yamlScalar(srv.command)}`);
      }
      if (Array.isArray(srv.args) && srv.args.length > 0) {
        lines.push('    args:');
        for (const a of srv.args) {
          lines.push(`      - ${yamlScalar(a)}`);
        }
      }
      if (srv.env && typeof srv.env === 'object' && Object.keys(srv.env).length > 0) {
        lines.push('    env:');
        for (const [k, v] of Object.entries(srv.env)) {
          lines.push(`      ${yamlScalar(k)}: ${yamlScalar(String(v))}`);
        }
      }
      if (srv.url) {
        lines.push(`    url: ${yamlScalar(srv.url)}`);
      }
      if (srv.headers && typeof srv.headers === 'object' && Object.keys(srv.headers).length > 0) {
        lines.push('    headers:');
        for (const [k, v] of Object.entries(srv.headers)) {
          lines.push(`      ${yamlScalar(k)}: ${yamlScalar(String(v))}`);
        }
      }
      lines.push('    disabled: false');
    }
  }

  lines.push('---', '');
  const cleanBody =
    stripAttachedContextBlock(spec.body) ||
    '# Custom Primary Agent\nRespond clearly according to the user request.';
  lines.push(cleanBody);

  if (excludeDefaults) {
    const attached = buildAttachedContextBlock(spec, { agentsDir, env });
    if (attached) {
      lines.push('', attached);
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * 轻量解析 agents/*.md（用于内置模板只读展示与识别非托管外部代理）。
 */
export function parseAgentMarkdown(rawText, fallbackName = '', options = {}) {
  const { agentsDir = '', env = process.env } = options || {};
  const norm = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const m = norm.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const fmText = m ? m[1] : '';
  const body = stripAttachedContextBlock(m ? m[2] : norm);

  const parseScalar = (s) => {
    const t = String(s || '').trim();
    if (t === 'true') return true;
    if (t === 'false') return false;
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
      try {
        return t.startsWith('"') ? JSON.parse(t) : t.slice(1, -1);
      } catch {
        return t.slice(1, -1);
      }
    }
    return t;
  };

  const out = {
    name: fallbackName,
    description: '',
    mainAgent: true,
    subagent: false,
    excludeDefaultComponents: false,
    inheritCustomizations: true,
    inheritMcp: true,
    model: 'inherit',
    tools: [],
    rules: [],
    skills: [],
    hooks: [],
    plugins: [],
    mcpServerIds: [],
    managed: fmText.includes(MANAGED_MARKER),
    body,
  };

  let curListKey = '';
  for (const line of fmText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(MANAGED_RULES_PREFIX) || trimmed.startsWith('#')) continue;
    if (line.startsWith('  - ') && curListKey) {
      if (curListKey === 'mcpServers') {
        const nm = trimmed.match(/^- name:\s*(.+)$/);
        if (nm) out.mcpServerIds.push(String(parseScalar(nm[1])));
      } else if (Array.isArray(out[curListKey])) {
        out[curListKey].push(String(parseScalar(trimmed.slice(2))));
      }
      continue;
    }
    if (line.startsWith(' ')) continue;
    curListKey = '';
    const kv = line.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, rawVal] = kv;
    const val = rawVal.trim();
    if (val === '[]') {
      if (Array.isArray(out[key])) out[key] = [];
      continue;
    }
    if (val === '') {
      if (Array.isArray(out[key]) || key === 'mcpServers') curListKey = key;
      continue;
    }
    if (key in out && !Array.isArray(out[key])) {
      out[key] = parseScalar(val);
    }
  }

  if (out.rules.length === 0) {
    const managedRules = parseManagedRulesComment(fmText);
    if (managedRules.length > 0) {
      out.rules = managedRules;
    }
  }

  const expandList = (list) =>
    Array.from(
      new Set(
        (Array.isArray(list) ? list : [])
          .map((p) => expandAgentPath(p, { agentsDir, env }))
          .filter(Boolean)
      )
    );

  out.rules = expandList(out.rules);
  out.skills = expandList(out.skills);
  out.hooks = expandList(out.hooks);

  return out;
}

function readBuiltinTemplates(inventory) {
  const agentsDir = path.join(PLUGIN_ROOT, 'agents');
  const selfHooks = toPosix(path.join(PLUGIN_ROOT, 'hooks.json'));
  const templates = [];

  for (const name of BUILTIN_RP_AGENTS) {
    const fp = path.join(agentsDir, `${name}.md`);
    if (!existsSync(fp)) continue;
    const parsed = parseAgentMarkdown(readFileSync(fp, 'utf8'), name, { agentsDir });
    const absSkills = parsed.skills.map((s) =>
      s.startsWith('.') ? toPosix(path.resolve(agentsDir, s)) : s
    );
    const absHooks = parsed.hooks.map((h) => (h.startsWith('.') ? selfHooks : h));
    const draft = {
      ...parsed,
      skills: absSkills,
      hooks: absHooks,
      linkedProfile: 'rp_full',
      readonly: true,
      source: 'builtin',
      filePath: toPosix(fp),
    };
    templates.push({
      ...draft,
      budget: estimateAgentContextBudget(draft, inventory),
    });
  }
  return templates;
}

function normalizeAgentInput(input, inventory, env = process.env) {
  const rawName = String(input?.name || '').trim().toLowerCase();
  if (!AGENT_NAME_RE.test(rawName)) {
    throw new Error('主代理名称须为 2–32 位小写字母、数字、连字符或下划线（如 clean-coder）');
  }
  if (RESERVED_AGENT_NAMES.has(rawName)) {
    throw new Error(`名称 "${rawName}" 为系统或内置模板保留名，请换一个自定义名称`);
  }

  const description = String(input?.description || '').trim() || `自定义主代理 (${rawName})`;
  if (description.length > 260) {
    throw new Error('主代理描述不可超过 260 个字符');
  }
  const body = stripAttachedContextBlock(input?.body);
  if (Buffer.byteLength(body, 'utf8') > 12288) {
    throw new Error('初始系统提示词正文超过 12 KB 上限');
  }

  const model = VALID_AGENT_MODELS.includes(input?.model) ? input.model : 'inherit';
  const linkedProfile = VALID_LINKED_PROFILES.includes(input?.linkedProfile)
    ? input.linkedProfile
    : 'keep';

  const tools = Array.from(
    new Set(
      (Array.isArray(input?.tools) ? input.tools : [])
        .map((t) => String(t || '').trim())
        .filter((t) => VALID_TOOL_SET.has(t))
    )
  );

  const validMcpIds = new Set((inventory.mcpServers || []).map((m) => m.id));
  const mcpServerIds = Array.from(
    new Set(
      (Array.isArray(input?.mcpServerIds) ? input.mcpServerIds : [])
        .map((id) => String(id || '').trim())
        .filter((id) => validMcpIds.has(id))
    )
  );

  const agentsDir = resolveGlobalAgentsDir(env);
  const sanitizePaths = (list) =>
    Array.from(
      new Set(
        (Array.isArray(list) ? list : [])
          .map((p) => toPosix(String(p || '').trim()))
          .filter((p) => p.length > 0 && !p.includes('\n') && !p.includes('\r') && !p.includes('\0'))
          .map((p) => expandAgentPath(p, { agentsDir, env }))
          .filter(Boolean)
      )
    );

  const rules = sanitizePaths(input?.rules);
  const skills = sanitizePaths(input?.skills);
  const hooks = sanitizePaths(input?.hooks);
  const validPlugins = new Set((inventory.plugins || []).map((p) => p.dirName));
  const plugins = Array.from(
    new Set(
      (Array.isArray(input?.plugins) ? input.plugins : [])
        .map((p) => String(p || '').trim())
        .filter((p) => validPlugins.has(p))
    )
  );

  return {
    name: rawName,
    description,
    mainAgent: true,
    subagent: Boolean(input?.subagent),
    excludeDefaultComponents: Boolean(input?.excludeDefaultComponents),
    inheritCustomizations: Boolean(input?.inheritCustomizations),
    inheritMcp: Boolean(input?.inheritMcp),
    model,
    linkedProfile,
    tools,
    mcpServerIds,
    rules,
    skills,
    hooks,
    plugins,
    body: body || '# Custom Primary Agent\nRespond clearly according to the user request.',
  };
}

/**
 * 列出所有内置模板、工坊托管自定义主代理与外部只读主代理。
 */
export function listStudioAgents(env = process.env, inventoryOverride = null) {
  const inventory = inventoryOverride || collectContextInventory(env);
  const builtinTemplates = readBuiltinTemplates(inventory);
  const agentsDir = resolveGlobalAgentsDir(env);
  const index = loadManagedIndex(env);

  const customAgents = [];
  const externalAgents = [];
  const seen = new Set();

  if (existsSync(agentsDir)) {
    for (const ent of readdirSync(agentsDir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
      const fp = path.join(agentsDir, ent.name);
      const fallbackName = ent.name.slice(0, -3).toLowerCase();
      let parsed;
      try {
        parsed = parseAgentMarkdown(readFileSync(fp, 'utf8'), fallbackName, { agentsDir, env });
      } catch {
        continue;
      }
      const key = String(parsed.name || fallbackName).trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);

      const indexed = index.agents[key];
      const isManaged = Boolean(indexed) || parsed.managed;
      if (isManaged) {
        const merged = {
          ...(indexed || {}),
          ...parsed,
          name: key,
          rules: parsed.rules.length > 0 ? parsed.rules : indexed?.rules || [],
          skills: parsed.skills.length > 0 ? parsed.skills : indexed?.skills || [],
          hooks: parsed.hooks.length > 0 ? parsed.hooks : indexed?.hooks || [],
          mcpServerIds:
            Array.isArray(indexed?.mcpServerIds) && indexed.mcpServerIds.length > 0
              ? indexed.mcpServerIds
              : parsed.mcpServerIds,
          linkedProfile: VALID_LINKED_PROFILES.includes(indexed?.linkedProfile)
            ? indexed.linkedProfile
            : 'keep',
          readonly: false,
          managed: true,
          source: 'custom',
          filePath: toPosix(fp),
          updatedAt: indexed?.updatedAt || 0,
        };
        customAgents.push({
          ...merged,
          budget: estimateAgentContextBudget(merged, inventory),
        });
      } else if (parsed.mainAgent !== false) {
        externalAgents.push({
          ...parsed,
          name: key,
          linkedProfile: 'keep',
          readonly: true,
          managed: false,
          source: 'external',
          filePath: toPosix(fp),
          budget: estimateAgentContextBudget(parsed, inventory),
        });
      }
    }
  }

  customAgents.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.name.localeCompare(b.name));
  externalAgents.sort((a, b) => a.name.localeCompare(b.name));

  const launchable = [
    ...builtinTemplates.map((a) => ({
      name: a.name,
      description: a.description,
      source: 'builtin',
      linkedProfile: a.linkedProfile,
      estTokens: a.budget.total,
    })),
    ...customAgents.map((a) => ({
      name: a.name,
      description: a.description,
      source: 'custom',
      linkedProfile: a.linkedProfile,
      estTokens: a.budget.total,
    })),
    ...externalAgents.map((a) => ({
      name: a.name,
      description: a.description,
      source: 'external',
      linkedProfile: 'keep',
      estTokens: a.budget.total,
    })),
  ];

  return {
    agentsDir: toPosix(agentsDir),
    builtinTemplates,
    customAgents,
    externalAgents,
    launchable,
  };
}

/**
 * 新建或更新托管自定义主代理，后端本地装配 MCP 凭据，原子写入 ~/.gemini/config/agents/<name>.md。
 */
export function saveCustomAgent(input, env = process.env) {
  const inventory = collectContextInventory(env);
  const spec = normalizeAgentInput(input, inventory, env);
  const rawMcpMap = new Map(collectRawMcpCatalog(env).map((m) => [m.id, m.rawConfig]));
  const resolvedMcpEntries = spec.mcpServerIds
    .map((id) => rawMcpMap.get(id))
    .filter(Boolean);

  const agentsDir = resolveGlobalAgentsDir(env);
  const targetPath = path.join(agentsDir, `${spec.name}.md`);
  const indexPath = getIndexPath(env);

  return withFileLock(indexPath, () => {
    const index = loadManagedIndex(env);
    if (existsSync(targetPath) && !index.agents[spec.name]) {
      const existingRaw = readFileSync(targetPath, 'utf8');
      if (!existingRaw.includes(MANAGED_MARKER)) {
        throw new Error(
          `目录中已存在非本工坊托管的 "${spec.name}.md"，为防止误覆盖已拒绝写入，请更换名称`
        );
      }
    }

    const markdown = renderAgentMarkdown(spec, resolvedMcpEntries, { agentsDir, env });
    writeTextAtomic(targetPath, markdown, { mode: 0o600 });

    const record = { ...spec, updatedAt: Date.now() };
    index.agents[spec.name] = record;
    saveManagedIndex(index, env);

    const redactedMcpEntries = resolvedMcpEntries.map((m) => ({
      ...m,
      env: m.env
        ? Object.fromEntries(Object.keys(m.env).map((k) => [k, '<redacted-on-preview>']))
        : undefined,
      headers: m.headers
        ? Object.fromEntries(Object.keys(m.headers).map((k) => [k, '<redacted-on-preview>']))
        : undefined,
    }));

    return {
      ok: true,
      agent: {
        ...record,
        readonly: false,
        managed: true,
        source: 'custom',
        filePath: toPosix(targetPath),
        budget: estimateAgentContextBudget(record, inventory),
      },
      markdownPreview: renderAgentMarkdown(spec, redactedMcpEntries, { agentsDir, env }),
    };
  });
}

/**
 * 安全删除托管自定义主代理（严禁删除内置模板或外部手工代理）。
 */
export function deleteCustomAgent(rawName, env = process.env) {
  const name = String(rawName || '').trim().toLowerCase();
  if (!AGENT_NAME_RE.test(name) || RESERVED_AGENT_NAMES.has(name)) {
    throw new Error(`不可删除系统或内置主代理 "${rawName}"`);
  }

  const agentsDir = resolveGlobalAgentsDir(env);
  const targetPath = path.join(agentsDir, `${name}.md`);
  const indexPath = getIndexPath(env);

  return withFileLock(indexPath, () => {
    const index = loadManagedIndex(env);
    const indexed = Boolean(index.agents[name]);
    if (!existsSync(targetPath)) {
      if (indexed) {
        delete index.agents[name];
        saveManagedIndex(index, env);
        return { ok: true, deleted: name };
      }
      throw new Error(`未找到自定义主代理 "${name}"`);
    }
    const content = readFileSync(targetPath, 'utf8');
    if (!indexed && !content.includes(MANAGED_MARKER)) {
      throw new Error(`"${name}.md" 非本工坊创建，已拒绝删除以保护你的外部配置`);
    }
    rmSync(targetPath, { force: true });
    if (indexed) {
      delete index.agents[name];
      saveManagedIndex(index, env);
    }
    return { ok: true, deleted: name };
  });
}

/**
 * 返回当前可由顶部启动栏 / CLI 启动的主代理映射（name -> metadata）。
 */
export function getLaunchableAgentsMap(env = process.env) {
  const { launchable } = listStudioAgents(env);
  const map = new Map();
  map.set('main', {
    name: 'main',
    description: '标准全量编程主代理',
    source: 'host',
    linkedProfile: 'tech',
  });
  for (const item of launchable) {
    map.set(item.name, item);
  }
  return map;
}
