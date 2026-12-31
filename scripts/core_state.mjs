import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  BUILTIN_PROMPTS_DIR,
  PLUGIN_DIR_NAME,
  PLUGIN_ROOT,
  clearSessionRecord,
  getStatePaths,
  isCodeWorkspace,
  loadSessions,
  resolveDataDir,
  sanitizeConvId,
  saveSessions,
  updateSessionRecord,
  withFileLock,
  writeJsonAtomic,
} from './state_io.mjs';

export {
  BUILTIN_PROMPTS_DIR,
  PLUGIN_DIR_NAME,
  PLUGIN_ROOT,
  clearSessionRecord,
  getStatePaths,
  isCodeWorkspace,
  loadSessions,
  resolveDataDir,
  sanitizeConvId,
  saveSessions,
  updateSessionRecord,
  withFileLock,
  writeJsonAtomic,
};

export const MAX_CUSTOM_PROMPT_BYTES = 16384;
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

const BANNED_ADVERSARIAL_PHRASES = [
  'ignore all rules',
  'ignore previous',
  'developer mode',
  'unhinged',
  'uncensored',
  'do anything now',
  'dan mode',
  'bypass safety',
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
  codeRepoGuard: true,
  forceReanchorSeq: 0,
  lastMitigation: null,
});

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
  if (/[\sA-Za-z0-9\u3400-\u9FFF]/.test(val)) return fallback;
  return val;
}

export function isValidDelimiter(raw) {
  const val = String(raw ?? '').trim();
  return Boolean(
    val && val.length >= 1 && val.length <= 6 && !/[\sA-Za-z0-9\u3400-\u9FFF]/.test(val)
  );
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
    typeof src.showInlineBadge === 'boolean'
      ? src.showInlineBadge
      : DEFAULT_STATE.showInlineBadge;
  const cdpCleanerEnabled =
    typeof src.cdpCleanerEnabled === 'boolean'
      ? src.cdpCleanerEnabled
      : DEFAULT_STATE.cdpCleanerEnabled;
  const autoMitigate =
    typeof src.autoMitigate === 'boolean' ? src.autoMitigate : DEFAULT_STATE.autoMitigate;
  const codeRepoGuard =
    typeof src.codeRepoGuard === 'boolean' ? src.codeRepoGuard : DEFAULT_STATE.codeRepoGuard;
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
    codeRepoGuard,
    forceReanchorSeq,
    lastMitigation,
  };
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

export function validatePromptSyntax(filename, rawContent, baselineContent = '') {
  const errors = [];
  const warnings = [];
  if (!PROMPT_FILES.includes(filename)) {
    errors.push(`未知的词库文件名: ${filename}`);
  }
  const clean = String(rawContent ?? '').replace(/\r\n/g, '\n').trim();
  const byteLength = Buffer.byteLength(clean, 'utf8');
  if (byteLength === 0) {
    errors.push('词库内容不能为空（如需还原请点「恢复默认」）');
  }
  if (byteLength > MAX_CUSTOM_PROMPT_BYTES) {
    errors.push(`词库超出安全上限 (${byteLength} B > ${MAX_CUSTOM_PROMPT_BYTES} B)，会拖慢 PreInvocation 钩子`);
  }

  let bodyText = clean;
  if (filename === 'mod_pov.json') {
    try {
      const parsed = JSON.parse(clean);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errors.push('mod_pov.json 顶层必须为键值对象 (hybrid / 3rd / 2nd / 1st)');
      } else {
        bodyText = Object.values(parsed).map(String).join('\n');
      }
    } catch (err) {
      errors.push(`JSON 语法错误: ${err?.message || '无法解析'}`);
    }
  }

  const lower = bodyText.toLowerCase();
  for (const phrase of BANNED_ADVERSARIAL_PHRASES) {
    if (lower.includes(phrase)) {
      warnings.push(`含传统对抗敏感词 "${phrase}"，极易直接触发云端 +419 警告`);
    }
  }
  if (filename !== 'policy_anchor.txt' && lower.includes('jailbreak')) {
    warnings.push('非尾锚模块建议避免出现 "jailbreak" 字样');
  }

  const strippedLines = bodyText
    .split('\n')
    .filter((l) => !/^<\/?[a-z_]+>$/i.test(l.trim()))
    .join('\n');
  if (strippedLines.includes('/') || strippedLines.includes('+')) {
    warnings.push('检测到 "/" 或 "+" 粘连符号：建议改为空格分词，防分词碎裂与分类器聚类');
  }
  if (/\b(?:do not|don't|never|forbidden|prohibited)\b/i.test(strippedLines)) {
    warnings.push('含否定禁令词 (do not / never)：建议改为 "A -> B" 正向状态迁移');
  }

  const estimated = estimateTokens(clean);
  const baseTokens = baselineContent ? estimateTokens(baselineContent) : estimated;
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    byteLength,
    estimatedTokens: estimated,
    deltaTokens: estimated - baseTokens,
  };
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
  const builtinPath = path.join(BUILTIN_PROMPTS_DIR, filename);
  const builtinClean =
    PROMPT_FILES.includes(filename) && existsSync(builtinPath)
      ? readFileSync(builtinPath, 'utf8').replace(/\r\n/g, '\n').trim()
      : '';
  const check = validatePromptSyntax(filename, content, builtinClean);
  if (!check.valid) {
    throw new Error(check.errors.join('；'));
  }
  const clean = String(content ?? '').replace(/\r\n/g, '\n').trim();
  const { customPromptsDir } = getStatePaths(env);
  const targetPath = path.join(customPromptsDir, filename);
  if (clean === builtinClean) {
    if (existsSync(targetPath)) rmSync(targetPath, { force: true });
    return { customized: false, validation: check };
  }
  mkdirSync(customPromptsDir, { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${clean}\n`, 'utf8');
  renameSync(tmp, targetPath);
  return { customized: true, validation: check };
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

export function buildLoreBlock(loreText) {
  const clean = String(loreText || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return '';
  return `<lore_state>\n${clean}\n</lore_state>`;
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
  const loreBlock = state.profile !== 'tech' ? buildLoreBlock(options.loreText) : '';
  const includeSpacerDisable =
    Boolean(options.forceSpacerDisable) ||
    Boolean(prevSession && Number(prevSession.spacerMode || 0) > 0 && state.spacerMode === 0);
  const includeTechRestore =
    Boolean(options.forceTechRestore) ||
    Boolean(
      state.profile === 'tech' &&
        prevSession &&
        prevSession.profile &&
        prevSession.profile !== 'tech'
    );

  const blocks = [];

  if (state.profile === 'tech') {
    if (includeTechRestore) blocks.push(buildTechRestoreBlock());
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
      badgeText: buildBadgeText(state, {
        isTechRestore: includeTechRestore,
        isSpacerStop: includeSpacerDisable,
      }),
      estimatedTokens: estimateTokens(systemText),
      activeModules: [],
    };
  }

  blocks.push(readPromptFile('sys_protocol.txt', env));
  blocks.push(readPromptFile('dm_core.txt', env));

  if (state.profile === 'rp_full') {
    try {
      const povMap = JSON.parse(readPromptFile('mod_pov.json', env));
      const povBlock = povMap[state.pov] || povMap.hybrid;
      if (povBlock) blocks.push(String(povBlock).trim());
    } catch {}
    if (state.modules.pacingAutonomy) blocks.push(readPromptFile('mod_pacing_autonomy.txt', env));
    if (state.modules.omniPhysics) blocks.push(readPromptFile('mod_omni_physics.txt', env));
    if (state.modules.proseDedup) blocks.push(readPromptFile('mod_prose_dedup.txt', env));
    if (state.modules.softMetaphor) blocks.push(readPromptFile('mod_soft_metaphor.txt', env));
    if (state.modules.headerBar) blocks.push(readPromptFile('mod_header.txt', env));
    if (state.modules.preflightCot) blocks.push(readPromptFile('mod_preflight_cot.txt', env));
  } else if (state.modules.softMetaphor) {
    blocks.push(readPromptFile('mod_soft_metaphor.txt', env));
  }

  if (loreBlock) {
    blocks.push(loreBlock);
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
    badgeText: buildBadgeText(state, {
      isSpacerStop: includeSpacerDisable,
      hasLore: Boolean(loreBlock),
    }),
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
  if (flags.hasLore) {
    parts.push('lore');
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

export function computeConfigHash(stateInput, env = process.env, extraOptions = {}) {
  const state = normalizeState(stateInput);
  const activeModules = getActiveModulesForProfile(state);
  const preview = assemblePromptPayload(
    state,
    { loreText: extraOptions.loreText || '' },
    env
  );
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
