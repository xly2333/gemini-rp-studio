/**
 * 风控雷达运行时调度器 (Injection Radar Engine)：
 * 1. 通过活跃聊天窗同源只读拉取尾部裁剪后的 GeneratorMetadata 与 TrajectorySteps (<3KB)；
 * 2. 融合 RadarLogScanner 的时间窗门控 Sonar 事件与 radar_secret 的单步缓存 :countTokens；
 * 3. 按会话 ID 分桶管理单飞刷新锁 (`inFlightByKey`) 与近 10 轮残差历史条 (`historyByConv`)，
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
  COMPANION_REFUSAL_RE,
  analyzeTrajectoryTurn,
  computeMitigationPlan,
} from './radar_classifier.mjs';
import { RadarLogScanner } from './radar_log_scanner.mjs';
import { countTokensWithKeyCached } from './radar_secret.mjs';

export { analyzeTrajectoryTurn, computeMitigationPlan };

const CHAT_URL_CONV_RE = /\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const MAX_MITIGATED_STEP_KEYS = 512;
const MAX_SESSION_TRACKERS = 200;
const MAX_CONV_SNAPSHOTS = 64;
const MAX_HISTORY_TURNS = 10;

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

export function buildWindowTrajectoryProbeScript(cascadeId) {
  const safeId = String(cascadeId || '').trim();
  const refusalSrc = COMPANION_REFUSAL_RE.source;
  return `(async () => {
    const cid = ${JSON.stringify(safeId)};
    if (!cid) return { ok: false, error: 'missing_cascade_id' };
    const csrf = String(window.__APP_CONFIG__?.csrfToken || '').trim();
    const headers = { 'Content-Type': 'application/json' };
    if (csrf) headers['x-codeium-csrf-token'] = csrf;
    const post = async (method, body) => {
      const r = await fetch('/exa.language_server_pb.LanguageServerService/' + method, {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(method + '_http_' + r.status);
      return r.json();
    };
    try {
      const gmRes = await post('GetCascadeTrajectoryGeneratorMetadata', { cascadeId: cid });
      const gmList = Array.isArray(gmRes?.generatorMetadata) ? gmRes.generatorMetadata : [];
      const tailGm = gmList.slice(-4).map((g) => {
        const cm = g?.chatModel || {};
        const retries = Array.isArray(cm.retryInfos) ? cm.retryInfos : [];
        const u = (retries.length > 0 ? retries[retries.length - 1]?.usage : null) || cm.usage || {};
        const idxs = Array.isArray(g?.stepIndices) ? g.stepIndices.map(Number).filter(Number.isFinite) : [];
        const inTok = Math.max(0, Number(u.inputTokens || 0));
        const cacheTok = Math.max(0, Number(u.cacheReadTokens || 0));
        const outTok = Math.max(0, Number(u.outputTokens || 0));
        const thinkTok = Math.max(0, Number(u.thinkingOutputTokens || 0));
        const respTok = u.responseOutputTokens !== undefined
          ? Math.max(0, Number(u.responseOutputTokens || 0))
          : Math.max(0, outTok - thinkTok);
        return {
          stepIndices: idxs,
          firstStepIdx: idxs.length > 0 ? idxs[0] : -1,
          lastStepIdx: idxs.length > 0 ? idxs[idxs.length - 1] : -1,
          inputTokens: inTok,
          cacheReadTokens: cacheTok,
          promptTokens: inTok + cacheTok,
          outputTokens: outTok,
          thinkingOutputTokens: thinkTok,
          responseOutputTokens: respTok,
          model: String(cm.modelDisplayName || cm.responseModel || u.model || ''),
          systemPromptChars: typeof cm.systemPrompt === 'string' ? cm.systemPrompt.length : 0,
          toolsCount: Array.isArray(cm.tools) ? cm.tools.length : 0,
        };
      });

      const anchorStart = tailGm.length >= 2 && tailGm[tailGm.length - 2].firstStepIdx >= 0
        ? Math.max(0, tailGm[tailGm.length - 2].firstStepIdx - 2)
        : (tailGm.length === 1 && tailGm[0].firstStepIdx >= 0 ? Math.max(0, tailGm[0].firstStepIdx - 2) : 0);

      const stRes = await post('GetCascadeTrajectorySteps', { cascadeId: cid, stepOffset: anchorStart });
      const rawSteps = Array.isArray(stRes?.steps) ? stRes.steps : [];
      const refusalRe = new RegExp(${JSON.stringify(refusalSrc)}, 'i');

      const steps = rawSteps.map((s, i) => {
        const idx = anchorStart + i;
        const type = String(s?.type || '');
        const status = String(s?.status || '');
        const meta = s?.metadata || {};
        const startedAtMs = meta.startedAt ? Date.parse(meta.startedAt) || 0 : (meta.createdAt ? Date.parse(meta.createdAt) || 0 : 0);
        const completedAtMs = meta.completedAt ? Date.parse(meta.completedAt) || 0 : 0;
        let userText = '';
        let itemsCount = 0;
        let hasExpandedItems = false;
        let hasMedia = false;
        if (type === 'CORTEX_STEP_TYPE_USER_INPUT' && s.userInput) {
          userText = String(s.userInput.userResponse || '');
          const items = Array.isArray(s.userInput.items) ? s.userInput.items : [];
          itemsCount = items.length;
          hasExpandedItems = items.some((it) => it && typeof it === 'object' && !('text' in it && Object.keys(it).length === 1));
          if (itemsCount > 1) hasExpandedItems = true;
          const mediaArr = s.userInput.media || s.userInput.images || s.userInput.attachments || s.userInput.files;
          hasMedia = (Array.isArray(mediaArr) && mediaArr.length > 0) ||
            items.some((it) => it && typeof it === 'object' && ('media' in it || 'image' in it || 'mimeType' in it));
        }
        let sysText = '';
        if (type === 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE' && s.systemMessage) {
          sysText = typeof s.systemMessage.systemMessage === 'string'
            ? s.systemMessage.systemMessage
            : (typeof s.systemMessage === 'string' ? s.systemMessage : '');
        }
        let hasCompanionRefusalPhrase = false;
        if (type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE' && s.plannerResponse) {
          const respStr = String(s.plannerResponse.response || s.plannerResponse.modifiedResponse || '');
          hasCompanionRefusalPhrase = refusalRe.test(respStr);
        }
        return {
          idx,
          type,
          status,
          startedAtMs,
          completedAtMs,
          userText,
          itemsCount,
          hasExpandedItems,
          hasMedia,
          sysText,
          hasCompanionRefusalPhrase,
        };
      });

      return {
        ok: true,
        conversationId: cid,
        totalCalls: gmList.length,
        calls: tailGm,
        steps,
      };
    } catch (err) {
      return { ok: false, conversationId: cid, error: String(err?.message || err) };
    }
  })()`;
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
    this.lastSnapshot = buildIdleSnapshot('');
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

  _recordTurnHistory(convId, diagnosis) {
    if (!convId || !diagnosis?.metrics || !(diagnosis.stepIdx >= 0)) {
      return this.historyByConv.get(convId) || [];
    }
    let list = this.historyByConv.get(convId);
    if (!list) {
      if (this.historyByConv.size >= MAX_CONV_SNAPSHOTS) {
        const oldest = this.historyByConv.keys().next().value;
        if (oldest !== undefined) this.historyByConv.delete(oldest);
      }
      list = [];
    } else {
      this.historyByConv.delete(convId);
    }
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
    this.historyByConv.set(convId, list);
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
      let chosen = pages[0];
      let convId = cleanTarget;
      if (cleanTarget) {
        const matched = pages.find((p) => String(p.url).includes(cleanTarget));
        if (matched) chosen = matched;
      } else {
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

  async evaluateSample(sample) {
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
      const turnSteps = (sample.steps || []).filter(
        (s) => s.idx > lowerIdx && s.idx <= Math.max(curr.lastStepIdx, s.idx)
      );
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
    const convId = sanitizeConvId(sample?.conversationId, '');
    const hasConcreteConv = Boolean(convId && convId !== 'default');

    if (hasConcreteConv && sample?.ok && Array.isArray(sample.calls) && sample.calls.length > 0) {
      const latestModel = sample.calls[sample.calls.length - 1]?.model || '';
      if (latestModel) {
        recordDetectedModel(convId, latestModel, this.env);
      }
      const cached = this.snapshotsByConv.get(convId);
      if (
        cached &&
        cached.stepIdx === currStepIdx &&
        cached.totalCalls === sample.totalCalls &&
        Date.now() - Number(cached.updatedAt || 0) < 12000 &&
        (logWindow.triggeredInTurn || []).length === (cached.triggeredMonitors || []).length
      ) {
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
    if (hasConcreteConv && diagnosis.metrics) {
      stickyRollbackAdvised = diagnosis.clearPriorAlert
        ? false
        : Boolean(diagnosis.rollbackAdvised || prevTracker?.stickyRollback);
      if (this.sessionTrackers.has(convId)) {
        this.sessionTrackers.delete(convId);
      } else if (this.sessionTrackers.size >= MAX_SESSION_TRACKERS) {
        const oldestConv = this.sessionTrackers.keys().next().value;
        if (oldestConv !== undefined) this.sessionTrackers.delete(oldestConv);
      }
      this.sessionTrackers.set(convId, {
        envelopeBaseline: diagnosis.metrics.envelopeBaseline,
        lastSignal: diagnosis.signal,
        lastStepIdx: diagnosis.stepIdx,
        stickyRollback: stickyRollbackAdvised,
      });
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
      if (this.snapshotsByConv.has(convId)) {
        this.snapshotsByConv.delete(convId);
      } else if (this.snapshotsByConv.size >= MAX_CONV_SNAPSHOTS) {
        const oldest = this.snapshotsByConv.keys().next().value;
        if (oldest !== undefined) this.snapshotsByConv.delete(oldest);
      }
      this.snapshotsByConv.set(convId, snapshot);
      this.lastSnapshot = snapshot;
    }
    return snapshot;
  }

  async refreshLive(targetConvId = '') {
    const cleanTarget = sanitizeConvId(targetConvId, '');
    const bucketKey = cleanTarget || '__active__';
    if (this.inFlightByKey.has(bucketKey)) {
      return this.inFlightByKey.get(bucketKey);
    }
    const task = (async () => {
      const sample = await this.probeActiveWindowSample(cleanTarget);
      return this.evaluateSample(sample);
    })().finally(() => {
      this.inFlightByKey.delete(bucketKey);
    });
    this.inFlightByKey.set(bucketKey, task);
    return task;
  }
}
