/**
 * 多会话动态换核、MCP/技能热挂载与 AI 自挂载续跑队列存储层 (session_mounts.json)。
 *
 * 安全红线：本模块仅保存代理 ID、MCP ID、技能 ID 与布尔开关，绝不持久化任何 command/args/env/headers/URL。
 */

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  readJsonFileSafe,
  resolveDataDir,
  sanitizeConvId,
  withFileLock,
  writeJsonAtomic,
} from './state_io.mjs';

export const MAX_MOUNT_CONVS = 200;
export const MAX_MOUNT_IDS = 32;
export const PENDING_MOUNT_TTL_MS = 30 * 60 * 1000;
export const AUTO_CONTINUE_TTL_MS = 60 * 1000;
export const AUTO_CONTINUE_COOLDOWN_MS = 30 * 1000;
export const MAX_AUTO_CONTINUE_CHAIN = 2;

const KERNEL_ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const MOUNT_ID_RE = /^[A-Za-z0-9._:@/-]{1,96}$/;

export function getSessionMountsFilePath(env = process.env) {
  return path.join(resolveDataDir(env), 'session_mounts.json');
}

export function normalizeMountKernel(raw) {
  const cleaned = String(raw || '').trim().toLowerCase();
  if (!cleaned || cleaned === 'inherit' || cleaned === 'global') return '';
  if (cleaned === 'off' || cleaned === 'main' || cleaned === 'default' || cleaned === 'none') {
    return 'off';
  }
  if (!KERNEL_ID_RE.test(cleaned)) return '';
  return cleaned;
}

export function normalizeMountIdList(list, maxItems = MAX_MOUNT_IDS) {
  const arr = Array.isArray(list) ? list : typeof list === 'string' ? list.split(',') : [];
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const id = String(raw || '').trim();
    if (!id || id.includes('..') || !MOUNT_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= maxItems) break;
  }
  return out;
}

function isMountEntryEmpty(entry) {
  return !entry || (!entry.kernel && entry.mcpIds.length === 0 && entry.skillIds.length === 0);
}

function normalizeEntry(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    kernel: normalizeMountKernel(src.kernel),
    mcpIds: normalizeMountIdList(src.mcpIds),
    skillIds: normalizeMountIdList(src.skillIds),
  };
}

function normalizeStore(raw = {}, now = Date.now()) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let pendingNewConv = null;
  if (src.pendingNewConv && typeof src.pendingNewConv === 'object') {
    const stagedAt = Number(src.pendingNewConv.stagedAt || 0);
    const ent = normalizeEntry(src.pendingNewConv);
    if (stagedAt > 0 && now - stagedAt <= PENDING_MOUNT_TTL_MS && !isMountEntryEmpty(ent)) {
      pendingNewConv = { ...ent, stagedAt };
    }
  }

  const conversations = {};
  if (src.conversations && typeof src.conversations === 'object') {
    for (const [cid, entry] of Object.entries(src.conversations)) {
      const key = sanitizeConvId(cid, '');
      if (!key || key === 'default' || !entry || typeof entry !== 'object') continue;
      const norm = normalizeEntry(entry);
      if (isMountEntryEmpty(norm)) continue;
      conversations[key] = { ...norm, updatedAt: Number(entry.updatedAt || 0) };
    }
  }

  const autoContinueQueue = {};
  if (src.autoContinueQueue && typeof src.autoContinueQueue === 'object') {
    for (const [cid, item] of Object.entries(src.autoContinueQueue)) {
      const key = sanitizeConvId(cid, '');
      if (!key || key === 'default' || !item || typeof item !== 'object') continue;
      const createdAt = Number(item.createdAt || 0);
      const ticketId = String(item.ticketId || '').trim();
      const prompt = String(item.prompt || '').trim().slice(0, 240);
      const chainCount = Math.max(1, Math.min(10, Number(item.chainCount || 1)));
      if (!ticketId || !prompt || createdAt <= 0 || now - createdAt > AUTO_CONTINUE_TTL_MS) continue;
      autoContinueQueue[key] = { ticketId, prompt, createdAt, chainCount };
    }
  }

  const autoContinueHistory = {};
  if (src.autoContinueHistory && typeof src.autoContinueHistory === 'object') {
    for (const [cid, item] of Object.entries(src.autoContinueHistory)) {
      const key = sanitizeConvId(cid, '');
      if (!key || key === 'default' || !item || typeof item !== 'object') continue;
      const lastAt = Number(item.lastAt || 0);
      const count = Math.max(0, Number(item.count || 0));
      if (lastAt > 0 && now - lastAt <= AUTO_CONTINUE_COOLDOWN_MS && count > 0) {
        autoContinueHistory[key] = { lastAt, count };
      }
    }
  }

  return {
    version: 1,
    aiSelfMountHintEnabled: Boolean(src.aiSelfMountHintEnabled),
    aiAutoContinueEnabled: Boolean(src.aiAutoContinueEnabled),
    pendingNewConv,
    conversations,
    autoContinueQueue,
    autoContinueHistory,
  };
}

function trimConvsLru(conversations, maxEntries = MAX_MOUNT_CONVS) {
  const entries = Object.entries(conversations || {});
  if (entries.length <= maxEntries) return conversations || {};
  entries.sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0));
  return Object.fromEntries(entries.slice(0, maxEntries));
}

export function loadSessionMounts(env = process.env) {
  const filePath = getSessionMountsFilePath(env);
  return normalizeStore(readJsonFileSafe(filePath, () => ({})));
}

export function getEffectiveConvMount(convId = '', env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const store = loadSessionMounts(env);
  if (concrete && store.conversations[cleanId]) {
    const ent = store.conversations[cleanId];
    return {
      kernel: ent.kernel,
      mcpIds: [...ent.mcpIds],
      skillIds: [...ent.skillIds],
      hasOverride: true,
      isPending: false,
      updatedAt: ent.updatedAt,
    };
  }
  if (!concrete && store.pendingNewConv) {
    return {
      kernel: store.pendingNewConv.kernel,
      mcpIds: [...store.pendingNewConv.mcpIds],
      skillIds: [...store.pendingNewConv.skillIds],
      hasOverride: true,
      isPending: true,
      updatedAt: store.pendingNewConv.stagedAt,
    };
  }
  return {
    kernel: '',
    mcpIds: [],
    skillIds: [],
    hasOverride: false,
    isPending: false,
    updatedAt: 0,
  };
}

export function updateConvMount(convId = '', patchOrUpdater = {}, env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const filePath = getSessionMountsFilePath(env);
  return withFileLock(filePath, () => {
    const store = loadSessionMounts(env);
    const curr = concrete
      ? store.conversations[cleanId] || { kernel: '', mcpIds: [], skillIds: [] }
      : store.pendingNewConv || { kernel: '', mcpIds: [], skillIds: [] };
    const rawNext =
      typeof patchOrUpdater === 'function'
        ? patchOrUpdater({ kernel: curr.kernel, mcpIds: [...curr.mcpIds], skillIds: [...curr.skillIds] })
        : { ...curr, ...(patchOrUpdater || {}) };
    const next = normalizeEntry(rawNext);
    const now = Date.now();
    if (concrete) {
      if (isMountEntryEmpty(next)) {
        delete store.conversations[cleanId];
      } else {
        store.conversations[cleanId] = { ...next, updatedAt: now };
        store.conversations = trimConvsLru(store.conversations);
      }
    } else if (isMountEntryEmpty(next)) {
      store.pendingNewConv = null;
    } else {
      store.pendingNewConv = { ...next, stagedAt: now };
    }
    writeJsonAtomic(filePath, store);
    return {
      ...next,
      hasOverride: !isMountEntryEmpty(next),
      isPending: !concrete && !isMountEntryEmpty(next),
      updatedAt: isMountEntryEmpty(next) ? 0 : now,
    };
  });
}

export function clearConvMount(convId = '', env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  const concrete = Boolean(cleanId && cleanId !== 'default');
  const filePath = getSessionMountsFilePath(env);
  return withFileLock(filePath, () => {
    const store = loadSessionMounts(env);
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

export function claimPendingNewConvMount(convId = '', env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  if (!cleanId || cleanId === 'default') return null;
  const filePath = getSessionMountsFilePath(env);
  return withFileLock(filePath, () => {
    const store = loadSessionMounts(env);
    if (store.conversations[cleanId]) return { ...store.conversations[cleanId], claimed: false };
    if (!store.pendingNewConv) return null;
    const claimed = {
      kernel: store.pendingNewConv.kernel,
      mcpIds: [...store.pendingNewConv.mcpIds],
      skillIds: [...store.pendingNewConv.skillIds],
      updatedAt: Date.now(),
    };
    store.conversations[cleanId] = claimed;
    store.pendingNewConv = null;
    store.conversations = trimConvsLru(store.conversations);
    writeJsonAtomic(filePath, store);
    return { ...claimed, claimed: true };
  });
}

export function setMountHostFlags(patch = {}, env = process.env) {
  const filePath = getSessionMountsFilePath(env);
  return withFileLock(filePath, () => {
    const store = loadSessionMounts(env);
    if (typeof patch.aiSelfMountHintEnabled === 'boolean') {
      store.aiSelfMountHintEnabled = patch.aiSelfMountHintEnabled;
    }
    if (typeof patch.aiAutoContinueEnabled === 'boolean') {
      store.aiAutoContinueEnabled = patch.aiAutoContinueEnabled;
    }
    writeJsonAtomic(filePath, store);
    return {
      aiSelfMountHintEnabled: store.aiSelfMountHintEnabled,
      aiAutoContinueEnabled: store.aiAutoContinueEnabled,
    };
  });
}

export function enqueueAutoContinue(convId = '', opts = {}, env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  if (!cleanId || cleanId === 'default') {
    return { ok: false, reason: 'missing_conv_id' };
  }
  const maxChain = Math.max(1, Math.min(5, Number(opts.maxChain || MAX_AUTO_CONTINUE_CHAIN)));
  const prompt = String(opts.prompt || '已挂载所需工具/内核，请继续刚才的任务。').trim().slice(0, 240);
  const filePath = getSessionMountsFilePath(env);
  return withFileLock(filePath, () => {
    const now = Date.now();
    const store = normalizeStore(readJsonFileSafe(filePath, () => ({})), now);
    const hist = store.autoContinueHistory[cleanId];
    const nextChain = hist ? hist.count + 1 : 1;
    if (nextChain > maxChain) {
      return { ok: false, reason: 'chain_limit', chainCount: hist.count, maxChain };
    }
    const ticket = {
      ticketId: randomUUID(),
      prompt,
      createdAt: now,
      chainCount: nextChain,
    };
    store.autoContinueQueue[cleanId] = ticket;
    writeJsonAtomic(filePath, store);
    return { ok: true, ticket };
  });
}

export function consumeAutoContinue(convId = '', ticketId = '', env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  if (!cleanId || cleanId === 'default') return null;
  const filePath = getSessionMountsFilePath(env);
  return withFileLock(filePath, () => {
    const now = Date.now();
    const store = normalizeStore(readJsonFileSafe(filePath, () => ({})), now);
    const queued = store.autoContinueQueue[cleanId];
    if (!queued) return null;
    if (ticketId && queued.ticketId !== ticketId) return null;
    delete store.autoContinueQueue[cleanId];
    store.autoContinueHistory[cleanId] = { lastAt: now, count: queued.chainCount };
    writeJsonAtomic(filePath, store);
    return queued;
  });
}

export function resetAutoContinueChain(convId = '', env = process.env) {
  const cleanId = sanitizeConvId(convId, '');
  if (!cleanId || cleanId === 'default') return false;
  const filePath = getSessionMountsFilePath(env);
  return withFileLock(filePath, () => {
    const store = loadSessionMounts(env);
    let changed = false;
    if (store.autoContinueHistory[cleanId]) {
      delete store.autoContinueHistory[cleanId];
      changed = true;
    }
    if (store.autoContinueQueue[cleanId]) {
      delete store.autoContinueQueue[cleanId];
      changed = true;
    }
    if (changed) writeJsonAtomic(filePath, store);
    return changed;
  });
}
