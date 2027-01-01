/**
 * 自定义主代理 Windows 路径序列化（~/ 规范化与回显展开）及
 * excludeDefaultComponents 场景下的可逆托管规则/技能内联装配器。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readSkillMeta } from './context_catalog.mjs';
import { sleepSyncMs } from './state_io.mjs';

export const ATTACHED_CTX_START = '<!-- rp-studio:attached-context:start -->';
export const ATTACHED_CTX_END = '<!-- rp-studio:attached-context:end -->';
export const MANAGED_RULES_PREFIX = '# rp-studio-rules: ';

const ATTACHED_BLOCK_RE =
  /\n*<!-- rp-studio:attached-context:start -->[\s\S]*?<!-- rp-studio:attached-context:end -->\n*/g;
const RULE_MAX_BYTES = 24000;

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

export function resolveHomeDir(env = process.env) {
  const override = env && typeof env.RP_STUDIO_HOME_DIR === 'string' ? env.RP_STUDIO_HOME_DIR.trim() : '';
  return override || os.homedir();
}

export function toAgentFrontmatterPath(rawPath, { agentsDir = '', env = process.env } = {}) {
  const normalized = toPosix(String(rawPath || '').trim());
  if (!normalized) return '';
  if (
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
    const isWin = process.platform === 'win32' || isDrivePath(normalized) || isDrivePath(homePosix);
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
      return rel.startsWith('.') ? rel : `./${rel}`;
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
  if ((normalized.startsWith('./') || normalized.startsWith('../')) && agentsDir) {
    return toPosix(path.resolve(agentsDir, normalized));
  }
  return normalized;
}

export function stripAttachedContextBlock(bodyText) {
  return normalizeLf(bodyText).replace(ATTACHED_BLOCK_RE, '\n').trim();
}

export function parseManagedRulesComment(fmText) {
  const text = normalizeLf(fmText);
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(MANAGED_RULES_PREFIX)) continue;
    const jsonPart = trimmed.slice(MANAGED_RULES_PREFIX.length).trim();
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

export function formatManagedRulesComment(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return '';
  const cleaned = paths
    .map((p) => toPosix(String(p || '').trim()))
    .filter((p) => p.length > 0);
  if (cleaned.length === 0) return '';
  return `${MANAGED_RULES_PREFIX}${JSON.stringify(cleaned)}`;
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
  if (typeof val === 'boolean' || typeof val === 'number') return String(val);
  const s = String(val ?? '');
  if (/^[A-Za-z0-9._/@:-]+$/.test(s) && !/^(true|false|null|yes|no|on|off|~)$/i.test(s)) {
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

function demoteMarkdownH1(text) {
  let inFence = false;
  return text
    .split('\n')
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (!inFence && /^#\s+/.test(line)) {
        return `#${line}`;
      }
      return line;
    })
    .join('\n');
}

function truncateUtf8OnLineBoundary(text, maxBytes) {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return { text, truncated: false };
  }
  const lines = text.split('\n');
  const kept = [];
  let bytes = 0;
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, 'utf8') + (kept.length > 0 ? 1 : 0);
    if (bytes + lineBytes > maxBytes) break;
    kept.push(line);
    bytes += lineBytes;
  }
  return { text: kept.join('\n'), truncated: true };
}

export function buildAttachedContextBlock(spec, { agentsDir = '', env = process.env } = {}) {
  const rulesList = Array.isArray(spec?.rules) ? spec.rules : [];
  const skillsList = Array.isArray(spec?.skills) ? spec.skills : [];
  if (!spec?.excludeDefaultComponents || (rulesList.length === 0 && skillsList.length === 0)) {
    return '';
  }

  const sections = [];

  if (rulesList.length > 0) {
    const ruleBlocks = [];
    for (const rawRule of rulesList) {
      const expanded = expandAgentPath(rawRule, { agentsDir, env });
      if (!expanded || !existsSync(expanded)) continue;
      let rawText;
      try {
        rawText = stripBom(normalizeLf(readFileSync(expanded, 'utf8')));
      } catch {
        continue;
      }
      const baseName = path.posix.basename(expanded) || path.basename(expanded) || 'rule.md';
      const safeText = demoteMarkdownH1(rawText);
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
      const expandedDir = expandAgentPath(rawSkillDir, { agentsDir, env });
      if (!expandedDir) continue;
      const skillMdPath = path.join(expandedDir, 'SKILL.md');
      if (!existsSync(skillMdPath)) continue;
      let meta = null;
      try {
        meta = readSkillMeta(skillMdPath);
      } catch {
        meta = null;
      }
      const skillName =
        (meta && typeof meta.name === 'string' && meta.name.trim()) ||
        path.posix.basename(expandedDir) ||
        path.basename(expandedDir);
      const skillDesc =
        (meta && typeof meta.fullDesc === 'string' && meta.fullDesc.trim()) ||
        (meta && typeof meta.desc === 'string' && meta.desc.trim()) ||
        '';
      const posixSkillMd = toPosix(skillMdPath);
      skillLines.push(`- ${skillName} (${posixSkillMd}): ${skillDesc}`);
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
