/**
 * 会话级独立状态隔离与新对话单次领用引擎 (Session Scope Engine)。
 *
 * 设计目标：
 * 1. 默认开启 `scopeMode: "session"`（仅当前会话独立生效）：在某个跑团/小说对话里开启 RP 或插桩，
 *    绝不污染同时打开的写代码对话或其它新对话（未单独开启的对话恒为 Tech + Spacer 0 零注入）。
 * 2. 支持欢迎页/新建空白对话预置 (`pendingNewConv`)：用户在未产生 conversationId 的空白页先调好档位再发首条消息时，
 *    由下一条新建会话 (initialNumSteps <= 3) 自动单次领用，不误伤已有长对话。
 * 3. 可选切换回 `scopeMode: "global"`（全局所有对话共享同一档位）。
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_STATE,
  loadState,
  normalizeState,
  resolveDataDir,
  sanitizeDelimiter,
  saveState,
  withFileLock,
  writeJsonAtomic,
} from './core_state.mjs';

export const VALID_SCOPE_MODES = ['session', 'global'];
const MAX_CONV_STATES = 200;
const PENDING_NEW_CONV_TTL_MS = 30 * 60 * 1000;

export function getConvStatesFilePath(env = process.env) {
  return path.join(resolveDataDir(env), 'conv_states.json');
}

function normalizeConvStore(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const scopeMode = VALID_SCOPE_MODES.includes(src.scopeMode) ? src.scopeMode : 'session';

  let pendingNewConv = null;
  if (
    src.pendingNewConv &&
    typeof src.pendingNewConv === 'object' &&
    src.pendingNewConv.state &&
    typeof src.pendingNewConv.state === 'object'
  ) {
    const stagedAt = Number(src.pendingNewConv.stagedAt || 0);
    if (stagedAt > 0 && Date.now() - stagedAt <= PENDING_NEW_CONV_TTL_MS) {
      pendingNewConv = {
        state: normalizeState(src.pendingNewConv.state),
        stagedAt,
      };
    }
  }

  const conversations = {};
  const rawConvs =
    src.conversations && typeof src.conversations === 'object' ? src.conversations : {};
  for (const [cid, entry] of Object.entries(rawConvs)) {
    const key = String(cid || '').trim();
    if (!key || key === 'default' || !entry || typeof entry !== 'object') continue;
    conversations[key] = {
      state: normalizeState(entry.state || entry),
      updatedAt: Number(entry.updatedAt || 0),
    };
  }

  return {
    version: 1,
    scopeMode,
    pendingNewConv,
    conversations,
  };
}

function trimConversationsLru(conversations, maxEntries = MAX_CONV_STATES) {
  const entries = Object.entries(conversations);
  if (entries.length <= maxEntries) return conversations;
  entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
  return Object.fromEntries(entries.slice(0, maxEntries));
}

export function loadConvStore(env = process.env) {
  const filePath = getConvStatesFilePath(env);
  try {
    if (!existsSync(filePath)) {
      return normalizeConvStore({});
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return normalizeConvStore(parsed);
  } catch {
    return normalizeConvStore({});
  }
}

function buildCleanSessionDefault(globalState) {
  return normalizeState({
    ...DEFAULT_STATE,
    delimiter: globalState.delimiter,
    cdpCleanerEnabled: globalState.cdpCleanerEnabled,
    showInlineBadge: globalState.showInlineBadge,
  });
}

export function getScopeInfo(convId = '', env = process.env) {
  const cleanId = String(convId || '').trim();
  const store = loadConvStore(env);
  const concrete = Boolean(cleanId && cleanId !== 'default');
  return {
    scopeMode: store.scopeMode,
    conversationId: concrete ? cleanId : '',
    hasSessionOverride: concrete ? Boolean(store.conversations[cleanId]) : false,
    hasPendingNewConv: Boolean(store.pendingNewConv),
    activeSessionCount: Object.values(store.conversations).filter(
      (c) => c?.state && (c.state.profile !== 'tech' || c.state.spacerMode > 0)
    ).length,
  };
}

/**
 * 读取指定会话当前实际生效的配置。
 * 当 options.claimPendingNewConv === true 时（仅新会话首轮 PreInvocation），自动单次领用空白页预置配置。
 */
export function loadEffectiveState(convId = '', env = process.env, options = {}) {
  const cleanId = String(convId || '').trim();
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const globalState = loadState(env);
  const filePath = getConvStatesFilePath(env);

  if (options.claimPendingNewConv && concrete) {
    const claimed = withFileLock(filePath, () => {
      const store = loadConvStore(env);
      if (store.scopeMode !== 'session') return null;
      if (store.conversations[cleanId]) return store.conversations[cleanId].state;
      if (!store.pendingNewConv) return null;
      const inherited = normalizeState({
        ...store.pendingNewConv.state,
        cdpCleanerEnabled: globalState.cdpCleanerEnabled,
      });
      store.conversations[cleanId] = {
        state: inherited,
        updatedAt: Date.now(),
      };
      store.pendingNewConv = null;
      store.conversations = trimConversationsLru(store.conversations);
      writeJsonAtomic(filePath, store);
      return inherited;
    });
    if (claimed) {
      return normalizeState({
        ...claimed,
        cdpCleanerEnabled: globalState.cdpCleanerEnabled,
      });
    }
  }

  const store = loadConvStore(env);
  if (store.scopeMode === 'global') {
    return globalState;
  }

  if (concrete) {
    const hit = store.conversations[cleanId];
    if (hit && hit.state) {
      return normalizeState({
        ...hit.state,
        cdpCleanerEnabled: globalState.cdpCleanerEnabled,
      });
    }
    return buildCleanSessionDefault(globalState);
  }

  if (store.pendingNewConv && store.pendingNewConv.state) {
    return normalizeState({
      ...store.pendingNewConv.state,
      cdpCleanerEnabled: globalState.cdpCleanerEnabled,
    });
  }
  return buildCleanSessionDefault(globalState);
}

/**
 * 按当前作用域更新配置（session 模式下仅写入目标会话或空白页单次预置，绝不污染其它会话）。
 */
export function saveEffectiveState(
  convId = '',
  patchOrUpdater = {},
  env = process.env,
  options = {}
) {
  const cleanId = String(convId || '').trim();
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const forceGlobal = Boolean(options.forceGlobal);
  const filePath = getConvStatesFilePath(env);

  const storeSnap = loadConvStore(env);
  if (forceGlobal || storeSnap.scopeMode === 'global') {
    return saveState(patchOrUpdater, env);
  }

  let globalCdpPatch = null;
  let globalDelimFallback = null;

  const resultState = withFileLock(filePath, () => {
    const globalState = loadState(env);
    const store = loadConvStore(env);
    const current = concrete
      ? store.conversations[cleanId]?.state
        ? normalizeState({
            ...store.conversations[cleanId].state,
            cdpCleanerEnabled: globalState.cdpCleanerEnabled,
          })
        : buildCleanSessionDefault(globalState)
      : store.pendingNewConv?.state
        ? normalizeState({
            ...store.pendingNewConv.state,
            cdpCleanerEnabled: globalState.cdpCleanerEnabled,
          })
        : buildCleanSessionDefault(globalState);

    const rawNext =
      typeof patchOrUpdater === 'function'
        ? patchOrUpdater(current)
        : {
            ...current,
            ...(patchOrUpdater || {}),
            modules: {
              ...current.modules,
              ...(patchOrUpdater?.modules || {}),
            },
          };

    const next = normalizeState(rawNext);
    if (next.cdpCleanerEnabled !== globalState.cdpCleanerEnabled) {
      globalCdpPatch = next.cdpCleanerEnabled;
    }
    if (next.delimiter !== globalState.delimiter) {
      globalDelimFallback = next.delimiter;
    }

    if (concrete) {
      store.conversations[cleanId] = {
        state: next,
        updatedAt: Date.now(),
      };
      store.conversations = trimConversationsLru(store.conversations);
    } else if (next.profile === 'tech' && next.spacerMode === 0) {
      store.pendingNewConv = null;
    } else {
      store.pendingNewConv = {
        state: next,
        stagedAt: Date.now(),
      };
    }

    writeJsonAtomic(filePath, store);
    return next;
  });

  if (globalCdpPatch !== null || globalDelimFallback !== null) {
    const gPatch = {};
    if (globalCdpPatch !== null) gPatch.cdpCleanerEnabled = globalCdpPatch;
    if (globalDelimFallback !== null) gPatch.delimiter = globalDelimFallback;
    saveState(gPatch, env);
  }

  return resultState;
}

export function setScopeMode(nextMode, activeConvId = '', env = process.env) {
  if (!VALID_SCOPE_MODES.includes(nextMode)) {
    throw new Error(`Invalid scopeMode "${nextMode}" (expected session|global)`);
  }
  const cleanId = String(activeConvId || '').trim();
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const filePath = getConvStatesFilePath(env);

  withFileLock(filePath, () => {
    const store = loadConvStore(env);
    const globalState = loadState(env);

    if (nextMode === 'session' && store.scopeMode === 'global') {
      // 从全局切回单会话独立时：把原全局剧情配置收敛到当前活动会话，并将全局基线复位回 Tech 0 注入
      if (
        concrete &&
        !store.conversations[cleanId] &&
        (globalState.profile !== 'tech' || globalState.spacerMode > 0)
      ) {
        store.conversations[cleanId] = {
          state: globalState,
          updatedAt: Date.now(),
        };
      }
    } else if (nextMode === 'global' && store.scopeMode === 'session' && concrete) {
      // 从单会话切到全局共享时：若当前会话已配剧情态，将其提升为全局生效状态
      const hit = store.conversations[cleanId]?.state;
      if (hit) {
        saveState(hit, env);
      }
    }

    store.scopeMode = nextMode;
    writeJsonAtomic(filePath, store);
  });

  if (nextMode === 'session') {
    const g = loadState(env);
    if (g.profile !== 'tech' || g.spacerMode !== 0) {
      saveState({ profile: 'tech', spacerMode: 0 }, env);
    }
  }

  return loadEffectiveState(cleanId, env);
}

export function collectActiveDelimiters(env = process.env) {
  const globalState = loadState(env);
  const store = loadConvStore(env);
  const set = new Set([sanitizeDelimiter(globalState.delimiter, '@@')]);
  if (store.pendingNewConv?.state?.delimiter) {
    set.add(sanitizeDelimiter(store.pendingNewConv.state.delimiter, '@@'));
  }
  for (const entry of Object.values(store.conversations)) {
    if (entry?.state?.delimiter) {
      set.add(sanitizeDelimiter(entry.state.delimiter, '@@'));
    }
    if (set.size >= 12) break;
  }
  return Array.from(set);
}
