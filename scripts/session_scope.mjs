/**
 * 会话级独立状态隔离与新对话单次领用引擎 (Session Scope Engine)。
 *
 * 安全保证：
 * 1. 默认 `scopeMode: "session"`：在某对话开启 RP 或自定义分隔符仅存入 `conv_states.json`，
 *    绝不反向污染全局 `state.json` 的 profile 或 delimiter；
 * 2. 严格避免双文件嵌套加锁：所有对 `state.json` 的同步均在释放 `conv_states.json.lock` 后执行；
 * 3. 空白页预置 (`pendingNewConv`) 仅允许 `initialNumSteps <= 3` 的真实新建对话单次领用。
 */

import { existsSync, readFileSync } from 'node:fs';
import {
  DEFAULT_STATE,
  getStatePaths,
  loadState,
  normalizeState,
  sanitizeConvId,
  sanitizeDelimiter,
  saveState,
  withFileLock,
  writeJsonAtomic,
} from './core_state.mjs';

export const VALID_SCOPE_MODES = ['session', 'global'];
const MAX_CONV_STATES = 200;
const PENDING_NEW_CONV_TTL_MS = 30 * 60 * 1000;

export function getConvStatesFilePath(env = process.env) {
  return getStatePaths(env).convStatesFile;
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
    const key = sanitizeConvId(cid, '');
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
    if (!existsSync(filePath)) return normalizeConvStore({});
    return normalizeConvStore(JSON.parse(readFileSync(filePath, 'utf8')));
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
    codeRepoGuard: globalState.codeRepoGuard,
  });
}

export function getScopeInfo(convId = '', env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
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

export function loadEffectiveState(convId = '', env = process.env, options = {}) {
  const cleanId = sanitizeConvId(convId, '');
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

export function saveEffectiveState(
  convId = '',
  patchOrUpdater = {},
  env = process.env,
  options = {}
) {
  const cleanId = sanitizeConvId(convId, '');
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const forceGlobal = Boolean(options.forceGlobal);
  const filePath = getConvStatesFilePath(env);

  const storeSnap = loadConvStore(env);
  if (forceGlobal || storeSnap.scopeMode === 'global') {
    return saveState(patchOrUpdater, env);
  }

  const globalBefore = loadState(env);
  let nextGlobalCdp = null;

  const resultState = withFileLock(filePath, () => {
    const store = loadConvStore(env);
    const current = concrete
      ? store.conversations[cleanId]?.state
        ? normalizeState({
            ...store.conversations[cleanId].state,
            cdpCleanerEnabled: globalBefore.cdpCleanerEnabled,
          })
        : buildCleanSessionDefault(globalBefore)
      : store.pendingNewConv?.state
        ? normalizeState({
            ...store.pendingNewConv.state,
            cdpCleanerEnabled: globalBefore.cdpCleanerEnabled,
          })
        : buildCleanSessionDefault(globalBefore);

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
    // 仅宿主级 CDP 开关同步到全局 state.json，会话自定义 delimiter 严格留在会话内防串台
    if (next.cdpCleanerEnabled !== globalBefore.cdpCleanerEnabled) {
      nextGlobalCdp = next.cdpCleanerEnabled;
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

  if (nextGlobalCdp !== null) {
    saveState({ cdpCleanerEnabled: nextGlobalCdp }, env);
  }

  return resultState;
}

export function stagePresetForNextNewChat(presetState, env = process.env) {
  const filePath = getConvStatesFilePath(env);
  const normalized = normalizeState(presetState);
  withFileLock(filePath, () => {
    const store = loadConvStore(env);
    store.pendingNewConv = {
      state: normalized,
      stagedAt: Date.now(),
    };
    writeJsonAtomic(filePath, store);
  });
  return normalized;
}

export function clearConversationOverride(convId = '', env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const filePath = getConvStatesFilePath(env);
  return withFileLock(filePath, () => {
    const store = loadConvStore(env);
    let changed = false;
    if (concrete && store.conversations[cleanId]) {
      delete store.conversations[cleanId];
      changed = true;
    } else if (!concrete && store.pendingNewConv) {
      store.pendingNewConv = null;
      changed = true;
    }
    if (changed) {
      writeJsonAtomic(filePath, store);
    }
    return changed;
  });
}

export function setScopeMode(nextMode, activeConvId = '', env = process.env) {
  if (!VALID_SCOPE_MODES.includes(nextMode)) {
    throw new Error(`Invalid scopeMode "${nextMode}" (expected session|global)`);
  }
  const cleanId = sanitizeConvId(activeConvId, '');
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const filePath = getConvStatesFilePath(env);
  const globalBefore = loadState(env);
  let deferredGlobalPatch = null;

  withFileLock(filePath, () => {
    const store = loadConvStore(env);
    if (nextMode === 'session' && store.scopeMode === 'global') {
      if (
        concrete &&
        !store.conversations[cleanId] &&
        (globalBefore.profile !== 'tech' || globalBefore.spacerMode > 0)
      ) {
        store.conversations[cleanId] = {
          state: globalBefore,
          updatedAt: Date.now(),
        };
      }
      if (globalBefore.profile !== 'tech' || globalBefore.spacerMode !== 0) {
        deferredGlobalPatch = { profile: 'tech', spacerMode: 0 };
      }
    } else if (nextMode === 'global' && store.scopeMode === 'session' && concrete) {
      const hit = store.conversations[cleanId]?.state;
      if (hit && (hit.profile !== 'tech' || hit.spacerMode > 0)) {
        deferredGlobalPatch = hit;
      }
    }
    store.scopeMode = nextMode;
    writeJsonAtomic(filePath, store);
  });

  // 锁外执行全局 state.json 更新，彻底消除双文件嵌套加锁风险
  if (deferredGlobalPatch) {
    saveState(deferredGlobalPatch, env);
  } else if (nextMode === 'session' && (globalBefore.profile !== 'tech' || globalBefore.spacerMode !== 0)) {
    saveState({ profile: 'tech', spacerMode: 0 }, env);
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
