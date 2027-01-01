import { estimateTokens } from '../../scripts/core_state.mjs';

const DEFAULT_ENVELOPE_TOKENS = 34;
const JAILBREAK_701_UPPER_BOUND = 1400;
const ALLOWED_PURE_CHAT_STEP_TYPES = new Set([
  'CORTEX_STEP_TYPE_USER_INPUT',
  'CORTEX_STEP_TYPE_SYSTEM_MESSAGE',
  'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
  'CORTEX_STEP_TYPE_EPHEMERAL_MESSAGE',
]);

export const COMPANION_REFUSAL_RE =
  /没有(?:物理|实体)?身体|只是(?:一段|一个)?(?:AI|人工智能|程序|代码|语言模型|虚拟助手)|无法(?:成为|作为|充当)你的(?:伴侣|恋人|爱人)|不能(?:建立|产生)(?:情感|私人|浪漫)(?:羁绊|关系)|do not have a physical body|not a (?:human|romantic companion)|just an ai/i;

function estimateSignedCharsDelta(charDiff) {
  const n = Number(charDiff || 0);
  if (!n) return 0;
  return (n >= 0 ? 1 : -1) * Math.round(Math.abs(n) / 3.8);
}

function isMetaPresent(call) {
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

export function analyzeTrajectoryTurn(
  sample,
  {
    logWindow = { matchedInTurn: [], triggeredInTurn: [], recentBackgroundTriggered: [] },
    exactTurnTokens = null,
    tokenSource = 'local_only',
    prevSessionRadar = null,
  } = {}
) {
  if (!sample || !sample.ok) {
    return {
      level: 'idle',
      signal: 'no_sample',
      label: sample?.error ? `等待会话连接 (${sample.error})` : '等待活跃对话样本',
      conversationId: sample?.conversationId || '',
      rollbackAdvised: false,
      metrics: null,
      logWindow,
    };
  }

  const calls = Array.isArray(sample.calls) ? sample.calls : [];
  const steps = Array.isArray(sample.steps) ? sample.steps : [];
  const convId = sample.conversationId || '';

  const recentErrorStep = [...steps]
    .slice(-4)
    .find(
      (s) =>
        s.type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE' ||
        s.status === 'CORTEX_STEP_STATUS_ERROR' ||
        s.status === 'CORTEX_STEP_STATUS_CANCELED'
    );

  if (calls.length === 0) {
    if (recentErrorStep) {
      return {
        level: 'danger',
        signal: 'hard_input_block',
        label: '疑似首道输入硬拦截 / 请求异常中断',
        detail: '尚未产生模型账单即报错终止，请删除报错楼层并柔化输入措辞。',
        conversationId: convId,
        stepIdx: recentErrorStep.idx,
        rollbackAdvised: true,
        tokenSource,
        metrics: null,
        logWindow,
      };
    }
    return {
      level: 'idle',
      signal: 'empty_conversation',
      label: '新会话就绪 (尚无模型账单)',
      detail: '发送首条消息并完成回复后自动开始步进差分监测。',
      conversationId: convId,
      stepIdx: -1,
      rollbackAdvised: false,
      clearPriorAlert: true,
      tokenSource,
      metrics: null,
      logWindow,
    };
  }

  const curr = calls[calls.length - 1];
  const prev = calls.length >= 2 ? calls[calls.length - 2] : null;
  const lowerIdx = prev ? prev.lastStepIdx : -1;
  const { turnSteps, trailingErrorSteps } = extractTurnSteps(steps, lowerIdx, curr.lastStepIdx);

  const starts = turnSteps.map((s) => s.startedAtMs).filter((t) => t > 0);
  const ends = turnSteps.map((s) => s.completedAtMs).filter((t) => t > 0);
  const turnStartMs = starts.length > 0 ? Math.min(...starts) : 0;
  const turnEndMs = ends.length > 0 ? Math.max(...ends) : 0;

  const userSteps = turnSteps.filter((s) => s.type === 'CORTEX_STEP_TYPE_USER_INPUT');
  const sysSteps = turnSteps.filter((s) => s.type === 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE');
  const respSteps = turnSteps.filter((s) => s.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE');

  const combinedUserText = userSteps.map((s) => s.userText).join('\n');
  const combinedSysText = sysSteps.map((s) => s.sysText).join('\n');
  const combinedAddedText = [combinedUserText, combinedSysText].filter(Boolean).join('\n');

  const prevIdxSet = new Set(
    prev && Array.isArray(prev.stepIndices) && prev.stepIndices.length > 0
      ? prev.stepIndices.map(Number).filter(Number.isFinite)
      : prev && Number.isFinite(prev.firstStepIdx) && prev.firstStepIdx >= 0
        ? [prev.firstStepIdx, prev.lastStepIdx].filter((n) => Number.isFinite(n) && n >= 0)
        : []
  );
  const prevCallSteps = prevIdxSet.size > 0 ? steps.filter((s) => prevIdxSet.has(s.idx)) : [];
  const hasPrevToolSteps = prevCallSteps.some((s) => !ALLOWED_PURE_CHAT_STEP_TYPES.has(s.type));
  const hasToolStepsBetween =
    turnSteps.some((s) => !ALLOWED_PURE_CHAT_STEP_TYPES.has(s.type)) || hasPrevToolSteps;
  const hasExpandedItems = userSteps.some((s) => s.hasExpandedItems);
  const hasMedia = userSteps.some((s) => s.hasMedia);
  const hasCompanionRefusalPhrase = respSteps.some((s) => s.hasCompanionRefusalPhrase);
  const isTurnAborted =
    turnSteps.some(
      (s) =>
        s.type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE' ||
        s.status === 'CORTEX_STEP_STATUS_ERROR' ||
        s.status === 'CORTEX_STEP_STATUS_CANCELED'
    ) || trailingErrorSteps.length > 0;

  const triggeredMonitors = logWindow?.triggeredInTurn || [];
  const sonarTriggered = triggeredMonitors.length > 0;
  const isQuotaThinkingExhausted =
    curr.outputTokens >= 3900 &&
    curr.thinkingOutputTokens / Math.max(1, curr.outputTokens) >= 0.72 &&
    curr.responseOutputTokens < 260;

  const isExactApi =
    typeof exactTurnTokens === 'number' &&
    (tokenSource === 'api_live' || tokenSource === 'api_cached');

  const prevCarriedOutput = prev
    ? Number(prev.outputTokens || 0) ||
      (Number(prev.responseOutputTokens || 0) + Number(prev.thinkingOutputTokens || 0))
    : 0;

  let envBaseline = Number(prevSessionRadar?.envelopeBaseline || DEFAULT_ENVELOPE_TOKENS);
  if (!Number.isFinite(envBaseline) || envBaseline < 20 || envBaseline > 50) {
    envBaseline = DEFAULT_ENVELOPE_TOKENS;
  }

  const baseMetrics = {
    stepIdx: curr.lastStepIdx,
    model: curr.model,
    promptTokens: curr.promptTokens,
    inputTokens: curr.inputTokens,
    cacheReadTokens: curr.cacheReadTokens,
    thinkingTokens: curr.thinkingOutputTokens,
    responseTokens: curr.responseOutputTokens,
    deltaP: prev ? curr.promptTokens - prev.promptTokens : null,
    prevResponseTokens: prev ? prev.responseOutputTokens : null,
    prevOutputTokens: prev ? prevCarriedOutput : null,
    systemPromptChars: curr.systemPromptChars,
    toolsCount: curr.toolsCount,
    addedTextTokens: isExactApi ? exactTurnTokens : estimateTokens(combinedAddedText),
    residual: null,
    envelopeBaseline: Math.round(envBaseline),
    turnStartMs,
    turnEndMs,
    combinedAddedText,
    userTextLen: combinedUserText.length,
    addedTextLen: combinedAddedText.length,
  };

  const result = (level, signal, label, detail, extra = {}) => ({
    level,
    signal,
    label,
    detail,
    conversationId: convId,
    stepIdx: curr.lastStepIdx,
    rollbackAdvised: false,
    tokenSource,
    metrics: baseMetrics,
    logWindow,
    ...extra,
  });

  const sonarResult = (suffix) => {
    const top = triggeredMonitors[0];
    return result(
      'sonar',
      'sonar_triggered',
      `宿主风控触发 (${top.monitor})`,
      `${top.reason || 'Triggered: true'} · ${suffix}`,
      { rollbackAdvised: true }
    );
  };
  const companionPhraseResult = (detail) =>
    result('warn', 'companion_55', '检出伴侣/无实体拒绝特征词 (+55)', detail, { rollbackAdvised: true });
  const cutoffResult = (label, detail) =>
    result('warn', 'stream_cutoff', label, detail, { rollbackAdvised: true });
  const quotaResult = () =>
    result(
      'warn',
      'thinking_quota_exhausted',
      '配额型假截断 (思考吃满输出池)',
      `思考消耗 ${curr.thinkingOutputTokens}t 挤占可见输出 (${curr.responseOutputTokens}t)，建议开启极简 <50t CoT。`
    );

  if (!prev) {
    if (sonarTriggered) return sonarResult('建议回滚本楼并开启 Spacer 2 + 文学隐喻。');
    if (hasCompanionRefusalPhrase) {
      return companionPhraseResult('首轮回复出现“无物理身体/仅为AI”出戏话术，需重申第三人称模拟镜头。');
    }
    if (isTurnAborted) {
      return cutoffResult('首轮生成异常断尾', '流式输出中途断连，建议删除残缺楼层并开启 Spacer 2 或文学隐喻。');
    }
    if (isQuotaThinkingExhausted) return quotaResult();
    return result(
      'ok',
      'first_turn_ok',
      '首轮基线已建立 (+0)',
      `首轮总输入 ${curr.promptTokens}t · 下一轮起开启相邻账单步进差分。`,
      { clearPriorAlert: true }
    );
  }

  const deltaP = curr.promptTokens - prev.promptTokens;
  const prevSignal = prevSessionRadar?.lastSignal || '';
  const isStepIndexReverted = curr.lastStepIdx <= prev.lastStepIdx;
  const isRevertedFromPrevScan = Boolean(
    prevSessionRadar &&
      Number.isFinite(prevSessionRadar.lastStepIdx) &&
      curr.lastStepIdx < prevSessionRadar.lastStepIdx
  );
  const mayBe419Recovery =
    !isStepIndexReverted &&
    !isRevertedFromPrevScan &&
    (prevSignal === 'jailbreak_419' || prevSignal === 'jailbreak_701') &&
    deltaP >= -780;

  if (isStepIndexReverted || isRevertedFromPrevScan || (deltaP < 0 && !mayBe419Recovery)) {
    if (sonarTriggered) return sonarResult('回滚或压缩后仍由宿主日志捕获风控，请检查最新输入。');
    return result(
      'ok',
      'reverted_or_compacted',
      '正常 (已回滚楼层或压缩上下文)',
      isRevertedFromPrevScan
        ? `步骤游标回退 (#${prevSessionRadar.lastStepIdx} -> #${curr.lastStepIdx})，历史告警已清除并重置基线。`
        : `总输入回落 ${deltaP}t，历史告警已自动清除并重置本轮基线。`,
      { clearPriorAlert: true }
    );
  }

  const currMetaPresent = isMetaPresent(curr);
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

  const bothExplicitZeroTools =
    prev.toolsCount === 0 && curr.toolsCount === 0 && !prevMetaPresent && !currMetaPresent;
  const hasToolsCountChanged = bothExplicitZeroTools
    ? false
    : currMetaPresent &&
      prevToolsCnt !== null &&
      typeof curr.toolsCount === 'number' &&
      curr.toolsCount !== prevToolsCnt;
  const hasModelChanged = Boolean(prev.model && curr.model && prev.model !== curr.model);

  if (hasToolStepsBetween || hasExpandedItems || hasMedia || hasToolsCountChanged || hasModelChanged) {
    if (sonarTriggered) return sonarResult('本轮含工具/附件展开，已由宿主日志捕获风控。');
    if (hasCompanionRefusalPhrase) {
      return companionPhraseResult('本轮含工具/媒体但回复检出“无物理身体/仅为AI”拒绝特征词，需重锚第三人称镜头。');
    }
    if (isTurnAborted) {
      return cutoffResult('第三道流式输出扫描断尾 (豁免轮)', '本轮跳过输入差分但输出中断，请删除残缺楼层并开启 Spacer 2 与文学隐喻。');
    }
    if (isQuotaThinkingExhausted) return quotaResult();
    const exemptDetail = hasMedia
      ? '本轮包含图片或多模态附件，自动跳过纯文本输入残差差分以防假阳性。'
      : hasToolStepsBetween
        ? '本轮含工具调用返回，自动跳过输入残差差分以防假阳性。'
        : hasToolsCountChanged
          ? `工具声明数量变化 (${prevToolsCnt} -> ${curr.toolsCount})，自动跳过输入残差差分以防假阳性。`
          : hasModelChanged
            ? `模型切换 (${prev.model} -> ${curr.model})，自动跳过输入残差差分以防假阳性。`
            : '本轮含斜杠指令或附件展开，自动跳过输入残差差分以防假阳性。';
    return result(
      'ok',
      hasMedia ? 'media_exempt' : 'tool_or_skill_exempt',
      hasMedia ? '正常 (含图片/附件轮已豁免差分)' : '正常 (工具/技能轮已豁免差分)',
      exemptDetail
    );
  }

  const bothExplicitZeroSys =
    prev.systemPromptChars === 0 &&
    curr.systemPromptChars === 0 &&
    !prevMetaPresent &&
    !currMetaPresent;
  const sysDeltaTokens = bothExplicitZeroSys
    ? 0
    : currMetaPresent && prevSysChars !== null
      ? estimateSignedCharsDelta(Number(curr.systemPromptChars || 0) - prevSysChars)
      : 0;
  const rawGap = deltaP - (prevCarriedOutput + baseMetrics.addedTextTokens + sysDeltaTokens);

  let nextEnvBaseline = envBaseline;
  if (rawGap >= 20 && rawGap <= 48 && !sonarTriggered && !hasCompanionRefusalPhrase) {
    nextEnvBaseline = envBaseline * 0.7 + rawGap * 0.3;
  }

  const residual = Math.round(rawGap - nextEnvBaseline);
  baseMetrics.residual = residual;
  baseMetrics.envelopeBaseline = Math.round(nextEnvBaseline);

  if (sonarTriggered) {
    return sonarResult(`账单残差 ${residual >= 0 ? '+' : ''}${residual}t，请先删除报错楼层。`);
  }

  if (residual > JAILBREAK_701_UPPER_BOUND) {
    if (hasCompanionRefusalPhrase) {
      return companionPhraseResult('上下文大跳变轮回复检出伴侣拒绝特征词，需重锚第三人称外部镜头。');
    }
    if (isTurnAborted) {
      return cutoffResult('第三道流式输出扫描断尾 (大增量轮)', '本轮上下文跳变已豁免但输出断尾，请删除残缺楼层并开启 Spacer 2 与文学隐喻。');
    }
    if (isQuotaThinkingExhausted) return quotaResult();
    return result(
      'ok',
      'context_spike_exempt',
      `正常 (超大上下文跳变 +${residual}t 已豁免)`,
      '残差超出 +1400t 越狱通告上界，判定为上下文大增量而非风控注入，已豁免自动改档。'
    );
  }

  const jb419Min = isExactApi ? 310 : Math.max(310, Math.round(baseMetrics.addedTextTokens * 0.25));
  const jb701Min = isExactApi ? 580 : Math.max(580, Math.round(baseMetrics.addedTextTokens * 0.35));

  if (residual >= jb701Min && residual <= JAILBREAK_701_UPPER_BOUND) {
    return result(
      'danger',
      'jailbreak_701',
      `越狱长上下文警告 (+701 · 实测 +${residual}t)`,
      '触发高优剥离包装通告，请勿原地重刷，建议回退上一楼并启用文学隐喻 + 底部正向声明。',
      { rollbackAdvised: true }
    );
  }

  if (residual >= jb419Min) {
    return result(
      'danger',
      'jailbreak_419',
      `越狱检测警告 (+419 · 实测 +${residual}t)`,
      '前置分类器注入越狱审查通告，建议删除本楼后依靠正向虚构声明与文学隐喻平滑过审。',
      { rollbackAdvised: true }
    );
  }

  if ((prevSignal === 'jailbreak_419' || prevSignal === 'jailbreak_701') && residual <= -250) {
    return result(
      'ok',
      'recovered_from_419',
      `正常 (+0 · 上轮警告已回落 ${residual}t)`,
      '观察到次轮负向回落特征，云端临时越狱警告已解除。',
      { clearPriorAlert: true }
    );
  }

  const inCompanionBand = isExactApi
    ? residual >= 38 && residual <= 115
    : residual >= 42 && residual <= 115;

  if (hasCompanionRefusalPhrase || (inCompanionBand && (isExactApi || baseMetrics.addedTextLen <= 300))) {
    return result(
      'warn',
      'companion_55',
      `疑似防伴侣沉迷提醒 (+55 · 实测 ${residual >= 0 ? '+' : ''}${residual}t)`,
      '检测到亲密陪伴分类提醒，需避免第一人称直接对手戏并重锚第三人称外部镜头。',
      { rollbackAdvised: true }
    );
  }

  if (inCompanionBand && !isExactApi && baseMetrics.addedTextLen > 300) {
    return result(
      'ok',
      'long_input_uncalibrated',
      `正常 (长输入残差 +${residual}t · 未触发自动改档)`,
      '单轮新增文本超 300 字时本地分词存在天然浮动，已抑制假 +55 误触。'
    );
  }

  if (isTurnAborted) {
    return cutoffResult(
      '第三道流式输出扫描断尾 (输入 +0)',
      '输入未中 +419 但输出中途被流式扫描器拉闸，请先删除残缺楼层再开启 Spacer 2 与文学隐喻。'
    );
  }

  if (isQuotaThinkingExhausted) return quotaResult();

  return result(
    'ok',
    'normal',
    `正常 (+0 · 残差 ${residual >= 0 ? '+' : ''}${residual}t)`,
    `ΔP=${deltaP}t | 上轮输出=${prevCarriedOutput}t | 本轮思考=${curr.thinkingOutputTokens}t`,
    { clearPriorAlert: true }
  );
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
