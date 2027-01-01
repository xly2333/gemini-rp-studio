/**
 * 自定义主代理与模式工坊引擎 (Agent Factory)。
 *
 * 职责：
 * 1. 将用户勾选的工具、MCP、规则、技能、钩子与默认系统组件开关编译为 ~/.gemini/config/agents/<name>.md；
 * 2. 在 PLUGIN_DATA/custom_agents.json 维护托管索引与联动 RP Profile 配置；
 * 3. MCP 的 env / headers 仅在后端本地从原始 mcp_config.json 读取装配，绝不经前端传递或回显。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  expandAgentPath,
  normalizePathKey,
  stripAttachedContextBlock,
  writeTextAtomic,
} from './agent_context_attach.mjs';
import {
  MANAGED_MARKER,
  hasFrontmatterManagedMarker,
  parseAgentMarkdown,
  redactMcpEntry,
  renderAgentMarkdown,
} from './agent_markdown.mjs';
import {
  BUILTIN_TOOL_CATALOG,
  collectContextInventory,
  collectRawMcpCatalog,
  estimateAgentContextBudget,
  resolveGlobalAgentsDir,
} from './context_inventory.mjs';
import {
  PLUGIN_ROOT,
  resolveDataDir,
  sleepSyncMs,
  withFileLock,
  writeJsonAtomic,
} from './state_io.mjs';

export { MANAGED_MARKER, hasFrontmatterManagedMarker, parseAgentMarkdown, renderAgentMarkdown };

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

const VALID_TOOL_SET = new Set(BUILTIN_TOOL_CATALOG.map((t) => t.name));
const TRANSIENT_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EAGAIN', 'EMFILE', 'ENFILE']);

function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

function getIndexPath(env = process.env) {
  return path.join(resolveDataDir(env), 'custom_agents.json');
}

function backupCorruptIndex(indexPath) {
  try {
    renameSync(indexPath, `${indexPath}.corrupt.${Date.now()}.bak`);
  } catch {
    // best-effort backup
  }
}

function loadManagedIndex(env = process.env, { allowTransientFallback = false } = {}) {
  const indexPath = getIndexPath(env);
  let raw = '';
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      raw = readFileSync(indexPath, 'utf8');
      lastErr = null;
      break;
    } catch (err) {
      if (err?.code === 'ENOENT') return { version: 1, agents: {} };
      lastErr = err;
      if (TRANSIENT_FS_CODES.has(err?.code)) {
        sleepSyncMs(15 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  if (lastErr) {
    if (allowTransientFallback) return { version: 1, agents: {} };
    throw lastErr;
  }
  try {
    const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    const parsed = JSON.parse(clean);
    if (!parsed || typeof parsed !== 'object' || !parsed.agents || typeof parsed.agents !== 'object') {
      backupCorruptIndex(indexPath);
      return { version: 1, agents: {} };
    }
    return { version: 1, agents: { ...parsed.agents } };
  } catch (err) {
    if (err instanceof SyntaxError) {
      backupCorruptIndex(indexPath);
      return { version: 1, agents: {} };
    }
    throw err;
  }
}

function saveManagedIndex(indexObj, env = process.env) {
  const indexPath = getIndexPath(env);
  mkdirSync(path.dirname(indexPath), { recursive: true });
  writeJsonAtomic(indexPath, { version: 1, agents: indexObj.agents || {} }, 0o600);
}

function buildAllowedPathMap(items) {
  const map = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const canonical = toPosix(String(item?.path || '').trim());
    if (!canonical) continue;
    const key = normalizePathKey(canonical);
    if (key && !map.has(key)) map.set(key, canonical);
  }
  return map;
}

function toLaunchEntry(agent, source) {
  return {
    name: agent.name,
    description: agent.description,
    source,
    linkedProfile: source === 'external' ? 'keep' : agent.linkedProfile,
    estTokens: agent.budget.total,
  };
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
    templates.push({ ...draft, budget: estimateAgentContextBudget(draft, inventory) });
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
  const allowedRules = buildAllowedPathMap(inventory.rules);
  const allowedSkills = buildAllowedPathMap(inventory.skills);
  const allowedHooks = buildAllowedPathMap(inventory.hooks);

  const sanitizeWhitelistedPaths = (list, allowedMap) => {
    const seen = new Set();
    const out = [];
    for (const raw of Array.isArray(list) ? list : []) {
      const s = toPosix(String(raw || '').trim());
      if (!s || s.includes('\n') || s.includes('\r') || s.includes('\0')) continue;
      const expanded = expandAgentPath(s, { agentsDir, env });
      if (!expanded) continue;
      const key = normalizePathKey(expanded);
      const canonical = allowedMap.get(key);
      if (!canonical || seen.has(key)) continue;
      seen.add(key);
      out.push(canonical);
    }
    return out;
  };

  const rules = sanitizeWhitelistedPaths(input?.rules, allowedRules);
  const skills = sanitizeWhitelistedPaths(input?.skills, allowedSkills);
  const hooks = sanitizeWhitelistedPaths(input?.hooks, allowedHooks);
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
  const index = loadManagedIndex(env, { allowTransientFallback: true });

  const customMap = new Map();
  const externalMap = new Map();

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
      if (!key || RESERVED_AGENT_NAMES.has(key)) continue;

      // 磁盘 frontmatter 托管标记为最终权威，陈旧索引绝不提升外部代理为托管
      if (parsed.managed) {
        const indexed = index.agents[key];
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
        if (!customMap.has(key) || fallbackName === key) {
          customMap.set(key, { ...merged, budget: estimateAgentContextBudget(merged, inventory) });
        }
      } else if (parsed.mainAgent !== false) {
        if (!externalMap.has(key) || fallbackName === key) {
          externalMap.set(key, {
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
  }

  const customAgents = Array.from(customMap.values()).sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || a.name.localeCompare(b.name)
  );
  const externalAgents = Array.from(externalMap.entries())
    .filter(([k]) => !customMap.has(k))
    .map(([, v]) => v)
    .sort((a, b) => a.name.localeCompare(b.name));

  const launchable = [];
  const launchSeen = new Set();
  const addLaunchGroup = (items, source) => {
    for (const a of items) {
      if (!a.name || launchSeen.has(a.name)) continue;
      launchSeen.add(a.name);
      launchable.push(toLaunchEntry(a, source));
    }
  };
  addLaunchGroup(builtinTemplates, 'builtin');
  addLaunchGroup(customAgents, 'custom');
  addLaunchGroup(externalAgents, 'external');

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
    if (existsSync(targetPath)) {
      const existingRaw = readFileSync(targetPath, 'utf8');
      if (!hasFrontmatterManagedMarker(existingRaw)) {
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

    const redactedMcpEntries = resolvedMcpEntries.map(redactMcpEntry);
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
    if (!hasFrontmatterManagedMarker(content)) {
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
  const { builtinTemplates, customAgents, externalAgents } = listStudioAgents(env);
  const map = new Map([
    [
      'main',
      { name: 'main', description: '标准全量编程主代理', source: 'host', linkedProfile: 'tech' },
    ],
  ]);
  const addGroup = (items, source) => {
    for (const a of items) {
      if (!a.name || map.has(a.name)) continue;
      map.set(a.name, toLaunchEntry(a, source));
    }
  };
  addGroup(builtinTemplates, 'builtin');
  addGroup(customAgents, 'custom');
  addGroup(externalAgents, 'external');
  return map;
}
