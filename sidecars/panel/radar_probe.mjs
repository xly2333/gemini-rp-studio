/**
 * 浏览器端 CDP 同源只读轨迹探针生成器 (Radar Probe)：
 * 拆分自 radar_engine.mjs，生成的异步表达式完全自包含（不引用外部词法变量），
 * 仅回传尾部裁剪后的账单元数据与步骤摘要 (<3KB)。
 */

import { COMPANION_REFUSAL_RE } from './radar_classifier.mjs';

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
        const respTok = u.responseOutputTokens != null && u.responseOutputTokens !== ''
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
          hasSystemPrompt: typeof cm.systemPrompt === 'string' && cm.systemPrompt.length > 0,
          hasTools: Array.isArray(cm.tools) && cm.tools.length > 0,
        };
      });

      const prevGm = tailGm.length >= 2 ? tailGm[tailGm.length - 2] : null;
      const prevMinIdx = prevGm && Array.isArray(prevGm.stepIndices) && prevGm.stepIndices.length > 0
        ? Math.min(...prevGm.stepIndices)
        : (prevGm ? prevGm.firstStepIdx : -1);
      const singleMinIdx = tailGm.length === 1 && Array.isArray(tailGm[0].stepIndices) && tailGm[0].stepIndices.length > 0
        ? Math.min(...tailGm[0].stepIndices)
        : (tailGm.length === 1 ? tailGm[0].firstStepIdx : -1);
      const anchorStart = prevMinIdx >= 0
        ? Math.max(0, prevMinIdx - 2)
        : (singleMinIdx >= 0 ? Math.max(0, singleMinIdx - 2) : 0);

      const stRes = await post('GetCascadeTrajectorySteps', { cascadeId: cid, stepOffset: anchorStart });
      const rawSteps = Array.isArray(stRes?.steps) ? stRes.steps : [];
      const refusalRe = new RegExp(${JSON.stringify(refusalSrc)}, 'i');

      const steps = rawSteps.map((s, i) => {
        const rawIdx = Number(s?.stepIndex ?? s?.index);
        const idx = Number.isFinite(rawIdx) ? rawIdx : anchorStart + i;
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
          const hasMediaArr = [
            s.userInput.media,
            s.userInput.images,
            s.userInput.attachments,
            s.userInput.files,
          ].some((a) => Array.isArray(a) && a.length > 0);
          hasMedia = hasMediaArr ||
            items.some((it) => it && typeof it === 'object' && ('media' in it || 'image' in it || 'mimeType' in it));
        }
        let sysText = '';
        let isSystemNotice = false;
        if (type === 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE' && s.systemMessage) {
          const sm = s.systemMessage;
          const agentContent = sm.agentMessage?.content;
          const agentText = Array.isArray(agentContent)
            ? agentContent
                .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
                .join('')
            : '';
          sysText =
            typeof sm.systemMessage === 'string' && sm.systemMessage
              ? sm.systemMessage
              : typeof sm.message === 'string' && sm.message
                ? sm.message
                : typeof agentContent === 'string' && agentContent
                  ? agentContent
                  : agentText
                    ? agentText
                    : typeof sm === 'string'
                      ? sm
                      : '';
          isSystemNotice = Boolean(
            sm.eventType === 'task_notification' ||
              sm.agentMessage ||
              (meta.source === 'CORTEX_STEP_SOURCE_SYSTEM' && !sm.systemMessage)
          );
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
          isSystemNotice,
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
