/**
 * 自定义主代理 Windows 路径序列化（~/ 规范化与回显展开）、安全 YAML 标量编码及
 * excludeDefaultComponents 场景下的可逆托管规则/技能内联装配器。
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizePathKey, readSkillMeta, resolveGeminiDir } from './context_catalog.mjs';
import { sleepSyncMs } from './state_io.mjs';

export const ATTACHED_CTX_START = '<!-- rp-studio:attached-context:start -->';
export const ATTACHED_CTX_END = '<!-- rp-studio:attached-context:end -->';
export const MANAGED_RULES_PREFIX = '# rp-studio-rules: ';
export const MANAGED_SKILLS_PREFIX = '# rp-studio-skills: ';

const RULE_MAX_BYTES = 24000;
const SAFE_BARE_YAML_RE = /^[A-Za-z_~/][A-Za-z0-9._/-]*$/;
const YAML_RESERVED_SCALAR_RE = /^(?:true|false|null|yes|no|y|n|on|off|~|\.?inf|\.?nan)$/i;
const FORBIDDEN_ATTACH_PATH_RE =
  /(?:^|\/)(?:mcp_config\.json|radar_secret\.json|plugin_data)(?:\/|$)/i;

export { normalizePathKey };

function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

function normalizeLf(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function isDrivePath(p) {
  return /^[A-Za-z]:\//.test(p);
}

function isForbiddenAttachPath(p) {
  return FORBIDDEN_ATTACH_PATH_RE.test(toPosix(p));
}

export function resolveHomeDir(env = process.env) {
  const override =
    env && typeof env.RP_STUDIO_HOME_DIR === 'string' ? env.RP_STUDIO_HOME_DIR.trim() : '';
  return override || os.homedir();
}

export function toAgentFrontmatterPath(rawPath, { agentsDir = '', env = process.env } = {}) {
  const normalized = toPosix(String(rawPath || '').trim());
  if (!normalized) return '';
  if (
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('~/') ||
    normalized === '~' ||
    normalized.startsWith('/') ||
    normalized.startsWith('./') ||
    normalized.startsWith('../')
  ) {
    return normalized;
  }

  const homePosix = toPosix(resolveHomeDir(env)).replace(/\/+$/, '');
  if (homePosix) {
    const isWin =
      process.platform === 'win32' || isDrivePath(normalized) || isDrivePath(homePosix);
    const normCmp = isWin ? normalized.toLowerCase() : normalized;
    const homeCmp = isWin ? homePosix.toLowerCase() : homePosix;
    if (normCmp === homeCmp) {
      return '~';
    }
    const prefix = `${homeCmp}/`;
    if (normCmp.startsWith(prefix)) {
      const relSuffix = normalized.slice(prefix.length);
      return `~/${relSuffix}`;
    }
  }

  const agentsPosix = toPosix(String(agentsDir || '').trim()).replace(/\/+$/, '');
  if (agentsPosix && isDrivePath(normalized) && isDrivePath(agentsPosix)) {
    const driveA = normalized[0].toLowerCase();
    const driveB = agentsPosix[0].toLowerCase();
    if (driveA === driveB) {
      const rel = toPosix(path.win32.relative(agentsPosix, normalized));
      if (!rel || rel === '.') return '.';
      return rel === '..' || rel.startsWith('../') ? rel : `./${rel}`;
    }
  }

  return normalized;
}

export function expandAgentPath(rawPath, { agentsDir = '', env = process.env } = {}) {
  const normalized = toPosix(String(rawPath || '').trim());
  if (!normalized) return '';
  if (normalized === '~') {
    return toPosix(resolveHomeDir(env));
  }
  if (normalized.startsWith('~/')) {
    const homePosix = toPosix(resolveHomeDir(env)).replace(/\/+$/, '');
    return `${homePosix}/${normalized.slice(2)}`;
  }
  if (
    agentsDir &&
    (normalized === '.' ||
      normalized === '..' ||
      normalized.startsWith('./') ||
      normalized.startsWith('../'))
  ) {
    return toPosix(path.resolve(agentsDir, normalized));
  }
  return normalized;
}

/**
 * 仅剥离位于正文尾部的最后一对配对托管块，绝不误删用户正文中间的文本。
 */
export function stripAttachedContextBlock(bodyText) {
  const text = normalizeLf(bodyText).trimEnd();
  if (!text) return '';
  if (!text.endsWith(ATTACHED_CTX_END)) {
    return text.trim();
  }
  const endIdx = text.lastIndexOf(ATTACHED_CTX_END);
  const startIdx = text.lastIndexOf(ATTACHED_CTX_START, endIdx);
  if (startIdx === -1) {
    return text.trim();
  }
  return text.slice(0, startIdx).trim();
}

function parseManagedPathComment(fmText, prefix) {
  const text = normalizeLf(fmText);
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(prefix)) continue;
    const jsonPart = trimmed.slice(prefix.length).trim();
    try {
      const parsed = JSON.parse(jsonPart);
      if (Array.isArray(parsed)) {
        return parsed
          .map((item) => toPosix(String(item || '').trim()))
          .filter((item) => item.length > 0);
      }
    } catch {
      return [];
    }
  }
  return [];
}

function formatManagedPathComment(paths, prefix) {
  if (!Array.isArray(paths) || paths.length === 0) return '';
  const cleaned = paths
    .map((p) => toPosix(String(p || '').trim()))
    .filter((p) => p.length > 0);
  if (cleaned.length === 0) return '';
  return `${prefix}${JSON.stringify(cleaned)}`;
}

export function parseManagedRulesComment(fmText) {
  return parseManagedPathComment(fmText, MANAGED_RULES_PREFIX);
}

export function formatManagedRulesComment(paths) {
  return formatManagedPathComment(paths, MANAGED_RULES_PREFIX);
}

export function parseManagedSkillsComment(fmText) {
  return parseManagedPathComment(fmText, MANAGED_SKILLS_PREFIX);
}

export function formatManagedSkillsComment(paths) {
  return formatManagedPathComment(paths, MANAGED_SKILLS_PREFIX);
}

export function writeTextAtomic(filePath, content, { retries = 6, mode = 0o600 } = {}) {
  const absPath = path.resolve(filePath);
  const dir = path.dirname(absPath);
  mkdirSync(dir, { recursive: true });
  const normalized = normalizeLf(content);
  const tmpPath = path.join(
    dir,
    `.${path.basename(absPath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`
  );

  let lastErr = null;
  try {
    writeFileSync(tmpPath, normalized, { encoding: 'utf8', mode });
    for (let i = 0; i <= retries; i += 1) {
      try {
        renameSync(tmpPath, absPath);
        return;
      } catch (err) {
        lastErr = err;
        const code = err?.code || '';
        if (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY') {
          sleepSyncMs(15 * (i + 1));
          continue;
        }
        throw err;
      }
    }
    throw lastErr || new Error(`renameSync failed for ${absPath}`);
  } finally {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

export function yamlScalar(val) {
  if (typeof val === 'boolean') return String(val);
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : JSON.stringify(String(val));
  const s = String(val ?? '');
  if (
    s.length > 0 &&
    SAFE_BARE_YAML_RE.test(s) &&
    !s.endsWith(':') &&
    !YAML_RESERVED_SCALAR_RE.test(s)
  ) {
    return s;
  }
  return JSON.stringify(s);
}

export function pushYamlStringList(lines, key, arr, emitEmpty = false) {
  if (!Array.isArray(arr) || arr.length === 0) {
    if (emitEmpty) lines.push(`${key}: []`);
    return;
  }
  lines.push(`${key}:`);
  for (const item of arr) {
    lines.push(`  - ${yamlScalar(item)}`);
  }
}

function updateFenceState(line, fence) {
  if (!fence) {
    const open = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!open) return null;
    const ch = open[1][0];
    const info = open[2];
    if (ch === '`' && info.includes('`')) return null;
    return { char: ch, len: open[1].length };
  }
  const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
  if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
    return null;
  }
  return fence;
}

export function demoteMarkdownH1(text) {
  let fence = null;
  return normalizeLf(text)
    .split('\n')
    .map((line) => {
      const nextFence = updateFenceState(line, fence);
      if (nextFence !== fence) {
        fence = nextFence;
        return line;
      }
      if (!fence) {
        return line.replace(/^( {0,3})(#\s+)/, '$1#$2');
      }
      return line;
    })
    .join('\n');
}

function sanitizeEmbeddedRuleText(text) {
  return normalizeLf(text)
    .replace(
      /<!--\s*rp-studio:attached-context:(start|end)\s*-->/gi,
      '&lt;!-- rp-studio:attached-context:$1 --&gt;'
    )
    .replace(/<\/RULE\[/gi, '&lt;/RULE[')
    .replace(/<\/user_rules>/gi, '&lt;/user_rules&gt;')
    .replace(/<\/skills>/gi, '&lt;/skills&gt;');
}

function sanitizeEmbeddedSkillText(text) {
  return sanitizeEmbeddedRuleText(text).replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function truncateUtf8OnLineBoundary(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return { text, truncated: false };
  }
  const lines = text.split('\n');
  const kept = [];
  let bytes = 0;
  let fence = null;
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, 'utf8') + (kept.length > 0 ? 1 : 0);
    if (bytes + lineBytes > maxBytes) break;
    kept.push(line);
    bytes += lineBytes;
    fence = updateFenceState(line, fence);
  }
  if (fence) {
    const closer = fence.char.repeat(fence.len);
    const closerBytes = Buffer.byteLength(closer, 'utf8') + (kept.length > 0 ? 1 : 0);
    while (kept.length > 0 && bytes + closerBytes > maxBytes) {
      const removed = kept.pop();
      bytes -= Buffer.byteLength(removed, 'utf8') + (kept.length > 0 ? 1 : 0);
    }
    fence = null;
    for (const l of kept) fence = updateFenceState(l, fence);
    if (fence) {
      kept.push(fence.char.repeat(fence.len));
    }
  }
  return { text: kept.join('\n'), truncated: true };
}

function resolveAllowedConfigRoots(env = process.env) {
  const candidates = [path.join(resolveGeminiDir(env), 'config')];
  if (env && typeof env.RP_STUDIO_HOME_DIR === 'string' && env.RP_STUDIO_HOME_DIR.trim()) {
    candidates.push(path.join(path.resolve(env.RP_STUDIO_HOME_DIR.trim()), '.gemini', 'config'));
  }
  const roots = [];
  const seen = new Set();
  for (const dir of candidates) {
    let realDir;
    try {
      realDir = realpathSync(dir);
    } catch {
      continue;
    }
    const key = normalizePathKey(realDir);
    if (key && !seen.has(key)) {
      seen.add(key);
      roots.push(key);
    }
  }
  return roots;
}

function getRelativeUnderRoots(realPath, allowedRoots) {
  const key = normalizePathKey(realPath);
  if (!key) return '';
  for (const rootKey of allowedRoots) {
    const prefix = rootKey.endsWith('/') ? rootKey : `${rootKey}/`;
    if (key.startsWith(prefix)) {
      return key.slice(prefix.length);
    }
  }
  return '';
}

function resolveSafeAttachedRule(rawRule, { agentsDir, env, allowedRoots }) {
  const expanded = expandAgentPath(rawRule, { agentsDir, env });
  if (!expanded || isForbiddenAttachPath(expanded)) return '';
  let lst;
  try {
    lst = lstatSync(expanded);
  } catch {
    return '';
  }
  if (lst.isSymbolicLink() || !lst.isFile()) return '';
  let realFile;
  try {
    realFile = realpathSync(expanded);
  } catch {
    return '';
  }
  if (isForbiddenAttachPath(realFile)) return '';
  const rel = getRelativeUnderRoots(realFile, allowedRoots).toLowerCase();
  const allowed =
    rel === 'agents.md' ||
    /^rules\/.+\.md$/.test(rel) ||
    /^plugins\/[^/]+\/rules\/.+\.md$/.test(rel);
  if (!allowed) return '';
  return realFile;
}

function resolveSafeAttachedSkill(rawSkillDir, { agentsDir, env, allowedRoots }) {
  const expandedDir = expandAgentPath(rawSkillDir, { agentsDir, env });
  if (!expandedDir || isForbiddenAttachPath(expandedDir)) return null;
  const skillMdPath = path.join(expandedDir, 'SKILL.md');
  if (isForbiddenAttachPath(skillMdPath)) return null;
  let dirLst;
  let fileLst;
  try {
    dirLst = lstatSync(expandedDir);
    fileLst = lstatSync(skillMdPath);
  } catch {
    return null;
  }
  if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return null;
  if (fileLst.isSymbolicLink() || !fileLst.isFile()) return null;
  let realDir;
  let realFile;
  try {
    realDir = realpathSync(expandedDir);
    realFile = realpathSync(skillMdPath);
  } catch {
    return null;
  }
  if (isForbiddenAttachPath(realDir) || isForbiddenAttachPath(realFile)) return null;
  const relDir = getRelativeUnderRoots(realDir, allowedRoots).toLowerCase();
  if (!/^(?:plugins\/[^/]+\/)?skills\/.+$/.test(relDir)) return null;
  const dirKey = normalizePathKey(realDir);
  const relFile = getRelativeUnderRoots(realFile, [dirKey]).toLowerCase();
  if (relFile !== 'skill.md') return null;
  return { realDir, realFile, displayPath: toPosix(skillMdPath) };
}

export function buildAttachedContextBlock(spec, { agentsDir = '', env = process.env } = {}) {
  const rulesList = Array.isArray(spec?.rules) ? spec.rules : [];
  const skillsList = Array.isArray(spec?.skills) ? spec.skills : [];
  if (!spec?.excludeDefaultComponents || (rulesList.length === 0 && skillsList.length === 0)) {
    return '';
  }

  const allowedRoots = resolveAllowedConfigRoots(env);
  if (allowedRoots.length === 0) return '';
  const sections = [];

  if (rulesList.length > 0) {
    const ruleBlocks = [];
    for (const rawRule of rulesList) {
      const realFile = resolveSafeAttachedRule(rawRule, { agentsDir, env, allowedRoots });
      if (!realFile) continue;
      let rawText;
      try {
        rawText = stripBom(normalizeLf(readFileSync(realFile, 'utf8')));
      } catch {
        continue;
      }
      const rawBase = path.basename(realFile) || 'rule.md';
      const baseName = rawBase.replace(/[\r\n\]<>]/g, '_');
      const safeText = demoteMarkdownH1(sanitizeEmbeddedRuleText(rawText));
      const { text: capped, truncated } = truncateUtf8OnLineBoundary(safeText, RULE_MAX_BYTES);
      const suffix = truncated ? `\n<!-- truncated at ${RULE_MAX_BYTES} bytes -->` : '';
      ruleBlocks.push(`<RULE[${baseName}]>\n${capped}${suffix}\n</RULE[${baseName}]>`);
    }
    if (ruleBlocks.length > 0) {
      sections.push(`<user_rules>\n${ruleBlocks.join('\n\n')}\n</user_rules>`);
    }
  }

  if (skillsList.length > 0) {
    const skillLines = [];
    for (const rawSkillDir of skillsList) {
      const resolved = resolveSafeAttachedSkill(rawSkillDir, { agentsDir, env, allowedRoots });
      if (!resolved) continue;
      let meta = null;
      try {
        meta = readSkillMeta(resolved.realFile);
      } catch {
        meta = null;
      }
      const rawName =
        (meta && typeof meta.name === 'string' && meta.name.trim()) ||
        path.basename(resolved.realDir);
      const skillName = sanitizeEmbeddedSkillText(rawName) || 'skill';
      const rawDesc =
        (meta && typeof meta.fullDesc === 'string' && meta.fullDesc.trim()) ||
        (meta && typeof meta.desc === 'string' && meta.desc.trim()) ||
        '';
      const skillDesc = sanitizeEmbeddedSkillText(rawDesc);
      skillLines.push(`- ${skillName} (${resolved.displayPath}): ${skillDesc}`);
    }
    if (skillLines.length > 0) {
      sections.push(
        [
          '<skills>',
          'If a skill seems relevant to your current task, you MUST read its `SKILL.md` instructions before proceeding.',
          'Available skills:',
          ...skillLines,
          '</skills>',
        ].join('\n')
      );
    }
  }

  if (sections.length === 0) return '';
  return `${ATTACHED_CTX_START}\n${sections.join('\n\n')}\n${ATTACHED_CTX_END}`;
}
