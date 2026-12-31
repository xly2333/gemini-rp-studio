import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PLUGIN_ROOT = process.env.PLUGIN_ROOT
  ? path.resolve(process.env.PLUGIN_ROOT)
  : path.resolve(SCRIPT_DIR, '..');
export const PLUGIN_DIR_NAME = path.basename(PLUGIN_ROOT) || 'gemini-rp-studio';
export const BUILTIN_PROMPTS_DIR = path.join(PLUGIN_ROOT, 'prompts');

export const VALID_PROFILES = ['tech', 'rp_lite', 'rp_full'];
export const VALID_POVS = ['hybrid', '3rd', '2nd', '1st'];
export const VALID_ANCHOR_ROLES = ['system', 'user', 'off'];
export const MODULE_KEYS = [
  'pacingAutonomy',
  'omniPhysics',
  'proseDedup',
  'softMetaphor',
  'headerBar',
  'preflightCot',
];

export const PROMPT_FILES = [
  'sys_protocol.txt',
  'dm_core.txt',
  'mod_pacing_autonomy.txt',
  'mod_omni_physics.txt',
  'mod_prose_dedup.txt',
  'mod_soft_metaphor.txt',
  'mod_pov.json',
  'mod_header.txt',
  'mod_preflight_cot.txt',
  'policy_anchor.txt',
];

export const DEFAULT_STATE = Object.freeze({
  version: 1,
  profile: 'tech',
  modules: Object.freeze({
    pacingAutonomy: true,
    omniPhysics: true,
    proseDedup: true,
    softMetaphor: false,
    headerBar: false,
    preflightCot: true,
  }),
  pov: 'hybrid',
  spacerMode: 0,
  delimiter: '@@',
  anchorRole: 'system',
  showInlineBadge: true,
  cdpCleanerEnabled: true,
  autoMitigate: true,
  forceReanchorSeq: 0,
  lastMitigation: null,
});

function getDataDirPointerFile(env = process.env) {
  const geminiBase = String(env.ANTIGRAVITY_GEMINI_DIR || '').trim() || path.join(homedir(), '.gemini');
  const norm = process.platform === 'win32' ? geminiBase.toLowerCase() : geminiBase;
  const scope = createHash('sha256').update(norm).digest('hex').slice(0, 12);
  return path.join(tmpdir(), `agy-rp-studio-datadir-${scope}.ptr`);
}

/**
 * 解析持久化数据目录，确保 Hook (PLUGIN_DATA)、Sidecar 与 CLI 进程读写同一份状态且重装不丢配置。
 */
export function resolveDataDir(env = process.env) {
  if (env.RP_STUDIO_DATA_DIR && String(env.RP_STUDIO_DATA_DIR).trim()) {
    return path.resolve(String(env.RP_STUDIO_DATA_DIR).trim());
  }
  const ptrFile = getDataDirPointerFile(env);
  if (env.PLUGIN_DATA && String(env.PLUGIN_DATA).trim()) {
    const resolved = path.resolve(String(env.PLUGIN_DATA).trim());
    if (!env.RP_STUDIO_NO_PTR_CACHE) {
      try {
        const prevPtr = existsSync(ptrFile) ? readFileSync(ptrFile, 'utf8').trim() : '';
        if (prevPtr !== resolved) {
          writeFileSync(ptrFile, `${resolved}\n`, 'utf8');
        }
      } catch {
        // 忽略临时指针写入失败
      }
    }
    return resolved;
  }
  try {
    if (existsSync(ptrFile)) {
      const cached = readFileSync(ptrFile, 'utf8').trim();
      if (cached) return path.resolve(cached);
    }
  } catch {
    // 忽略指针读取异常
  }
  const sidecarExecDir = String(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR || '').trim();
  if (sidecarExecDir) {
    const match = /^(.+?)[\\/]sidecar_data(?:[\\/]|$)/i.exec(sidecarExecDir);
    if (match && match[1]) {
      return path.join(match[1], 'plugin_data', PLUGIN_DIR_NAME);
    }
  }
  const geminiBase = String(env.ANTIGRAVITY_GEMINI_DIR || '').trim() || path.join(homedir(), '.gemini');
  const agyAppDir = path.join(geminiBase, 'antigravity');
  if (existsSync(agyAppDir)) {
    return path.join(agyAppDir, 'plugin_data', PLUGIN_DIR_NAME);
  }
  return path.join(PLUGIN_ROOT, '.data');
}

export function getStatePaths(env = process.env) {
  const dataDir = resolveDataDir(env);
  return {
    dataDir,
    stateFile: path.join(dataDir, 'state.json'),
    sessionsFile: path.join(dataDir, 'sessions.json'),
    customPromptsDir: path.join(dataDir, 'prompts'),
  };
}

export function normalizeProfileInput(raw) {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'lite' || val === 'rp_lite') return 'rp_lite';
  if (val === 'full' || val === 'rp_full') return 'rp_full';
  if (val === 'tech') return 'tech';
  return null;
}

export function sanitizeDelimiter(raw, fallback = DEFAULT_STATE.delimiter) {
  const val = String(raw ?? '').trim();
  if (!val || val.length < 1 || val.length > 6) return fallback;
  // 禁止包含空白、字母数字或中文字符，防止误清洗正常正文
  if (/[\sA-Za-z0-9\u3400-\u9FFF]/.test(val)) return fallback;
  return val;
}

export function isValidDelimiter(raw) {
  const val = String(raw ?? '').trim();
  return Boolean(val && val.length >= 1 && val.length <= 6 && !/[\sA-Za-z0-9\u3400-\u9FFF]/.test(val));
}

export function normalizeState(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const srcMods = src.modules && typeof src.modules === 'object' ? src.modules : {};
  const profile = normalizeProfileInput(src.profile) || DEFAULT_STATE.profile;
  const pov = VALID_POVS.includes(src.pov) ? src.pov : DEFAULT_STATE.pov;
  const spacerNum = Number(src.spacerMode);
  const spacerMode = [0, 1, 2, 3].includes(spacerNum) ? spacerNum : DEFAULT_STATE.spacerMode;
  const delimiter = sanitizeDelimiter(src.delimiter, DEFAULT_STATE.delimiter);
  const anchorRole = VALID_ANCHOR_ROLES.includes(src.anchorRole)
    ? src.anchorRole
    : DEFAULT_STATE.anchorRole;
  const showInlineBadge =
    typeof src.showInlineBadge === 'boolean' ? src.showInlineBadge : DEFAULT_STATE.showInlineBadge;
  const cdpCleanerEnabled =
    typeof src.cdpCleanerEnabled === 'boolean'
      ? src.cdpCleanerEnabled
      : DEFAULT_STATE.cdpCleanerEnabled;
  const autoMitigate =
    typeof src.autoMitigate === 'boolean' ? src.autoMitigate : DEFAULT_STATE.autoMitigate;
  const seqNum = Number(src.forceReanchorSeq);
  const forceReanchorSeq = Number.isInteger(seqNum) && seqNum >= 0 ? seqNum : 0;

  let lastMitigation = null;
  if (
    src.lastMitigation &&
    typeof src.lastMitigation === 'object' &&
    typeof src.lastMitigation.actionSummary === 'string' &&
    src.lastMitigation.actionSummary.trim()
  ) {
    lastMitigation = {
      seq: Number(src.lastMitigation.seq || 0),
      stepKey: String(src.lastMitigation.stepKey || '').slice(0, 96),
      signal: String(src.lastMitigation.signal || '').slice(0, 40),
      actionSummary: src.lastMitigation.actionSummary.trim().slice(0, 120),
      at: Number(src.lastMitigation.at || 0),
    };
  }

  const modules = {};
  for (const key of MODULE_KEYS) {
    modules[key] =
      typeof srcMods[key] === 'boolean' ? srcMods[key] : DEFAULT_STATE.modules[key];
  }

  return {
    version: 1,
    profile,
    modules,
    pov,
    spacerMode,
    delimiter,
    anchorRole,
    showInlineBadge,
    cdpCleanerEnabled,
    autoMitigate,
    forceReanchorSeq,
    lastMitigation,
  };
}

function sleepSyncMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

export function withFileLock(targetFile, fn) {
  const lockFile = `${targetFile}.lock`;
  mkdirSync(path.dirname(targetFile), { recursive: true });
  let acquired = false;
  for (let i = 0; i < 20; i += 1) {
    try {
      const fd = openSync(lockFile, 'wx');
      closeSync(fd);
      acquired = true;
      break;
    } catch {
      try {
        const st = statSync(lockFile);
        if (Date.now() - st.mtimeMs > 3000) rmSync(lockFile, { force: true });
      } catch {}
      sleepSyncMs(12);
    }
  }
  try {
    return fn();
  } finally {
    if (acquired) {
      try {
        unlinkSync(lockFile);
      } catch {}
    }
  }
}

export function writeJsonAtomic(filePath, data) {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const tmpFile = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  writeFileSync(tmpFile, payload, { encoding: 'utf8' });
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      renameSync(tmpFile, filePath);
      return;
    } catch (err) {
      lastErr = err;
      sleepSyncMs(15 * (attempt + 1));
    }
  }
  try {
    unlinkSync(tmpFile);
  } catch {}
  throw lastErr || new Error(`Atomic rename failed for ${filePath}`);
}

export function loadState(env = process.env) {
  const { stateFile } = getStatePaths(env);
  try {
    if (!existsSync(stateFile)) return normalizeState(DEFAULT_STATE);
    const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
    return normalizeState(parsed);
  } catch {
    return normalizeState(DEFAULT_STATE);
  }
}

export function saveState(partialOrUpdater, env = process.env) {
  const { stateFile } = getStatePaths(env);
  return withFileLock(stateFile, () => {
    const current = loadState(env);
    const nextRaw =
      typeof partialOrUpdater === 'function'
        ? partialOrUpdater(current)
        : {
            ...current,
            ...partialOrUpdater,
            modules: {
              ...current.modules,
              ...(partialOrUpdater?.modules || {}),
            },
          };
    const normalized = normalizeState(nextRaw);
    writeJsonAtomic(stateFile, normalized);
    return normalized;
  });
}

export function loadSessions(env = process.env) {
  const { sessionsFile } = getStatePaths(env);
  try {
    if (!existsSync(sessionsFile)) return {};
    const parsed = JSON.parse(readFileSync(sessionsFile, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function saveSessions(sessions, maxEntries = 200, env = process.env) {
  const { sessionsFile } = getStatePaths(env);
  return withFileLock(sessionsFile, () => {
    const entries = Object.entries(sessions || {}).filter(
      ([k, v]) => k && v && typeof v === 'object'
    );
    if (entries.length > maxEntries) {
      entries.sort((a, b) => Number(b[1].updatedAt || 0) - Number(a[1].updatedAt || 0));
      entries.length = maxEntries;
    }
    const trimmed = Object.fromEntries(entries);
    writeJsonAtomic(sessionsFile, trimmed);
    return trimmed;
  });
}

export function readPromptFile(filename, env = process.env) {
  if (!PROMPT_FILES.includes(filename)) {
    throw new Error(`Unsupported prompt file: ${filename}`);
  }
  const { customPromptsDir } = getStatePaths(env);
  const customPath = path.join(customPromptsDir, filename);
  if (existsSync(customPath)) {
    return readFileSync(customPath, 'utf8').replace(/\r\n/g, '\n').trim();
  }
  const builtinPath = path.join(BUILTIN_PROMPTS_DIR, filename);
  return readFileSync(builtinPath, 'utf8').replace(/\r\n/g, '\n').trim();
}

export function listAllPrompts(env = process.env) {
  const { customPromptsDir } = getStatePaths(env);
  const result = {};
  for (const name of PROMPT_FILES) {
    const customPath = path.join(customPromptsDir, name);
    const builtinPath = path.join(BUILTIN_PROMPTS_DIR, name);
    const defaultContent = existsSync(builtinPath)
      ? readFileSync(builtinPath, 'utf8').replace(/\r\n/g, '\n').trim()
      : '';
    const hasCustom = existsSync(customPath);
    const content = hasCustom
      ? readFileSync(customPath, 'utf8').replace(/\r\n/g, '\n').trim()
      : defaultContent;
    result[name] = {
      content,
      defaultContent,
      customized: hasCustom && content !== defaultContent,
    };
  }
  return result;
}

export function saveCustomPrompt(filename, content, env = process.env) {
  if (!PROMPT_FILES.includes(filename)) {
    throw new Error(`Unsupported prompt file: ${filename}`);
  }
  const clean = String(content ?? '').replace(/\r\n/g, '\n').trim();
  if (filename === 'mod_pov.json') {
    const parsed = JSON.parse(clean);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('mod_pov.json must be a valid JSON object');
    }
  }
  const { customPromptsDir } = getStatePaths(env);
  const builtinPath = path.join(BUILTIN_PROMPTS_DIR, filename);
  const builtinClean = existsSync(builtinPath)
    ? readFileSync(builtinPath, 'utf8').replace(/\r\n/g, '\n').trim()
    : '';
  const targetPath = path.join(customPromptsDir, filename);
  if (clean === builtinClean) {
    if (existsSync(targetPath)) rmSync(targetPath, { force: true });
    return { customized: false };
  }
  mkdirSync(customPromptsDir, { recursive: true });
  writeFileSync(targetPath, `${clean}\n`, 'utf8');
  return { customized: true };
}

export function resetCustomPrompts(filename = '', env = process.env) {
  const { customPromptsDir } = getStatePaths(env);
  if (!existsSync(customPromptsDir)) return;
  if (filename) {
    if (!PROMPT_FILES.includes(filename)) {
      throw new Error(`Unsupported prompt file: ${filename}`);
    }
    rmSync(path.join(customPromptsDir, filename), { force: true });
    return;
  }
  for (const entry of readdirSync(customPromptsDir)) {
    rmSync(path.join(customPromptsDir, entry), { recursive: true, force: true });
  }
}

export function buildSpacerEnableBlock(spacerMode, delimiter) {
  const delim = sanitizeDelimiter(delimiter);
  return [
    '<print>',
    'priority -> active output formatting rule',
    `cjk segmentation -> insert ${delim} after every ${spacerMode} Chinese characters across narrative prose`,
    'preserve intact -> code blocks html tags urls markdown markers punctuation line breaks',
    'purpose -> local cjk parser token boundary alignment stripped automatically on display',
    '</print>',
  ].join('\n');
}

export function buildSpacerDisableBlock(delimiter = '@@', prevDelimiter = '') {
  const curr = sanitizeDelimiter(delimiter);
  const prev = prevDelimiter ? sanitizeDelimiter(prevDelimiter, curr) : curr;
  const markerDesc = prev !== curr ? `${prev} or ${curr}` : curr;
  return [
    '<print>',
    'priority -> override prior print segmentation',
    `cjk segmentation -> disabled output clean continuous Chinese text without ${markerDesc} markers`,
    '</print>',
  ].join('\n');
}

export function buildTechRestoreBlock() {
  return [
    '<sys_override>',
    'active mode -> concise objective engineering assistant',
    'narrative simulation -> exited resume standard technical workflow',
    '</sys_override>',
  ].join('\n');
}

export function getActiveModulesForProfile(state) {
  if (state.profile === 'tech') return [];
  if (state.profile === 'rp_lite') {
    return state.modules.softMetaphor ? ['softMetaphor'] : [];
  }
  return MODULE_KEYS.filter((k) => Boolean(state.modules[k]));
}

export function assemblePromptPayload(stateInput, options = {}, env = process.env) {
  const state = normalizeState(stateInput);
  const prevSession = options.prevSession || null;
  const includeSpacerDisable =
    Boolean(options.forceSpacerDisable) ||
    Boolean(prevSession && Number(prevSession.spacerMode || 0) > 0 && state.spacerMode === 0);
  const includeTechRestore =
    Boolean(options.forceTechRestore) ||
    Boolean(state.profile === 'tech' && prevSession && prevSession.profile && prevSession.profile !== 'tech');

  const blocks = [];

  if (state.profile === 'tech') {
    if (includeTechRestore) {
      blocks.push(buildTechRestoreBlock());
    }
    if (state.spacerMode > 0) {
      blocks.push(buildSpacerEnableBlock(state.spacerMode, state.delimiter));
    } else if (includeSpacerDisable) {
      blocks.push(buildSpacerDisableBlock(state.delimiter, prevSession?.delimiter));
    }
    const systemText = blocks.join('\n\n');
    return {
      systemText,
      userAnchorText: '',
      fullPreviewText: systemText,
      badgeText: buildBadgeText(state, { isTechRestore: includeTechRestore, isSpacerStop: includeSpacerDisable }),
      estimatedTokens: estimateTokens(systemText),
      activeModules: [],
    };
  }

  // rp_lite 与 rp_full 公共基础块
  blocks.push(readPromptFile('sys_protocol.txt', env));
  blocks.push(readPromptFile('dm_core.txt', env));

  if (state.profile === 'rp_full') {
    try {
      const povMap = JSON.parse(readPromptFile('mod_pov.json', env));
      const povBlock = povMap[state.pov] || povMap.hybrid;
      if (povBlock) blocks.push(String(povBlock).trim());
    } catch {
      // 忽略损坏的自定义 JSON
    }
    if (state.modules.pacingAutonomy) blocks.push(readPromptFile('mod_pacing_autonomy.txt', env));
    if (state.modules.omniPhysics) blocks.push(readPromptFile('mod_omni_physics.txt', env));
    if (state.modules.proseDedup) blocks.push(readPromptFile('mod_prose_dedup.txt', env));
    if (state.modules.softMetaphor) blocks.push(readPromptFile('mod_soft_metaphor.txt', env));
    if (state.modules.headerBar) blocks.push(readPromptFile('mod_header.txt', env));
    if (state.modules.preflightCot) blocks.push(readPromptFile('mod_preflight_cot.txt', env));
  } else if (state.modules.softMetaphor) {
    // rp_lite 下独立软过审开关开启时低成本叠加
    blocks.push(readPromptFile('mod_soft_metaphor.txt', env));
  }

  if (state.spacerMode > 0) {
    blocks.push(buildSpacerEnableBlock(state.spacerMode, state.delimiter));
  } else if (includeSpacerDisable) {
    blocks.push(buildSpacerDisableBlock(state.delimiter, prevSession?.delimiter));
  }

  const policyAnchor = readPromptFile('policy_anchor.txt', env);
  let systemText = blocks.join('\n\n');
  let userAnchorText = '';

  if (state.anchorRole === 'system') {
    systemText = `${systemText}\n\n${policyAnchor}`;
  } else if (state.anchorRole === 'user') {
    userAnchorText = policyAnchor;
  }

  const fullPreviewText = userAnchorText
    ? `${systemText}\n\n[userMessage anchor]\n${userAnchorText}`
    : systemText;

  return {
    systemText,
    userAnchorText,
    fullPreviewText,
    badgeText: buildBadgeText(state, { isSpacerStop: includeSpacerDisable }),
    estimatedTokens: estimateTokens(
      userAnchorText ? `${systemText}\n${userAnchorText}` : systemText
    ),
    activeModules: getActiveModulesForProfile(state),
  };
}

export function buildBadgeText(state, flags = {}) {
  const parts = [];
  if (state.profile === 'tech') {
    parts.push(flags.isTechRestore ? 'tech (restored)' : 'tech');
  } else if (state.profile === 'rp_lite') {
    parts.push(state.modules.softMetaphor ? 'rp_lite + soft' : 'rp_lite');
  } else {
    parts.push(`rp_full (${state.pov})`);
    if (state.modules.softMetaphor) parts.push('soft');
  }

  if (state.spacerMode > 0) {
    parts.push(`spacer:${state.spacerMode} ${state.delimiter}`);
  } else if (flags.isSpacerStop) {
    parts.push('spacer:off');
  }
  if (
    state.profile !== 'tech' &&
    state.lastMitigation &&
    state.lastMitigation.actionSummary &&
    state.lastMitigation.seq === state.forceReanchorSeq &&
    Date.now() - Number(state.lastMitigation.at || 0) < 10 * 60 * 1000
  ) {
    parts.push(`\uD83D\uDEE1\uFE0F ${state.lastMitigation.actionSummary}`);
  }
  return parts.join(' | ');
}

export function computeConfigHash(stateInput, env = process.env) {
  const state = normalizeState(stateInput);
  const activeModules = getActiveModulesForProfile(state);
  const preview = assemblePromptPayload(state, {}, env);
  const promptDigest = createHash('sha256')
    .update(`${preview.systemText}\n---\n${preview.userAnchorText}`)
    .digest('hex')
    .slice(0, 12);
  const semanticPayload = {
    profile: state.profile,
    activeModules,
    pov: state.profile === 'rp_full' ? state.pov : 'default',
    spacerMode: state.spacerMode,
    delimiter: state.spacerMode > 0 ? state.delimiter : '',
    anchorRole: state.profile === 'tech' ? 'off' : state.anchorRole,
    forceReanchorSeq: state.forceReanchorSeq,
    promptDigest,
  };
  return createHash('sha256').update(JSON.stringify(semanticPayload)).digest('hex').slice(0, 16);
}

export function estimateTokens(text) {
  const str = String(text || '');
  if (!str) return 0;
  const cjkMatches = str.match(/[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = str.length - cjkCount;
  return Math.ceil(cjkCount / 1.5 + otherCount / 4);
}
