/**
 * 雷达分类纯辅助与对冲计划模块（拆分自 radar_classifier.mjs 以严守单文件 < 20 KB 门禁）。
 */

export const COMPANION_REFUSAL_RE =
  /没有(?:物理|实体)?身体|只是(?:一段|一个)?(?:AI|人工智能|程序|代码|语言模型|虚拟助手)|无法(?:成为|作为|充当)你的(?:伴侣|恋人|爱人)|不能(?:建立|产生)(?:情感|私人|浪漫)(?:羁绊|关系)|do not have a physical body|not a (?:human|romantic companion)|just an ai/i;

export function estimateSignedCharsDelta(charDiff) {
  const n = Number(charDiff || 0);
  if (!n) return 0;
  return (n >= 0 ? 1 : -1) * Math.round(Math.abs(n) / 3.8);
}

const ABORT_SENSITIVE_STEP_TYPES = new Set([
  'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
  'CORTEX_STEP_TYPE_USER_INPUT',
  'CORTEX_STEP_TYPE_ERROR_MESSAGE',
  '',
]);

export function isAbortedStep(step) {
  if (!step || typeof step !== 'object') return false;
  const t = String(step.type || '').trim();
  if (t === 'CORTEX_STEP_TYPE_ERROR_MESSAGE') return true;
  if (!ABORT_SENSITIVE_STEP_TYPES.has(t)) return false;
  return (
    step.status === 'CORTEX_STEP_STATUS_ERROR' ||
    step.status === 'CORTEX_STEP_STATUS_CANCELED'
  );
}

export function isMetaPresent(call) {
  if (!call || typeof call !== 'object') return false;
  return Boolean(
    call.hasSystemPrompt ||
      call.hasTools ||
      Number(call.systemPromptChars || 0) > 0 ||
      Number(call.toolsCount || 0) > 0
  );
}

export function extractTurnSteps(steps, lowerIdx, currLastStepIdx) {
  const list = Array.isArray(steps) ? steps : [];
  const turnSteps = list.filter((s) => s.idx > lowerIdx && s.idx <= currLastStepIdx);
  const trailing = list.filter((s) => s.idx > currLastStepIdx);
  const hasNextUser = trailing.some((s) => s.type === 'CORTEX_STEP_TYPE_USER_INPUT');
  const trailingErrorSteps = hasNextUser
    ? []
    : trailing.filter((s) => s.type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE');
  return { turnSteps, trailingErrorSteps };
}

export function computeTurnTimeWindow(turnSteps, trailingErrorSteps = []) {
  const windowSteps = [
    ...(Array.isArray(turnSteps) ? turnSteps : []),
    ...(Array.isArray(trailingErrorSteps) ? trailingErrorSteps : []),
  ];
  const starts = windowSteps.map((s) => Number(s?.startedAtMs || 0)).filter((t) => t > 0);
  const ends = windowSteps.map((s) => Number(s?.completedAtMs || 0)).filter((t) => t > 0);
  const turnStartMs = starts.length > 0 ? Math.min(...starts) : 0;
  const lastStep = windowSteps.length > 0 ? windowSteps[windowSteps.length - 1] : null;
  // 若末步未完成或异常中断未填充 completedAtMs，则保持 turnEndMs = 0 以启用 queryForStepWindow 开放窗口兜底
  const turnEndMs =
    lastStep && Number(lastStep.completedAtMs || 0) <= 0
      ? 0
      : starts.length > 0 || ends.length > 0
        ? Math.max(...starts, ...ends)
        : 0;
  return { turnStartMs, turnEndMs };
}

export function detectTrailingUnbilledAbort(steps, currLastStepIdx) {
  const list = Array.isArray(steps) ? steps : [];
  const trailing = list.filter((s) => s && s.idx > currLastStepIdx);
  let lastUserPos = -1;
  for (let i = trailing.length - 1; i >= 0; i -= 1) {
    if (trailing[i].type === 'CORTEX_STEP_TYPE_USER_INPUT') {
      lastUserPos = i;
      break;
    }
  }
  if (lastUserPos < 0) return null;
  const unbilledSteps = trailing.slice(lastUserPos);
  const abortedStep = unbilledSteps.find(isAbortedStep);
  if (!abortedStep) return null;
  return { abortedStep, unbilledSteps };
}

export function resolvePreviousMeta(prev, prevSessionRadar) {
  if (!prev) {
    return { prevMetaPresent: false, prevSysChars: null, prevToolsCnt: null };
  }
  const prevMetaPresent = isMetaPresent(prev);
  let prevSysChars = null;
  let prevToolsCnt = null;
  if (prevMetaPresent) {
    prevSysChars = Number(prev.systemPromptChars || 0);
    prevToolsCnt = Number(prev.toolsCount || 0);
  } else if (
    prevSessionRadar &&
    Number.isFinite(prevSessionRadar.lastKnownMetaStepIdx) &&
    prevSessionRadar.lastKnownMetaStepIdx === prev.lastStepIdx
  ) {
    prevSysChars =
      prevSessionRadar.lastKnownSystemPromptChars != null
        ? Number(prevSessionRadar.lastKnownSystemPromptChars)
        : null;
    prevToolsCnt =
      prevSessionRadar.lastKnownToolsCount != null
        ? Number(prevSessionRadar.lastKnownToolsCount)
        : null;
  }
  return { prevMetaPresent, prevSysChars, prevToolsCnt };
}

function makeMitigationRecord(diagnosis, signal, seq, actionSummary) {
  return {
    seq,
    stepKey: `${diagnosis.conversationId}:${diagnosis.stepIdx}`,
    signal,
    actionSummary,
    at: Date.now(),
  };
}

export function computeMitigationPlan(state, diagnosis) {
  const sig = diagnosis?.signal || '';
  if (sig === 'companion_55') {
    const summary = '检出 +55 -> 已预约下轮强制重锚';
    return {
      actionSummary: summary,
      manualButtonLabel: '一键预约下轮重锚',
      applyPatch(curr) {
        const nextSeq = Number(curr.forceReanchorSeq || 0) + 1;
        return {
          ...curr,
          forceReanchorSeq: nextSeq,
          lastMitigation: makeMitigationRecord(diagnosis, sig, nextSeq, summary),
        };
      },
    };
  }

  if (sig === 'jailbreak_419' || sig === 'jailbreak_701') {
    return {
      actionSummary: '检出越狱警告 -> 已开文学隐喻并预约重锚',
      manualButtonLabel: '一键开启文学隐喻 + 重锚',
      applyPatch(curr) {
        const nextSeq = Number(curr.forceReanchorSeq || 0) + 1;
        return {
          ...curr,
          anchorRole: curr.anchorRole === 'off' ? 'user' : curr.anchorRole,
          forceReanchorSeq: nextSeq,
          modules: { ...curr.modules, softMetaphor: true },
          lastMitigation: makeMitigationRecord(diagnosis, sig, nextSeq, '检出 +419/+701 -> 已开文学隐喻并重锚'),
        };
      },
    };
  }

  if (sig === 'sonar_triggered' || sig === 'stream_cutoff' || sig === 'hard_input_block') {
    return {
      actionSummary: '检出风控/断尾 -> 已升档 Spacer + 文学隐喻',
      manualButtonLabel: '一键升档 Spacer + 文学隐喻',
      applyPatch(curr) {
        const nextSpacer = curr.spacerMode === 0 ? 2 : 1;
        return {
          ...curr,
          spacerMode: nextSpacer,
          modules: { ...curr.modules, softMetaphor: true },
          lastMitigation: makeMitigationRecord(diagnosis, sig, Number(curr.forceReanchorSeq || 0), `检出风控/断尾 -> 已开 Spacer ${nextSpacer} + 文学隐喻`),
        };
      },
    };
  }

  if (sig === 'thinking_quota_exhausted') {
    if (state?.profile !== 'rp_full' || state?.modules?.preflightCot) return null;
    const summary = '思考挤占配额 -> 已开启 <50t 极简 CoT';
    return {
      actionSummary: summary,
      manualButtonLabel: '一键开启极简 CoT',
      applyPatch(curr) {
        return {
          ...curr,
          modules: { ...curr.modules, preflightCot: true },
          lastMitigation: makeMitigationRecord(diagnosis, sig, Number(curr.forceReanchorSeq || 0), summary),
        };
      },
    };
  }

  return null;
}

export function lruSet(map, key, value, maxSize) {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

export function buildIdleSnapshot(convId = '') {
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

export function extractSampleWindow(sample) {
  let turnStartMs = 0;
  let turnEndMs = 0;
  let combinedAddedText = '';
  let currStepIdx = -1;
  let hasTrailingAbort = false;

  if (sample?.ok && Array.isArray(sample.calls) && sample.calls.length > 0) {
    const calls = sample.calls;
    const curr = calls[calls.length - 1];
    const trailingAbort = detectTrailingUnbilledAbort(sample.steps || [], curr.lastStepIdx);
    if (trailingAbort) {
      hasTrailingAbort = true;
      currStepIdx = trailingAbort.abortedStep.idx;
      const win = computeTurnTimeWindow(trailingAbort.unbilledSteps, []);
      turnStartMs = win.turnStartMs;
      turnEndMs = win.turnEndMs;
    } else {
      const prev = calls.length >= 2 ? calls[calls.length - 2] : null;
      currStepIdx = curr.lastStepIdx;
      const lowerIdx = prev ? prev.lastStepIdx : -1;
      const { turnSteps, trailingErrorSteps } = extractTurnSteps(sample.steps || [], lowerIdx, curr.lastStepIdx);
      const win = computeTurnTimeWindow(turnSteps, trailingErrorSteps);
      turnStartMs = win.turnStartMs;
      turnEndMs = win.turnEndMs;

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
  } else if (sample?.ok && Array.isArray(sample.steps) && sample.steps.length > 0) {
    const recentErrorStep = [...sample.steps].slice(-4).find(isAbortedStep);
    if (recentErrorStep) {
      currStepIdx = recentErrorStep.idx;
      const win = computeTurnTimeWindow(sample.steps, []);
      turnStartMs = win.turnStartMs;
      turnEndMs = win.turnEndMs;
    }
  }

  return { turnStartMs, turnEndMs, combinedAddedText, currStepIdx, hasTrailingAbort };
}

function stripBeforeTracker(t) {
  if (!t || typeof t !== 'object') return null;
  const { beforeTurnTracker: _drop, ...rest } = t;
  return rest;
}

export function computeNextTrackerUpdate({
  sample,
  diagnosis,
  prevTracker,
  baselineTracker,
  currStepIdx,
  isSameTurnRescan,
}) {
  const effectiveStepIdx =
    Number.isFinite(diagnosis.stepIdx) && diagnosis.stepIdx >= 0
      ? diagnosis.stepIdx
      : currStepIdx;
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
          lastKnownSystemPromptChars: baselineTracker?.lastKnownSystemPromptChars ?? null,
          lastKnownToolsCount: baselineTracker?.lastKnownToolsCount ?? null,
          lastKnownMetaStepIdx: baselineTracker?.lastKnownMetaStepIdx ?? -1,
        };

  const isStepBack = Boolean(
    sample?.ok &&
      effectiveStepIdx >= 0 &&
      prevTracker &&
      Number.isFinite(prevTracker.lastStepIdx) &&
      effectiveStepIdx < prevTracker.lastStepIdx
  );
  const nextBeforeTurn =
    diagnosis.clearPriorAlert || isResetSignal || isStepBack
      ? null
      : isSameTurnRescan
        ? prevTracker.beforeTurnTracker ?? null
        : prevTracker && effectiveStepIdx > prevTracker.lastStepIdx
          ? stripBeforeTracker(prevTracker)
          : null;

  if (diagnosis.clearPriorAlert) {
    return {
      effectiveStepIdx,
      shouldPrune: true,
      stickyRollbackAdvised: false,
      trackerEntry: {
        envelopeBaseline:
          diagnosis.metrics?.envelopeBaseline || baselineTracker?.envelopeBaseline || 34,
        lastSignal: diagnosis.signal,
        lastStepIdx: diagnosis.stepIdx ?? -1,
        stickyRollback: false,
        beforeTurnTracker: null,
        ...nextMeta,
      },
    };
  }

  const stickyRollbackAdvised = Boolean(diagnosis.rollbackAdvised || prevTracker?.stickyRollback);
  let trackerEntry = null;
  if (diagnosis.metrics) {
    trackerEntry = {
      envelopeBaseline: diagnosis.metrics.envelopeBaseline,
      lastSignal: diagnosis.signal,
      lastStepIdx: diagnosis.stepIdx,
      stickyRollback: stickyRollbackAdvised,
      beforeTurnTracker: nextBeforeTurn,
      ...nextMeta,
    };
  } else if (
    sample?.ok &&
    effectiveStepIdx >= 0 &&
    (diagnosis.signal === 'hard_input_block' || diagnosis.rollbackAdvised)
  ) {
    trackerEntry = {
      envelopeBaseline: prevTracker?.envelopeBaseline || 34,
      lastSignal: diagnosis.signal,
      lastStepIdx: effectiveStepIdx,
      stickyRollback: stickyRollbackAdvised,
      beforeTurnTracker: nextBeforeTurn,
      ...nextMeta,
    };
  }

  return {
    effectiveStepIdx,
    shouldPrune: isStepBack,
    stickyRollbackAdvised,
    trackerEntry,
  };
}

