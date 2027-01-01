/**
 * 风控雷达运行时调度器 (Injection Radar Engine)：
 * 1. 通过活跃聊天窗同源只读拉取尾部裁剪后的 GeneratorMetadata 与 TrajectorySteps (<3KB)；
 * 2. 融合 RadarLogScanner 的时间窗门控 Sonar 事件与 radar_secret 的单步缓存 :countTokens；
 * 3. 按会话 ID 串行化评估锁 (`evalLocksByConv`) 与防旧覆盖序号 (`lastProbeSeqByConv`)，
 *    自动对冲仅在具体会话 (concrete convId) 内生效，绝不误写空白页预置或跨会话串台。
 */

import { sanitizeConvId } from '../../scripts/core_state.mjs';
import {
  loadEffectiveState,
  recordDetectedModel,
  saveEffectiveState,
} from '../../scripts/session_scope.mjs';
import {
  evaluateOverCdpWebSocket,
  fetchJsonWithTimeout,
  readActivePortInfo,
} from './cdp_cleaner.mjs';
import {
  analyzeTrajectoryTurn,
  computeMitigationPlan,
  extractTurnSteps,
} from './radar_classifier.mjs';
import { RadarLogScanner } from './radar_log_scanner.mjs';
import { buildWindowTrajectoryProbeScript } from './radar_probe.mjs';
import { countTokensWithKeyCached, getRadarSecretEpoch } from './radar_secret.mjs';

export { analyzeTrajectoryTurn, buildWindowTrajectoryProbeScript, computeMitigationPlan };

const CHAT_URL_CONV_RE = /\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const MAX_MITIGATED_STEP_KEYS = 512;
const MAX_SESSION_TRACKERS = 200;
const MAX_CONV_SNAPSHOTS = 64;
const MAX_HISTORY_TURNS = 10;

function lruSet(map, key, value, maxSize) {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function buildIdleSnapshot(convId = '') {
  return {
    level: 'idle',
    signal: 'booting',
    label: '雷达就绪 · 等待本会话扫描',
    detail: '',
    conversationId: convId,
    stepIdx: -1,
    rollbackAdvised: false,
    stickyRollbackAdvised: false,
    mitigation: null,
    tokenSource: 'local_only',
    metrics: null,
    history: [],
    backgroundMonitorCount: 0,
    updatedAt: 0,
  };
}

export class RadarEngine {
  constructor({ env = process.env, onMitigated = null, fetchFn = globalThis.fetch } = {}) {
    this.env = env;
    this.onMitigated = onMitigated;
    this.fetchFn = fetchFn;
    this.logScanner = new RadarLogScanner({ env });
    this.sessionTrackers = new Map();
    this.snapshotsByConv = new Map();
    this.historyByConv = new Map();
    this.mitigatedStepKeys = new Set();
    this.inFlightByKey = new Map();
    this.evalLocksByConv = new Map();
    this.lastProbeSeqByConv = new Map();
    this.probeSeq = 0;
  }

  getSnapshot(convId = '') {
    const cleanId = sanitizeConvId(convId, '');
    if (cleanId && cleanId !== 'default') {
      const hit = this.snapshotsByConv.get(cleanId);
      if (hit) {
        return { ...hit, history: this.historyByConv.get(cleanId) || [] };
      }
      return buildIdleSnapshot(cleanId);
    }
    return buildIdleSnapshot('');
  }

  markMitigated(convId, stepIdx, signal, summary = '') {
    const cleanId = sanitizeConvId(convId, '');
    if (!cleanId || cleanId === 'default') return null;
    const existing = this.snapshotsByConv.get(cleanId) || null;
    const sig = String(signal || existing?.signal || '').trim();
    const resolvedIdx = Number.isFinite(Number(stepIdx))
      ? Number(stepIdx)
      : Number.isFinite(existing?.stepIdx)
        ? existing.stepIdx
        : -1;
    if (sig && resolvedIdx >= 0) {
      const dedupeKey = `${cleanId}:${resolvedIdx}:${sig}`;
      if (!this.mitigatedStepKeys.has(dedupeKey)) {
        if (this.mitigatedStepKeys.size >= MAX_MITIGATED_STEP_KEYS) {
          const oldestKey = this.mitigatedStepKeys.values().next().value;
          if (oldestKey !== undefined) this.mitigatedStepKeys.delete(oldestKey);
        }
        this.mitigatedStepKeys.add(dedupeKey);
      }
    }
    if (!existing) return null;
    const updated = {
      ...existing,
      mitigation: {
        applied: true,
        alreadyApplied: false,
        summary: String(summary || existing.mitigation?.summary || '已执行一键对冲'),
        signal: sig,
      },
      updatedAt: Date.now(),
    };
    lruSet(this.snapshotsByConv, cleanId, updated, MAX_CONV_SNAPSHOTS);
    return updated;
  }

  _pruneAfterStep(convId, maxStepIdx, includeEqualForMitigation = false) {
    const list = this.historyByConv.get(convId);
    if (list) {
      if (maxStepIdx < 0) {
        this.historyByConv.delete(convId);
      } else {
        const kept = list.filter((item) => item.stepIdx <= maxStepIdx);
        if (kept.length === 0) this.historyByConv.delete(convId);
        else this.historyByConv.set(convId, kept);
      }
    }
    const prefix = `${convId}:`;
    for (const key of [...this.mitigatedStepKeys]) {
      if (!key.startsWith(prefix)) continue;
      if (maxStepIdx < 0) {
        this.mitigatedStepKeys.delete(key);
        continue;
      }
      const rest = key.slice(prefix.length);
      const sep = rest.indexOf(':');
      const keyIdx = sep > 0 ? Number(rest.slice(0, sep)) : NaN;
      if (
        Number.isFinite(keyIdx) &&
        (includeEqualForMitigation ? keyIdx >= maxStepIdx : keyIdx > maxStepIdx)
      ) {
        this.mitigatedStepKeys.delete(key);
      }
    }
  }

  _recordTurnHistory(convId, diagnosis) {
    if (!convId || !diagnosis?.metrics || !(diagnosis.stepIdx >= 0)) {
      return this.historyByConv.get(convId) || [];
    }
    const list = this.historyByConv.get(convId) || [];
    const entry = {
      stepIdx: diagnosis.stepIdx,
      signal: diagnosis.signal,
      level: diagnosis.level,
      label: diagnosis.label,
      deltaP: diagnosis.metrics.deltaP,
      residual: diagnosis.metrics.residual,
      thinkingTokens: diagnosis.metrics.thinkingTokens,
      at: Date.now(),
    };
    const existingIdx = list.findIndex((item) => item.stepIdx === entry.stepIdx);
    if (existingIdx >= 0) {
      list[existingIdx] = entry;
    } else {
      list.push(entry);
      if (list.length > MAX_HISTORY_TURNS) {
        list.splice(0, list.length - MAX_HISTORY_TURNS);
      }
    }
    lruSet(this.historyByConv, convId, list, MAX_CONV_SNAPSHOTS);
    return list;
  }

  async probeActiveWindowSample(targetConvId = '') {
    const cleanTarget = sanitizeConvId(targetConvId, '');
    const portInfo = readActivePortInfo(this.env);
    if (!portInfo.found || !portInfo.port) {
      return { ok: false, conversationId: cleanTarget, error: 'cdp_offline' };
    }
    try {
      const list = await fetchJsonWithTimeout(
        `http://127.0.0.1:${portInfo.port}/json/list`,
        900
      );
      const pages = (Array.isArray(list) ? list : []).filter(
        (t) =>
          t &&
          t.type === 'page' &&
          t.webSocketDebuggerUrl &&
          CHAT_URL_CONV_RE.test(String(t.url || ''))
      );
      if (pages.length === 0) {
        return { ok: false, conversationId: cleanTarget, error: 'no_active_chat_tab' };
      }
      let chosen = null;
      let convId = '';
      if (cleanTarget) {
        const targetLower = cleanTarget.toLowerCase();
        chosen =
          pages.find((p) => {
            const m = CHAT_URL_CONV_RE.exec(String(p.url || ''));
            return m && m[1].toLowerCase() === targetLower;
          }) || null;
        if (!chosen) {
          return { ok: false, conversationId: cleanTarget, error: 'target_conv_not_found' };
        }
        convId = cleanTarget;
      } else {
        chosen = pages[0];
        const m = CHAT_URL_CONV_RE.exec(String(chosen.url));
        convId = m ? m[1] : '';
      }
      if (!convId) return { ok: false, conversationId: '', error: 'missing_conv_id' };
      const expr = buildWindowTrajectoryProbeScript(convId);
      const sample = await evaluateOverCdpWebSocket(
        chosen.webSocketDebuggerUrl,
        expr,
        2200,
        true
      );
      return sample || { ok: false, conversationId: convId, error: 'empty_eval' };
    } catch (err) {
      return {
        ok: false,
        conversationId: cleanTarget,
        error: err?.message || 'probe_failed',
      };
    }
  }

  evaluateSample(sample, { force = false, probeSeq = 0 } = {}) {
    const convId = sanitizeConvId(sample?.conversationId, '');
    const lockKey = convId && convId !== 'default' ? convId : '__anonymous__';
    const prevLock = this.evalLocksByConv.get(lockKey) || Promise.resolve();
    const task = prevLock
      .catch(() => {})
      .then(() => this._evaluateSampleUnlocked(sample, { force: Boolean(force), probeSeq }));
    const cleanup = task.finally(() => {
      if (this.evalLocksByConv.get(lockKey) === cleanup) {
        this.evalLocksByConv.delete(lockKey);
      }
    });
    this.evalLocksByConv.set(lockKey, cleanup);
    return task;
  }

  async _evaluateSampleUnlocked(sample, { force = false, probeSeq = 0 } = {}) {
    const convId = sanitizeConvId(sample?.conversationId, '');
    const hasConcreteConv = Boolean(convId && convId !== 'default');
    if (hasConcreteConv && probeSeq > 0) {
      const lastSeq = this.lastProbeSeqByConv.get(convId) || 0;
      if (probeSeq < lastSeq) return this.getSnapshot(convId);
    }

    this.logScanner.scanNow();

    let turnStartMs = 0;
    let turnEndMs = 0;
    let combinedAddedText = '';
    let currStepIdx = -1;

    if (sample?.ok && Array.isArray(sample.calls) && sample.calls.length > 0) {
      const calls = sample.calls;
      const curr = calls[calls.length - 1];
      const prev = calls.length >= 2 ? calls[calls.length - 2] : null;
      currStepIdx = curr.lastStepIdx;
      const lowerIdx = prev ? prev.lastStepIdx : -1;
      const { turnSteps } = extractTurnSteps(sample.steps || [], lowerIdx, curr.lastStepIdx);
      const starts = turnSteps.map((s) => s.startedAtMs).filter((t) => t > 0);
      const ends = turnSteps.map((s) => s.completedAtMs).filter((t) => t > 0);
      if (starts.length > 0) turnStartMs = Math.min(...starts);
      if (ends.length > 0) turnEndMs = Math.max(...ends);

      const uTxt = turnSteps
        .filter((s) => s.type === 'CORTEX_STEP_TYPE_USER_INPUT')
        .map((s) => s.userText)
        .join('\n');
      const sTxt = turnSteps
        .filter((s) => s.type === 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE')
        .map((s) => s.sysText)
        .join('\n');
      combinedAddedText = [uTxt, sTxt].filter(Boolean).join('\n');
    }

    const logWindow = this.logScanner.queryForStepWindow(turnStartMs, turnEndMs);
    const secretEpoch = getRadarSecretEpoch();

    if (hasConcreteConv && sample?.ok && Array.isArray(sample.calls) && sample.calls.length > 0) {
      const latestModel = sample.calls[sample.calls.length - 1]?.model || '';
      if (latestModel) recordDetectedModel(convId, latestModel, this.env);
      const cached = this.snapshotsByConv.get(convId);
      if (
        !force &&
        cached &&
        cached.stepIdx === currStepIdx &&
        cached.totalCalls === sample.totalCalls &&
        cached.secretEpoch === secretEpoch &&
        Date.now() - Number(cached.updatedAt || 0) < 12000 &&
        (logWindow.triggeredInTurn || []).length === (cached.triggeredMonitors || []).length
      ) {
        if (probeSeq > 0) lruSet(this.lastProbeSeqByConv, convId, probeSeq, MAX_SESSION_TRACKERS);
        return cached;
      }
    }

    let exactTurnTokens = null;
    let tokenSource = 'local_only';
    if (hasConcreteConv && sample?.ok && sample.calls?.length >= 2 && combinedAddedText) {
      const tokRes = await countTokensWithKeyCached({
        cacheKey: `${convId}:${currStepIdx}`,
        text: combinedAddedText,
        env: this.env,
        fetchFn: this.fetchFn,
      });
      exactTurnTokens = tokRes.exactTokens;
      tokenSource = tokRes.source;
    }

    const prevTracker = hasConcreteConv ? this.sessionTrackers.get(convId) || null : null;
    const diagnosis = analyzeTrajectoryTurn(sample, {
      logWindow,
      exactTurnTokens,
      tokenSource,
      prevSessionRadar: prevTracker,
    });

    let stickyRollbackAdvised = Boolean(diagnosis.rollbackAdvised);
    if (hasConcreteConv) {
      const latestCall =
        sample?.ok && Array.isArray(sample.calls) && sample.calls.length > 0
          ? sample.calls[sample.calls.length - 1]
          : null;
      const currSysChars = Number(latestCall?.systemPromptChars || 0);
      const currToolsCnt = Number(latestCall?.toolsCount || 0);
      const currHasMeta = Boolean(
        latestCall &&
          (latestCall.hasSystemPrompt ||
            latestCall.hasTools ||
            currSysChars > 0 ||
            currToolsCnt > 0)
      );
      const isResetSignal =
        diagnosis.signal === 'empty_conversation' ||
        diagnosis.signal === 'reverted_or_compacted';
      const nextMeta = isResetSignal
        ? currHasMeta
          ? {
              lastKnownSystemPromptChars: currSysChars,
              lastKnownToolsCount: currToolsCnt,
              lastKnownMetaStepIdx: diagnosis.stepIdx ?? -1,
            }
          : {
              lastKnownSystemPromptChars: null,
              lastKnownToolsCount: null,
              lastKnownMetaStepIdx: -1,
            }
        : currHasMeta
          ? {
              lastKnownSystemPromptChars: currSysChars,
              lastKnownToolsCount: currToolsCnt,
              lastKnownMetaStepIdx: diagnosis.stepIdx ?? -1,
            }
          : {
              lastKnownSystemPromptChars: prevTracker?.lastKnownSystemPromptChars ?? null,
              lastKnownToolsCount: prevTracker?.lastKnownToolsCount ?? null,
              lastKnownMetaStepIdx: prevTracker?.lastKnownMetaStepIdx ?? -1,
            };

      const isStepBack = Boolean(
        prevTracker &&
          Number.isFinite(prevTracker.lastStepIdx) &&
          currStepIdx < prevTracker.lastStepIdx
      );
      if (diagnosis.clearPriorAlert) {
        stickyRollbackAdvised = false;
        this._pruneAfterStep(convId, currStepIdx, true);
        lruSet(
          this.sessionTrackers,
          convId,
          {
            envelopeBaseline:
              diagnosis.metrics?.envelopeBaseline || prevTracker?.envelopeBaseline || 34,
            lastSignal: diagnosis.signal,
            lastStepIdx: diagnosis.stepIdx ?? -1,
            stickyRollback: false,
            ...nextMeta,
          },
          MAX_SESSION_TRACKERS
        );
      } else {
        if (isStepBack) this._pruneAfterStep(convId, currStepIdx, true);
        stickyRollbackAdvised = Boolean(diagnosis.rollbackAdvised || prevTracker?.stickyRollback);
        if (diagnosis.metrics) {
          lruSet(
            this.sessionTrackers,
            convId,
            {
              envelopeBaseline: diagnosis.metrics.envelopeBaseline,
              lastSignal: diagnosis.signal,
              lastStepIdx: diagnosis.stepIdx,
              stickyRollback: stickyRollbackAdvised,
              ...nextMeta,
            },
            MAX_SESSION_TRACKERS
          );
        }
      }
    }

    const state = loadEffectiveState(convId, this.env);
    const plan = hasConcreteConv ? computeMitigationPlan(state, diagnosis) : null;
    let mitigation = null;

    if (plan && hasConcreteConv) {
      const dedupeKey = `${convId}:${diagnosis.stepIdx}:${diagnosis.signal}`;
      if (state.profile === 'tech') {
        mitigation = {
          applied: false,
          exemptReason: 'Tech 开发模式自动豁免改档',
          manualLabel: plan.manualButtonLabel,
          signal: diagnosis.signal,
        };
      } else if (!state.autoMitigate) {
        mitigation = {
          applied: false,
          exemptReason: '自动对冲已手动关闭',
          manualLabel: plan.manualButtonLabel,
          signal: diagnosis.signal,
        };
      } else if (this.mitigatedStepKeys.has(dedupeKey)) {
        mitigation = {
          applied: true,
          alreadyApplied: true,
          summary: state.lastMitigation?.actionSummary || plan.actionSummary,
          signal: diagnosis.signal,
        };
      } else {
        if (this.mitigatedStepKeys.size >= MAX_MITIGATED_STEP_KEYS) {
          const oldestKey = this.mitigatedStepKeys.values().next().value;
          if (oldestKey !== undefined) this.mitigatedStepKeys.delete(oldestKey);
        }
        this.mitigatedStepKeys.add(dedupeKey);
        const nextState = saveEffectiveState(convId, (curr) => plan.applyPatch(curr), this.env);
        if (typeof this.onMitigated === 'function') {
          try {
            await this.onMitigated(nextState, convId);
          } catch {}
        }
        mitigation = {
          applied: true,
          alreadyApplied: false,
          summary: plan.actionSummary,
          signal: diagnosis.signal,
        };
      }
    }

    const history = hasConcreteConv ? this._recordTurnHistory(convId, diagnosis) : [];
    const cleanMetrics = diagnosis.metrics
      ? {
          stepIdx: diagnosis.metrics.stepIdx,
          model: diagnosis.metrics.model,
          promptTokens: diagnosis.metrics.promptTokens,
          thinkingTokens: diagnosis.metrics.thinkingTokens,
          responseTokens: diagnosis.metrics.responseTokens,
          deltaP: diagnosis.metrics.deltaP,
          prevResponseTokens: diagnosis.metrics.prevResponseTokens,
          addedTextTokens: diagnosis.metrics.addedTextTokens,
          residual: diagnosis.metrics.residual,
          envelopeBaseline: diagnosis.metrics.envelopeBaseline,
        }
      : null;

    const snapshot = {
      level: diagnosis.level,
      signal: diagnosis.signal,
      label: diagnosis.label,
      detail: diagnosis.detail || '',
      conversationId: convId,
      stepIdx: diagnosis.stepIdx ?? -1,
      totalCalls: Number(sample?.totalCalls || 0),
      secretEpoch,
      rollbackAdvised: Boolean(diagnosis.rollbackAdvised),
      stickyRollbackAdvised,
      mitigation,
      tokenSource: diagnosis.tokenSource || 'local_only',
      metrics: cleanMetrics,
      history: [...history],
      triggeredMonitors: (logWindow.triggeredInTurn || []).map((e) => ({
        monitor: e.monitor,
        severity: e.severity,
        reason: e.reason,
      })),
      backgroundMonitorCount: (logWindow.recentBackgroundTriggered || []).length,
      updatedAt: Date.now(),
    };

    if (hasConcreteConv) {
      lruSet(this.snapshotsByConv, convId, snapshot, MAX_CONV_SNAPSHOTS);
      if (probeSeq > 0) lruSet(this.lastProbeSeqByConv, convId, probeSeq, MAX_SESSION_TRACKERS);
    }
    return snapshot;
  }

  async refreshLive(targetConvId = '', { force = false } = {}) {
    const cleanTarget = sanitizeConvId(targetConvId, '');
    const bucketKey = cleanTarget || '__active__';
    if (!force && this.inFlightByKey.has(bucketKey)) {
      return this.inFlightByKey.get(bucketKey);
    }
    const prevInFlight = force ? this.inFlightByKey.get(bucketKey) : null;
    const myProbeSeq = ++this.probeSeq;
    const task = (async () => {
      if (prevInFlight) {
        try {
          await prevInFlight;
        } catch {}
      }
      const sample = await this.probeActiveWindowSample(cleanTarget);
      return this.evaluateSample(sample, { force: Boolean(force), probeSeq: myProbeSeq });
    })().finally(() => {
      if (this.inFlightByKey.get(bucketKey) === task) {
        this.inFlightByKey.delete(bucketKey);
      }
    });
    this.inFlightByKey.set(bucketKey, task);
    return task;
  }
}
