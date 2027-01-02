/**
 * 自定义主代理 YAML Frontmatter 与 Markdown 文档渲染/解析及预览脱敏模块。
 *
 * 拆分自 agent_factory.mjs 以严守单文件 < 16 KB 工程门禁：
 * - renderAgentMarkdown: 将规范化主代理配置渲染为合法的 Antigravity agents/*.md
 * - parseAgentMarkdown: 无损解析主代理 frontmatter、MCP 列表与托管规则/技能注释
 * - hasFrontmatterManagedMarker: 严格校验 YAML frontmatter 独立整行托管标记
 * - redactMcpEntry: 预览前彻底脱敏 MCP 的 env/headers/url/args 敏感字段
 */

import {
  buildAttachedContextBlock,
  expandAgentPath,
  formatManagedRulesComment,
  formatManagedSkillsComment,
  MANAGED_RULES_PREFIX,
  MANAGED_SKILLS_PREFIX,
  normalizePathKey,
  parseManagedRulesComment,
  parseManagedSkillsComment,
  pushYamlStringList,
  stripAttachedContextBlock,
  toAgentFrontmatterPath,
  yamlScalar,
} from './agent_context_attach.mjs';

export const MANAGED_MARKER = '# managed-by: rp-studio-agent-factory';

const SENSITIVE_ARG_FLAG_RE =
  /^--?(?:[a-z0-9_-]*[-_])?(?:token|api[-_]?key|key|secret|pass(?:word|wd)?|pwd|auth(?:orization)?|bearer|credential|cookie)(?:=(.*))?$/i;
const SENSITIVE_ARG_KV_RE =
  /^((?:[A-Za-z0-9_.-]*[-_.])?(?:TOKEN|API_?KEY|KEY|SECRET|PASS(?:WORD|WD)?|AUTH(?:ORIZATION)?|BEARER|CREDENTIAL|COOKIE))=(.*)$/i;
const HEADER_ARG_FLAG_RE = /^(?:-H|--headers?)$/i;
const HEADER_ARG_INLINE_RE = /^(--headers?=|-H)(.+)$/i;

function extractFrontmatterAndBody(rawText) {
  const s = String(rawText || '');
  const clean = s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
  const norm = clean.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const m = norm.match(/^---\n([\s\S]*?)\n---(?:\n([\s\S]*)|$)/);
  if (!m) return { hasFrontmatter: false, fmText: '', bodyText: norm };
  return { hasFrontmatter: true, fmText: m[1], bodyText: m[2] ?? '' };
}

/**
 * 严格校验 YAML frontmatter 内的独立整行托管标记，忽略正文或其他行内子串。
 */
export function hasFrontmatterManagedMarker(rawText) {
  const { hasFrontmatter, fmText } = extractFrontmatterAndBody(rawText);
  if (!hasFrontmatter) return false;
  return fmText.split('\n').some((line) => line.trim() === MANAGED_MARKER);
}

export function redactMcpUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return s;
  try {
    const u = new URL(s);
    const authPart = u.username || u.password ? '<redacted>@' : '';
    const params = [];
    for (const [k] of u.searchParams.entries()) {
      params.push(`${k}=<redacted>`);
    }
    const queryPart = params.length > 0 ? `?${params.join('&')}` : '';
    const hashPart = u.hash ? '#<redacted>' : '';
    return `${u.protocol}//${authPart}${u.host}${u.pathname}${queryPart}${hashPart}`;
  } catch {
    return s
      .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/gi, '$1<redacted>@')
      .replace(/([?&][^=&#\s]+=)([^&#\s]*)/g, '$1<redacted>');
  }
}

export function redactMcpArgs(args) {
  if (!Array.isArray(args)) return undefined;
  const out = [];
  let maskNext = false;
  let maskHeaderNext = false;
  for (const raw of args) {
    const s = String(raw);
    if (maskNext) {
      out.push('<redacted>');
      maskNext = false;
      continue;
    }
    if (maskHeaderNext) {
      const colonIdx = s.indexOf(':');
      out.push(colonIdx >= 0 ? `${s.slice(0, colonIdx + 1)} <redacted>` : '<redacted>');
      maskHeaderNext = false;
      continue;
    }
    if (HEADER_ARG_FLAG_RE.test(s)) {
      out.push(s);
      maskHeaderNext = true;
      continue;
    }
    const hdrInline = s.match(HEADER_ARG_INLINE_RE);
    if (hdrInline) {
      const prefix = hdrInline[1];
      const val = hdrInline[2];
      const colonIdx = val.indexOf(':');
      out.push(colonIdx >= 0 ? `${prefix}${val.slice(0, colonIdx + 1)} <redacted>` : `${prefix}<redacted>`);
      continue;
    }
    const flagMatch = s.match(SENSITIVE_ARG_FLAG_RE);
    if (flagMatch) {
      if (flagMatch[1] !== undefined) {
        const eqIdx = s.indexOf('=');
        out.push(`${s.slice(0, eqIdx + 1)}<redacted>`);
      } else {
        out.push(s);
        maskNext = true;
      }
      continue;
    }
    const kvMatch = s.match(SENSITIVE_ARG_KV_RE);
    if (kvMatch) {
      out.push(`${kvMatch[1]}=<redacted>`);
      continue;
    }
    if (/^(?:https?|wss?):\/\//i.test(s)) {
      out.push(redactMcpUrl(s));
      continue;
    }
    if (/\bBearer\s+\S+/i.test(s)) {
      out.push(s.replace(/\b(Bearer)\s+\S+/gi, '$1 <redacted>'));
      continue;
    }
    out.push(s);
  }
  return out;
}

export function redactMcpEntry(entry) {
  return {
    ...entry,
    args: redactMcpArgs(entry.args),
    url: entry.url ? redactMcpUrl(entry.url) : undefined,
    env: entry.env
      ? Object.fromEntries(Object.keys(entry.env).map((k) => [k, '<redacted>']))
      : undefined,
    headers: entry.headers
      ? Object.fromEntries(Object.keys(entry.headers).map((k) => [k, '<redacted>']))
      : undefined,
  };
}

function parseYamlScalar(raw) {
  const t = String(raw || '').trim();
  if (t === 'true') return true;
  if (t === 'false') return false;
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    try {
      return JSON.parse(t);
    } catch {
      return t.slice(1, -1);
    }
  }
  if (t.startsWith("'") && t.endsWith("'") && t.length >= 2) {
    return t.slice(1, -1).replace(/''/g, "'");
  }
  return t;
}

function dedupeExpandedPaths(list, { agentsDir = '', env = process.env } = {}) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const expanded = expandAgentPath(raw, { agentsDir, env });
    if (!expanded) continue;
    const key = normalizePathKey(expanded);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(expanded);
  }
  return out;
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
  if (excludeDefaults && serializedSkills.length > 0) {
    lines.push(formatManagedSkillsComment(serializedSkills));
  }

  if (spec.model && spec.model !== 'inherit') {
    lines.push(`model: ${yamlScalar(spec.model)}`);
  }

  pushYamlStringList(lines, 'tools', spec.tools, true);
  if (!excludeDefaults) {
    pushYamlStringList(lines, 'rules', serializedRules, false);
    pushYamlStringList(lines, 'skills', serializedSkills, false);
  }
  pushYamlStringList(lines, 'hooks', serializedHooks, true);
  pushYamlStringList(lines, 'plugins', spec.plugins, false);

  if (Array.isArray(resolvedMcpEntries) && resolvedMcpEntries.length > 0) {
    lines.push('mcpServers:');
    for (const srv of resolvedMcpEntries) {
      lines.push(`  - name: ${yamlScalar(srv.name)}`);
      if (srv.command) lines.push(`    command: ${yamlScalar(srv.command)}`);
      if (Array.isArray(srv.args) && srv.args.length > 0) {
        lines.push('    args:');
        for (const a of srv.args) lines.push(`      - ${yamlScalar(a)}`);
      }
      if (srv.env && typeof srv.env === 'object' && Object.keys(srv.env).length > 0) {
        lines.push('    env:');
        for (const [k, v] of Object.entries(srv.env)) {
          lines.push(`      ${yamlScalar(k)}: ${yamlScalar(String(v))}`);
        }
      }
      if (srv.url) lines.push(`    url: ${yamlScalar(srv.url)}`);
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
    if (attached) lines.push('', attached);
  }

  return `${lines.join('\n')}\n`;
}

/**
 * 轻量解析 agents/*.md（用于内置模板只读展示、托管代理往返及外部代理识别）。
 */
export function parseAgentMarkdown(rawText, fallbackName = '', options = {}) {
  const { agentsDir = '', env = process.env } = options || {};
  const { hasFrontmatter, fmText, bodyText } = extractFrontmatterAndBody(rawText);
  const body = stripAttachedContextBlock(bodyText);
  const managed = hasFrontmatter && fmText.split('\n').some((l) => l.trim() === MANAGED_MARKER);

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
    managed,
    hasFrontmatter,
    body,
  };

  let curListKey = '';
  let mcpItemDashIndent = -1;
  let mcpItemPropIndent = -1;
  let explicitMainAgent = false;

  for (const line of fmText.split('\n')) {
    const trimmed = line.trim();
    if (
      !trimmed ||
      trimmed.startsWith(MANAGED_RULES_PREFIX) ||
      trimmed.startsWith(MANAGED_SKILLS_PREFIX) ||
      trimmed.startsWith('#')
    ) {
      continue;
    }

    const indent = line.match(/^( *)/)[1].length;
    const dashMatch = line.match(/^( *)-([ \t]+(.*))?$/);

    if (curListKey === 'mcpServers') {
      if (indent === 0 && !dashMatch) {
        curListKey = '';
        mcpItemDashIndent = -1;
        mcpItemPropIndent = -1;
      } else if (dashMatch) {
        const rest = dashMatch[3] !== undefined ? dashMatch[3].trim() : '';
        if (mcpItemDashIndent === -1 || indent <= mcpItemDashIndent) {
          mcpItemDashIndent = indent;
          mcpItemPropIndent = -1;
          if (rest) {
            const nm = rest.match(/^name:\s*(.+)$/);
            if (nm) out.mcpServerIds.push(String(parseYamlScalar(nm[1])));
            if (/^[A-Za-z0-9_-]+:\s*/.test(rest)) {
              mcpItemPropIndent = indent + 1 + (dashMatch[2].length - dashMatch[3].length);
            }
          }
        }
        continue;
      } else {
        if (mcpItemDashIndent !== -1) {
          if (mcpItemPropIndent === -1 && indent > mcpItemDashIndent) {
            mcpItemPropIndent = indent;
          }
          if (indent === mcpItemPropIndent) {
            const nm = trimmed.match(/^name:\s*(.+)$/);
            if (nm) out.mcpServerIds.push(String(parseYamlScalar(nm[1])));
          }
        }
        continue;
      }
    }

    if (curListKey && Array.isArray(out[curListKey])) {
      if (dashMatch && dashMatch[3] !== undefined) {
        out[curListKey].push(String(parseYamlScalar(dashMatch[3])));
        continue;
      }
      if (indent > 0) continue;
      curListKey = '';
    }

    if (indent > 0) continue;
    curListKey = '';
    mcpItemDashIndent = -1;
    mcpItemPropIndent = -1;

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
      if (key === 'mainAgent') explicitMainAgent = true;
      out[key] = parseYamlScalar(val);
    }
  }

  if (out.subagent === true && !explicitMainAgent) {
    out.mainAgent = false;
  }

  if (out.rules.length === 0) {
    const managedRules = parseManagedRulesComment(fmText);
    if (managedRules.length > 0) out.rules = managedRules;
  }
  if (out.skills.length === 0) {
    const managedSkills = parseManagedSkillsComment(fmText);
    if (managedSkills.length > 0) out.skills = managedSkills;
  }

  out.rules = dedupeExpandedPaths(out.rules, { agentsDir, env });
  out.skills = dedupeExpandedPaths(out.skills, { agentsDir, env });
  out.hooks = dedupeExpandedPaths(out.hooks, { agentsDir, env });
  out.mcpServerIds = Array.from(new Set(out.mcpServerIds.filter(Boolean)));

  return out;
}
