/**
 * 会话级轻量剧情设定便签 (Lore Note) 与预设快照克隆 / 导入导出 / 记忆重置管理器。
 *
 * 1. Lore 便签存于 PLUGIN_DATA/lore.json（按 conversationId 隔离，单会话 <= 4000 字符，LRU 200 条）；
 *    支持 `reanchor`（首轮与点强制重锚时随规则注入，日常 0 额外开销）、`always`（常驻随指纹锚定）、`off`（仅作备忘）。
 * 2. 预设导入导出严格过滤掉所有密钥字段（永不触碰 radar_secret.json）。
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  BUILTIN_PROMPTS_DIR,
  PROMPT_FILES,
  clearSessionRecord,
  getStatePaths,
  listAllPrompts,
  normalizeState,
  readJsonFileSafe,
  sanitizeConvId,
  saveCustomPrompt,
  validatePromptSyntax,
  withFileLock,
  writeJsonAtomic,
} from './core_state.mjs';
import {
  clearConversationOverride,
  loadEffectiveState,
  saveEffectiveState,
  stagePresetForNextNewChat,
} from './session_scope.mjs';

export const VALID_LORE_MODES = ['reanchor', 'always', 'off'];
export const MAX_LORE_CHARS = 4000;
const MAX_LORE_ENTRIES = 200;
const PENDING_LORE_TTL_MS = 30 * 60 * 1000;

function normalizeLoreItem(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const text = String(src.text ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, MAX_LORE_CHARS);
  const injectMode = VALID_LORE_MODES.includes(src.injectMode) ? src.injectMode : 'reanchor';
  return {
    text,
    injectMode,
    updatedAt: Number(src.updatedAt || 0),
  };
}

function normalizeLoreStore(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let pendingNewConvLore = null;
  if (src.pendingNewConvLore && typeof src.pendingNewConvLore === 'object') {
    const stagedAt = Number(src.pendingNewConvLore.stagedAt || 0);
    if (stagedAt > 0 && Date.now() - stagedAt <= PENDING_LORE_TTL_MS) {
      pendingNewConvLore = {
        ...normalizeLoreItem(src.pendingNewConvLore),
        stagedAt,
      };
    }
  }
  const entries = {};
  const rawEntries = src.entries && typeof src.entries === 'object' ? src.entries : {};
  for (const [cid, item] of Object.entries(rawEntries)) {
    const cleanId = sanitizeConvId(cid, '');
    if (!cleanId || cleanId === 'default' || !item) continue;
    const norm = normalizeLoreItem(item);
    if (norm.text || norm.injectMode !== 'reanchor') {
      entries[cleanId] = norm;
    }
  }
  return {
    version: 1,
    pendingNewConvLore,
    entries,
  };
}

function trimLoreEntries(entries) {
  const list = Object.entries(entries);
  if (list.length <= MAX_LORE_ENTRIES) return entries;
  list.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
  return Object.fromEntries(list.slice(0, MAX_LORE_ENTRIES));
}

export function loadLoreStore(env = process.env) {
  const { loreFile } = getStatePaths(env);
  return normalizeLoreStore(readJsonFileSafe(loreFile, () => ({})));
}

export function clearPendingNewConvLore(env = process.env) {
  const { loreFile } = getStatePaths(env);
  return withFileLock(loreFile, () => {
    const store = loadLoreStore(env);
    if (!store.pendingNewConvLore) return false;
    store.pendingNewConvLore = null;
    writeJsonAtomic(loreFile, store);
    return true;
  });
}

export function getLoreEntry(convId = '', env = process.env, options = {}) {
  const cleanId = sanitizeConvId(convId, '');
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const { loreFile } = getStatePaths(env);

  if (options.claimPendingNewConv && concrete) {
    const claimed = withFileLock(loreFile, () => {
      const store = loadLoreStore(env);
      if (store.entries[cleanId]) return store.entries[cleanId];
      if (!store.pendingNewConvLore) return null;
      const item = normalizeLoreItem({
        ...store.pendingNewConvLore,
        updatedAt: Date.now(),
      });
      if (item.text) {
        store.entries[cleanId] = item;
        store.entries = trimLoreEntries(store.entries);
      }
      store.pendingNewConvLore = null;
      writeJsonAtomic(loreFile, store);
      return item;
    });
    if (claimed) return claimed;
  }

  const store = loadLoreStore(env);
  if (concrete) {
    return store.entries[cleanId] || { text: '', injectMode: 'reanchor', updatedAt: 0 };
  }
  return store.pendingNewConvLore
    ? normalizeLoreItem(store.pendingNewConvLore)
    : { text: '', injectMode: 'reanchor', updatedAt: 0 };
}

export function saveLoreEntry(convId = '', patch = {}, env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const { loreFile } = getStatePaths(env);
  const rawText = String(patch?.text ?? '').replace(/\r\n/g, '\n').trim();
  if (rawText.length > MAX_LORE_CHARS) {
    throw new Error(`设定便签超出上限 (${rawText.length} > ${MAX_LORE_CHARS} 字符)`);
  }

  return withFileLock(loreFile, () => {
    const store = loadLoreStore(env);
    const prev = concrete
      ? store.entries[cleanId] || { text: '', injectMode: 'reanchor', updatedAt: 0 }
      : store.pendingNewConvLore || { text: '', injectMode: 'reanchor', updatedAt: 0 };
    const next = normalizeLoreItem({
      text: patch?.text !== undefined ? rawText : prev.text,
      injectMode: patch?.injectMode !== undefined ? patch.injectMode : prev.injectMode,
      updatedAt: Date.now(),
    });

    if (concrete) {
      if (!next.text && next.injectMode === 'reanchor') {
        delete store.entries[cleanId];
      } else {
        store.entries[cleanId] = next;
        store.entries = trimLoreEntries(store.entries);
      }
    } else if (!next.text) {
      store.pendingNewConvLore = null;
    } else {
      store.pendingNewConvLore = { ...next, stagedAt: Date.now() };
    }

    writeJsonAtomic(loreFile, store);
    return next;
  });
}

/**
 * 计算当前轮次或预览应拼装的 Lore 文本。
 */
export function resolveActiveLoreText(
  convId = '',
  state,
  prevSession = null,
  env = process.env,
  options = {}
) {
  if (!state || state.profile === 'tech') return '';
  const lore = getLoreEntry(convId, env, {
    claimPendingNewConv: Boolean(options.claimPendingNewConv),
  });
  if (!lore.text || lore.injectMode === 'off') return '';
  if (lore.injectMode === 'always') return lore.text;
  // reanchor 模式：面板预览展示、首次进入剧情态锚定、或用户点击「强制重锚」令 forceReanchorSeq 变化时注入
  if (options.forPreview) return lore.text;
  if (!prevSession || prevSession.profile === 'tech') return lore.text;
  const prevSeq = Number(prevSession.forceReanchorSeq ?? -1);
  if (prevSeq !== Number(state.forceReanchorSeq || 0)) return lore.text;
  return prevSession.activeLoreText || '';
}

export function exportSessionPreset(convId = '', env = process.env) {
  const state = loadEffectiveState(convId, env);
  const lore = getLoreEntry(convId, env);
  const catalog = listAllPrompts(env);
  const customPrompts = {};
  for (const name of PROMPT_FILES) {
    if (catalog[name]?.customized) {
      customPrompts[name] = catalog[name].content;
    }
  }
  const { lastMitigation: _omitMit, ...cleanState } = state;
  return {
    kind: 'gemini-rp-studio-preset',
    version: 1,
    exportedAt: new Date().toISOString(),
    state: cleanState,
    lore: {
      text: lore.text,
      injectMode: lore.injectMode,
    },
    customPrompts,
  };
}

export function importSessionPreset(convId = '', bundle = {}, env = process.env) {
  if (!bundle || typeof bundle !== 'object' || bundle.kind !== 'gemini-rp-studio-preset') {
    throw new Error('无效的预设文件格式（缺少 kind: "gemini-rp-studio-preset"）');
  }
  if (!bundle.state || typeof bundle.state !== 'object') {
    throw new Error('预设缺少有效的 state 字段');
  }

  const promptsToSave = [];
  if (bundle.customPrompts && typeof bundle.customPrompts === 'object') {
    for (const [filename, content] of Object.entries(bundle.customPrompts)) {
      if (!PROMPT_FILES.includes(filename)) continue;
      const text = String(content ?? '');
      const builtinPath = path.join(BUILTIN_PROMPTS_DIR, filename);
      const builtinClean = existsSync(builtinPath)
        ? readFileSync(builtinPath, 'utf8').replace(/\r\n/g, '\n').trim()
        : '';
      const check = validatePromptSyntax(filename, text, builtinClean);
      if (!check.valid) {
        throw new Error(`预设词库 ${filename} 校验失败: ${check.errors.join('；')}`);
      }
      promptsToSave.push([filename, text]);
    }
  }

  let lorePatch = null;
  if (bundle.lore && typeof bundle.lore === 'object') {
    const cleanLoreText = String(bundle.lore.text ?? '').replace(/\r\n/g, '\n').trim();
    if (cleanLoreText.length > MAX_LORE_CHARS) {
      throw new Error(`设定便签超出上限 (${cleanLoreText.length} > ${MAX_LORE_CHARS} 字符)`);
    }
    lorePatch = {
      text: cleanLoreText,
      injectMode: bundle.lore.injectMode ?? 'reanchor',
    };
  }

  for (const [filename, text] of promptsToSave) {
    saveCustomPrompt(filename, text, env);
  }
  const nextState = saveEffectiveState(convId, normalizeState(bundle.state), env);
  const nextLore = lorePatch ? saveLoreEntry(convId, lorePatch, env) : getLoreEntry(convId, env);
  return { state: nextState, lore: nextLore };
}

export function cloneSessionToNextNewChat(sourceConvId = '', env = process.env) {
  const state = loadEffectiveState(sourceConvId, env);
  const lore = getLoreEntry(sourceConvId, env);
  stagePresetForNextNewChat({ ...state, forceReanchorSeq: 0, lastMitigation: null }, env);
  if (lore.text) {
    saveLoreEntry('', { text: lore.text, injectMode: lore.injectMode }, env);
  } else {
    clearPendingNewConvLore(env);
  }
  return { state, lore };
}

export function resetConversationMemory(convId = '', env = process.env, { clearLore = false } = {}) {
  clearConversationOverride(convId, env);
  clearSessionRecord(convId, env);
  if (clearLore) {
    saveLoreEntry(convId, { text: '', injectMode: 'reanchor' }, env);
  }
  return loadEffectiveState(convId, env);
}
