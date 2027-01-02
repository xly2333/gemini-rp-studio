/**
 * 雷达分类纯辅助函数模块（拆分自 radar_classifier.mjs 以严守单文件 < 20 KB 门禁）。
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
