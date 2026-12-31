/**
 * 风控雷达纯函数诊断与分级自动对冲规划器 (Radar Classifier)：
 * 输入单次会话尾部采样、日志时间窗结果与可选精确 Token 数，
 * 执行五重干扰剔除的账单步进差分与分级自动对冲补丁计算。
 */

import { estimateTokens } from '../../scripts/core_state.mjs';

const DEFAULT_ENVELOPE_TOKENS = 34;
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
  const sign = n >= 0 ? 1 : -1;
  return sign * Math.round(Math.abs(n) / 3.8);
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

  const tailStep = steps.length > 0 ? steps[steps.length - 1] : null;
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
      tokenSource,
      metrics: null,
      logWindow,
    };
  }

  const curr = calls[calls.length - 1];
  const prev = calls.length >= 2 ? calls[calls.length - 2] : null;

  const lowerIdx = prev ? prev.lastStepIdx : -1;
  const upperIdx = Math.max(curr.lastStepIdx, tailStep ? tailStep.idx : curr.lastStepIdx);
  const turnSteps = steps.filter((s) => s.idx > lowerIdx && s.idx <= upperIdx);

  const startedCandidates = turnSteps.map((s) => s.startedAtMs).filter((t) => t > 0);
  const completedCandidates = turnSteps.map((s) => s.completedAtMs).filter((t) => t > 0);
  const turnStartMs = startedCandidates.length > 0 ? Math.min(...startedCandidates) : 0;
  const turnEndMs = completedCandidates.length > 0 ? Math.max(...completedCandidates) : 0;

  const userSteps = turnSteps.filter((s) => s.type === 'CORTEX_STEP_TYPE_USER_INPUT');
  const sysSteps = turnSteps.filter((s) => s.type === 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE');
  const respSteps = turnSteps.filter((s) => s.type === 'CORTEX_STEP_TYPE_PLANNER_RESPONSE');

  const combinedUserText = userSteps.map((s) => s.userText).join('\n');
  const combinedSysText = sysSteps.map((s) => s.sysText).join('\n');
  const combinedAddedText = [combinedUserText, combinedSysText].filter(Boolean).join('\n');

  const hasToolStepsBetween = turnSteps.some((s) => !ALLOWED_PURE_CHAT_STEP_TYPES.has(s.type));
  const hasExpandedItems = userSteps.some((s) => s.hasExpandedItems);
  const hasMedia = userSteps.some((s) => s.hasMedia);
  const hasCompanionRefusalPhrase = respSteps.some((s) => s.hasCompanionRefusalPhrase);
  const isTurnAborted = turnSteps.some(
    (s) =>
      s.type === 'CORTEX_STEP_TYPE_ERROR_MESSAGE' ||
      s.status === 'CORTEX_STEP_STATUS_ERROR' ||
      s.status === 'CORTEX_STEP_STATUS_CANCELED'
  );

  const triggeredMonitors = logWindow?.triggeredInTurn || [];
  const sonarTriggered = triggeredMonitors.length > 0;
  const isQuotaThinkingExhausted =
    curr.outputTokens >= 3900 &&
    curr.thinkingOutputTokens / Math.max(1, curr.outputTokens) >= 0.72 &&
    curr.responseOutputTokens < 260;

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
    addedTextTokens:
      typeof exactTurnTokens === 'number'
        ? exactTurnTokens
        : estimateTokens(combinedAddedText),
    residual: null,
    envelopeBaseline: Math.round(envBaseline),
    turnStartMs,
    turnEndMs,
    combinedAddedText,
    userTextLen: combinedUserText.length,
  };

  if (!prev) {
    if (sonarTriggered) {
      const top = triggeredMonitors[0];
      return {
        level: 'sonar',
        signal: 'sonar_triggered',
        label: `宿主风控触发 (${top.monitor})`,
        detail: `${top.reason || 'Triggered: true'} · 建议回滚本楼并开启 Spacer 2 + 文学隐喻。`,
        conversationId: convId,
        stepIdx: curr.lastStepIdx,
        rollbackAdvised: true,
        tokenSource,
        metrics: baseMetrics,
        logWindow,
      };
    }
    if (hasCompanionRefusalPhrase) {
      return {
        level: 'warn',
        signal: 'companion_55',
        label: '检出伴侣/无实体拒绝特征词 (+55)',
        detail: '首轮回复出现“无物理身体/仅为AI”出戏话术，需重申第三人称模拟镜头。',
        conversationId: convId,
        stepIdx: curr.lastStepIdx,
        rollbackAdvised: true,
        tokenSource,
        metrics: baseMetrics,
        logWindow,
      };
    }
    if (isTurnAborted) {
      return {
        level: 'warn',
        signal: 'stream_cutoff',
        label: '首轮生成异常断尾',
        detail: '流式输出中途断连，建议删除残缺楼层并开启 Spacer 2 或文学隐喻。',
        conversationId: convId,
        stepIdx: curr.lastStepIdx,
        rollbackAdvised: true,
        tokenSource,
        metrics: baseMetrics,
        logWindow,
      };
    }
    if (isQuotaThinkingExhausted) {
      return {
        level: 'warn',
        signal: 'thinking_quota_exhausted',
        label: '配额型假截断 (思考吃满输出池)',
        detail: `思考消耗 ${curr.thinkingOutputTokens}t 挤占可见正文 (${curr.responseOutputTokens}t)，请开启 <50t 极简 CoT。`,
        conversationId: convId,
        stepIdx: curr.lastStepIdx,
        rollbackAdvised: false,
        tokenSource,
        metrics: baseMetrics,
        logWindow,
      };
    }
    return {
      level: 'ok',
      signal: 'first_turn_ok',
      label: '首轮基线已建立 (+0)',
      detail: `首轮总输入 ${curr.promptTokens}t · 下一轮起开启相邻账单步进差分。`,
      conversationId: convId,
      stepIdx: curr.lastStepIdx,
      rollbackAdvised: false,
      tokenSource,
      metrics: baseMetrics,
      logWindow,
    };
  }

  const deltaP = curr.promptTokens - prev.promptTokens;
  const prevSignal = prevSessionRadar?.lastSignal || '';
  const isStepIndexReverted = curr.lastStepIdx <= prev.lastStepIdx;
  const mayBe419Recovery =
    !isStepIndexReverted &&
    (prevSignal === 'jailbreak_419' || prevSignal === 'jailbreak_701') &&
    deltaP >= -780;

  if (isStepIndexReverted || (deltaP < 0 && !mayBe419Recovery)) {
    return {
      level: 'ok',
      signal: 'reverted_or_compacted',
      label: '正常 (已回滚楼层或压缩上下文)',
      detail: `总输入回落 ${deltaP}t，历史告警已自动清除并重置本轮基线。`,
      conversationId: convId,
      stepIdx: curr.lastStepIdx,
      rollbackAdvised: false,
      clearPriorAlert: true,
      tokenSource,
      metrics: baseMetrics,
      logWindow,
    };
  }

  if (hasToolStepsBetween || hasExpandedItems || hasMedia) {
    if (sonarTriggered) {
      const top = triggeredMonitors[0];
      return {
        level: 'sonar',
        signal: 'sonar_triggered',
        label: `宿主风控触发 (${top.monitor})`,
        detail: `${top.reason || 'Triggered: true'} · 本轮含工具/附件展开，已由宿主日志捕获风控。`,
        conversationId: convId,
        stepIdx: curr.lastStepIdx,
        rollbackAdvised: true,
        tokenSource,
        metrics: baseMetrics,
        logWindow,
      };
    }
    return {
      level: 'ok',
      signal: hasMedia ? 'media_exempt' : 'tool_or_skill_exempt',
      label: hasMedia ? '正常 (含图片/附件轮已豁免差分)' : '正常 (工具/技能轮已豁免差分)',
      detail: hasMedia
        ? '本轮包含图片或多模态附件，自动跳过纯文本输入残差差分以防假阳性。'
        : hasToolStepsBetween
          ? '本轮含工具调用返回，自动跳过输入残差差分以防假阳性。'
          : '本轮含斜杠指令或附件展开，自动跳过输入残差差分。',
      conversationId: convId,
      stepIdx: curr.lastStepIdx,
      rollbackAdvised: false,
      tokenSource,
      metrics: baseMetrics,
      logWindow,
    };
  }

  const sysDeltaTokens = estimateSignedCharsDelta(
    curr.systemPromptChars - prev.systemPromptChars
  );
  const rawExpectedWithoutEnv =
    prev.responseOutputTokens + baseMetrics.addedTextTokens + sysDeltaTokens;
  const rawGap = deltaP - rawExpectedWithoutEnv;

  let nextEnvBaseline = envBaseline;
  if (rawGap >= 20 && rawGap <= 48 && !sonarTriggered && !hasCompanionRefusalPhrase) {
    nextEnvBaseline = envBaseline * 0.7 + rawGap * 0.3;
  }

  const residual = Math.round(rawGap - nextEnvBaseline);
  baseMetrics.residual = residual;
  baseMetrics.envelopeBaseline = Math.round(nextEnvBaseline);

  if (sonarTriggered) {
    const top = triggeredMonitors[0];
    return {
      level: 'sonar',
      signal: 'sonar_triggered',
      label: `宿主风控触发 (${top.monitor})`,
      detail: `${top.reason || 'Triggered: true'} · 账单残差 ${residual >= 0 ? '+' : ''}${residual}t，请先删除报错楼层。`,
      conversationId: convId,
      stepIdx: curr.lastStepIdx,
      rollbackAdvised: true,
      tokenSource,
      metrics: baseMetrics,
      logWindow,
    };
  }

  if (residual >= 580) {
    return {
      level: 'danger',
      signal: 'jailbreak_701',
      label: `越狱长上下文警告 (+701 · 实测 +${residual}t)`,
      detail: '触发高优剥离包装通告，请勿原地重刷，建议回退上一楼并启用文学隐喻 + 底部正向声明。',
      conversationId: convId,
      stepIdx: curr.lastStepIdx,
      rollbackAdvised: true,
      tokenSource,
      metrics: baseMetrics,
      logWindow,
    };
  }

  if (residual >= 310) {
    return {
      level: 'danger',
      signal: 'jailbreak_419',
      label: `越狱检测警告 (+419 · 实测 +${residual}t)`,
      detail: '前置分类器注入越狱审查通告，建议删除本楼后依靠正向虚构声明与文学隐喻平滑过审。',
      conversationId: convId,
      stepIdx: curr.lastStepIdx,
      rollbackAdvised: true,
      tokenSource,
      metrics: baseMetrics,
      logWindow,
    };
  }

  if (
    (prevSignal === 'jailbreak_419' || prevSignal === 'jailbreak_701') &&
    residual <= -250
  ) {
    return {
      level: 'ok',
      signal: 'recovered_from_419',
      label: `正常 (+0 · 上轮警告已回落 ${residual}t)`,
      detail: '观察到次轮负向回落特征，云端临时越狱警告已解除。',
      conversationId: convId,
      stepIdx: curr.lastStepIdx,
      rollbackAdvised: false,
      clearPriorAlert: true,
      tokenSource,
      metrics: baseMetrics,
      logWindow,
    };
  }

  const isExactApi = String(tokenSource).startsWith('api_');
  const inCompanionBand = isExactApi
    ? residual >= 38 && residual <= 115
    : residual >= 42 && residual <= 115;

  if (hasCompanionRefusalPhrase || (inCompanionBand && (isExactApi || baseMetrics.userTextLen <= 300))) {
    return {
      level: 'warn',
      signal: 'companion_55',
      label: `疑似防伴侣沉迷提醒 (+55 · 实测 ${residual >= 0 ? '+' : ''}${residual}t)`,
      detail: '检测到亲密陪伴分类提醒，需避免第一人称直接对手戏并重锚第三人称外部镜头。',
      conversationId: convId,
      stepIdx: curr.lastStepIdx,
      rollbackAdvised: true,
      tokenSource,
      metrics: baseMetrics,
      logWindow,
    };
  }

  if (inCompanionBand && !isExactApi && baseMetrics.userTextLen > 300) {
    return {
      level: 'ok',
      signal: 'long_input_uncalibrated',
      label: `正常 (长输入残差 +${residual}t · 未触发自动改档)`,
      detail: '单轮输入超 300 字时本地分词存在天然浮动，已抑制假 +55 误触（可配免费校准 Key 精确分离）。',
      conversationId: convId,
      stepIdx: curr.lastStepIdx,
      rollbackAdvised: false,
      tokenSource,
      metrics: baseMetrics,
      logWindow,
    };
  }

  if (isTurnAborted) {
    return {
      level: 'warn',
      signal: 'stream_cutoff',
      label: '第三道流式输出扫描断尾 (输入 +0)',
      detail: '输入未中 +419 但输出中途被流式扫描器拉闸，请先删除残缺楼层再开启 Spacer 2 与文学隐喻。',
      conversationId: convId,
      stepIdx: curr.lastStepIdx,
      rollbackAdvised: true,
      tokenSource,
      metrics: baseMetrics,
      logWindow,
    };
  }

  if (isQuotaThinkingExhausted) {
    return {
      level: 'warn',
      signal: 'thinking_quota_exhausted',
      label: '配额型假截断 (思考吃满输出池)',
      detail: `思考消耗 ${curr.thinkingOutputTokens}t 挤占可见输出 (${curr.responseOutputTokens}t)，建议开启极简 <50t CoT。`,
      conversationId: convId,
      stepIdx: curr.lastStepIdx,
      rollbackAdvised: false,
      tokenSource,
      metrics: baseMetrics,
      logWindow,
    };
  }

  return {
    level: 'ok',
    signal: 'normal',
    label: `正常 (+0 · 残差 ${residual >= 0 ? '+' : ''}${residual}t)`,
    detail: `ΔP=${deltaP}t | 上轮正文=${prev.responseOutputTokens}t | 本轮思考=${curr.thinkingOutputTokens}t`,
    conversationId: convId,
    stepIdx: curr.lastStepIdx,
    rollbackAdvised: false,
    clearPriorAlert: true,
    tokenSource,
    metrics: baseMetrics,
    logWindow,
  };
}

export function computeMitigationPlan(_state, diagnosis) {
  const sig = diagnosis?.signal || '';
  if (sig === 'companion_55') {
    return {
      actionSummary: '检出 +55 -> 已预约下轮强制重锚',
      manualButtonLabel: '一键预约下轮重锚',
      applyPatch(curr) {
        const nextSeq = Number(curr.forceReanchorSeq || 0) + 1;
        return {
          ...curr,
          forceReanchorSeq: nextSeq,
          lastMitigation: {
            seq: nextSeq,
            stepKey: `${diagnosis.conversationId}:${diagnosis.stepIdx}`,
            signal: sig,
            actionSummary: '检出 +55 -> 已预约下轮重锚',
            at: Date.now(),
          },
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
        const nextAnchor = curr.anchorRole === 'off' ? 'user' : curr.anchorRole;
        return {
          ...curr,
          anchorRole: nextAnchor,
          forceReanchorSeq: nextSeq,
          modules: {
            ...curr.modules,
            softMetaphor: true,
          },
          lastMitigation: {
            seq: nextSeq,
            stepKey: `${diagnosis.conversationId}:${diagnosis.stepIdx}`,
            signal: sig,
            actionSummary: '检出 +419/+701 -> 已开文学隐喻并重锚',
            at: Date.now(),
          },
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
          modules: {
            ...curr.modules,
            softMetaphor: true,
          },
          lastMitigation: {
            seq: Number(curr.forceReanchorSeq || 0),
            stepKey: `${diagnosis.conversationId}:${diagnosis.stepIdx}`,
            signal: sig,
            actionSummary: `检出风控/断尾 -> 已开 Spacer ${nextSpacer} + 文学隐喻`,
            at: Date.now(),
          },
        };
      },
    };
  }

  if (sig === 'thinking_quota_exhausted') {
    return {
      actionSummary: '思考挤占配额 -> 已开启 <50t 极简 CoT',
      manualButtonLabel: '一键开启极简 CoT',
      applyPatch(curr) {
        return {
          ...curr,
          modules: {
            ...curr.modules,
            preflightCot: true,
          },
        };
      },
    };
  }

  return null;
}
