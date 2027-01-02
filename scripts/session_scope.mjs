/**
 * 会话级独立状态隔离、新对话单次领用与真实模型家族缓存引擎 (Session Scope Engine)。
 */

import {
  DEFAULT_STATE,
  getStatePaths,
  loadState,
  normalizeState,
  readJsonFileSafe,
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

export function normalizeModelFamily(rawModel = '') {
  const s = String(rawModel || '').trim().toLowerCase();
  if (!s || s === 'auto') return '';
  if (s.includes('neon')) return 'neon';
  if (s.includes('carbon')) return 'carbon';
  if (s.includes('argon')) return 'argon';
  if (s.includes('hydrogen')) return 'hydrogen';
  if (s.includes('helium') || s.includes('flash')) return 'helium';
  return '';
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

  const detectedModels = {};
  const rawModels =
    src.detectedModels && typeof src.detectedModels === 'object' ? src.detectedModels : {};
  for (const [cid, fam] of Object.entries(rawModels)) {
    const key = sanitizeConvId(cid, '');
    const normFam = normalizeModelFamily(fam);
    if (key && key !== 'default' && normFam) {
      detectedModels[key] = normFam;
    }
  }

  return {
    version: 1,
    scopeMode,
    pendingNewConv,
    conversations,
    detectedModels,
  };
}

function trimConversationsLru(conversations, maxEntries = MAX_CONV_STATES) {
  const entries = Object.entries(conversations);
  if (entries.length <= maxEntries) return conversations;
  entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
  return Object.fromEntries(entries.slice(0, maxEntries));
}

function trimDetectedModels(detectedModels, maxEntries = MAX_CONV_STATES) {
  const entries = Object.entries(detectedModels || {});
  if (entries.length <= maxEntries) return detectedModels || {};
  return Object.fromEntries(entries.slice(entries.length - maxEntries));
}

export function loadConvStore(env = process.env) {
  const filePath = getConvStatesFilePath(env);
  return normalizeConvStore(readJsonFileSafe(filePath, () => ({})));
}

export function getDetectedModel(convId = '', env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  if (!cleanId || cleanId === 'default') return '';
  return loadConvStore(env).detectedModels[cleanId] || '';
}

export function recordDetectedModel(convId = '', rawModel = '', env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  const family = normalizeModelFamily(rawModel);
  if (!cleanId || cleanId === 'default' || !family) return '';
  const snap = loadConvStore(env);
  if (snap.detectedModels[cleanId] === family) {
    return family;
  }
  const filePath = getConvStatesFilePath(env);
  withFileLock(filePath, () => {
    const store = loadConvStore(env);
    if (store.detectedModels[cleanId] === family) return;
    delete store.detectedModels[cleanId];
    store.detectedModels[cleanId] = family;
    store.detectedModels = trimDetectedModels(store.detectedModels);
    writeJsonAtomic(filePath, store);
  });
  return family;
}

function buildCleanSessionDefault(globalState) {
  return normalizeState({
    ...DEFAULT_STATE,
    delimiter: globalState.delimiter,
    cdpCleanerEnabled: globalState.cdpCleanerEnabled,
    uiDecoratorEnabled: globalState.uiDecoratorEnabled,
    customAgentBridgeEnabled: globalState.customAgentBridgeEnabled,
    defaultAgentSwapTarget: globalState.defaultAgentSwapTarget,
    showInlineBadge: globalState.showInlineBadge,
    codeRepoGuard: globalState.codeRepoGuard,
  });
}

function mergeHostFlags(sessionState, globalState) {
  return normalizeState({
    ...sessionState,
    cdpCleanerEnabled: globalState.cdpCleanerEnabled,
    uiDecoratorEnabled: globalState.uiDecoratorEnabled,
    customAgentBridgeEnabled: globalState.customAgentBridgeEnabled,
    defaultAgentSwapTarget: globalState.defaultAgentSwapTarget,
  });
}

function isEquivalentToCleanDefault(state, cleanDef) {
  const keys = [
    'profile',
    'spacerMode',
    'delimiter',
    'anchorRole',
    'pov',
    'proseVariant',
    'showInlineBadge',
    'codeRepoGuard',
    'autoMitigate',
    'forceReanchorSeq',
  ];
  for (const k of keys) {
    if (state?.[k] !== cleanDef?.[k]) return false;
  }
  if ((state?.lastMitigation || null) !== (cleanDef?.lastMitigation || null)) {
    return false;
  }
  const mA = state?.modules || {};
  const mB = cleanDef?.modules || {};
  const modKeys = new Set([...Object.keys(mA), ...Object.keys(mB)]);
  for (const mk of modKeys) {
    if (Boolean(mA[mk]) !== Boolean(mB[mk])) return false;
  }
  return true;
}

export function getScopeInfo(convId = '', env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  const store = loadConvStore(env);
  const concrete = Boolean(cleanId && cleanId !== 'default');
  return {
    scopeMode: store.scopeMode,
    conversationId: concrete ? cleanId : '',
    detectedModel: concrete ? store.detectedModels[cleanId] || '' : '',
    hasSessionOverride: concrete ? Boolean(store.conversations[cleanId]) : false,
    hasPendingNewConv: Boolean(store.pendingNewConv),
    activeSessionCount: Object.values(store.conversations).filter(
      (c) => c?.state && (c.state.profile !== 'tech' || c.state.spacerMode > 0)
    ).length,
  };
}

export function loadEffectiveStateWithMeta(convId = '', env = process.env, options = {}) {
  const cleanId = sanitizeConvId(convId, '');
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const globalState = loadState(env);
  const filePath = getConvStatesFilePath(env);

  if (options.claimPendingNewConv && concrete) {
    return withFileLock(filePath, () => {
      const store = loadConvStore(env);
      if (store.scopeMode !== 'session') {
        return { state: globalState, claimedPending: false };
      }
      if (store.conversations[cleanId]?.state) {
        return {
          state: mergeHostFlags(store.conversations[cleanId].state, globalState),
          claimedPending: false,
        };
      }
      if (!store.pendingNewConv?.state) {
        return {
          state: buildCleanSessionDefault(globalState),
          claimedPending: false,
        };
      }
      if (options.inCodeRepo && store.pendingNewConv.state.codeRepoGuard) {
        return {
          state: buildCleanSessionDefault(globalState),
          claimedPending: false,
        };
      }
      const inherited = mergeHostFlags(store.pendingNewConv.state, globalState);
      store.conversations[cleanId] = {
        state: inherited,
        updatedAt: Date.now(),
      };
      store.pendingNewConv = null;
      store.conversations = trimConversationsLru(store.conversations);
      writeJsonAtomic(filePath, store);
      return { state: inherited, claimedPending: true };
    });
  }

  const store = loadConvStore(env);
  if (store.scopeMode === 'global') {
    return { state: globalState, claimedPending: false };
  }

  if (concrete) {
    const hit = store.conversations[cleanId];
    if (hit && hit.state) {
      return { state: mergeHostFlags(hit.state, globalState), claimedPending: false };
    }
    return { state: buildCleanSessionDefault(globalState), claimedPending: false };
  }

  if (store.pendingNewConv && store.pendingNewConv.state) {
    return {
      state: mergeHostFlags(store.pendingNewConv.state, globalState),
      claimedPending: false,
    };
  }
  return { state: buildCleanSessionDefault(globalState), claimedPending: false };
}

export function loadEffectiveState(convId = '', env = process.env, options = {}) {
  return loadEffectiveStateWithMeta(convId, env, options).state;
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
  if (forceGlobal) {
    return saveState(patchOrUpdater, env);
  }
  const filePath = getConvStatesFilePath(env);
  const storeSnap = loadConvStore(env);
  if (storeSnap.scopeMode === 'global') {
    return saveState(patchOrUpdater, env);
  }

  const globalBefore = loadState(env);
  let hostPatch = null;
  let switchedToGlobal = false;

  const resultState = withFileLock(filePath, () => {
    const store = loadConvStore(env);
    if (store.scopeMode === 'global') {
      switchedToGlobal = true;
      return null;
    }
    const current = concrete
      ? store.conversations[cleanId]?.state
        ? mergeHostFlags(store.conversations[cleanId].state, globalBefore)
        : buildCleanSessionDefault(globalBefore)
      : store.pendingNewConv?.state
        ? mergeHostFlags(store.pendingNewConv.state, globalBefore)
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
    const changedHost = {};
    if (next.cdpCleanerEnabled !== current.cdpCleanerEnabled) {
      changedHost.cdpCleanerEnabled = next.cdpCleanerEnabled;
    }
    if (next.uiDecoratorEnabled !== current.uiDecoratorEnabled) {
      changedHost.uiDecoratorEnabled = next.uiDecoratorEnabled;
    }
    if (next.customAgentBridgeEnabled !== current.customAgentBridgeEnabled) {
      changedHost.customAgentBridgeEnabled = next.customAgentBridgeEnabled;
    }
    if (next.defaultAgentSwapTarget !== current.defaultAgentSwapTarget) {
      changedHost.defaultAgentSwapTarget = next.defaultAgentSwapTarget;
    }
    if (Object.keys(changedHost).length > 0) {
      hostPatch = changedHost;
    }

    if (concrete) {
      store.conversations[cleanId] = {
        state: next,
        updatedAt: Date.now(),
      };
      store.conversations = trimConversationsLru(store.conversations);
    } else if (isEquivalentToCleanDefault(next, buildCleanSessionDefault(globalBefore))) {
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

  if (switchedToGlobal) {
    return saveState(patchOrUpdater, env);
  }

  if (hostPatch) {
    const savedGlobal = saveState(hostPatch, env);
    return mergeHostFlags(resultState, savedGlobal);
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
    if (changed) writeJsonAtomic(filePath, store);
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
        store.conversations = trimConversationsLru(store.conversations);
      }
      if (globalBefore.profile !== 'tech' || globalBefore.spacerMode !== 0) {
        deferredGlobalPatch = { profile: 'tech', spacerMode: 0 };
      }
    } else if (nextMode === 'global' && store.scopeMode === 'session' && concrete) {
      const hit = store.conversations[cleanId]?.state;
      if (hit && (hit.profile !== 'tech' || hit.spacerMode > 0)) {
        deferredGlobalPatch = mergeHostFlags(hit, globalBefore);
      }
    }
    store.scopeMode = nextMode;
    writeJsonAtomic(filePath, store);
  });

  if (deferredGlobalPatch) {
    saveState(deferredGlobalPatch, env);
  } else if (
    nextMode === 'session' &&
    (globalBefore.profile !== 'tech' || globalBefore.spacerMode !== 0)
  ) {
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
