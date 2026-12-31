import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assemblePromptPayload,
  computeConfigHash,
  isCodeWorkspace,
  loadSessions,
  sanitizeConvId,
  updateSessionRecord,
} from './core_state.mjs';
import { resolveActiveLoreText } from './lore_and_presets.mjs';
import { loadEffectiveState } from './session_scope.mjs';

function emitEmptyAndExit() {
  process.stdout.write('{}\n');
  process.exit(0);
}

export function evaluatePreInvocation(input, env = process.env) {
  if (!input || typeof input !== 'object') {
    return { output: {} };
  }
  // 单轮对话内仅在用户刚发消息时 (invocationNum === 0) 执行比对与注入，工具返回后一律跳过
  if (Number(input.invocationNum || 0) !== 0) {
    return { output: {} };
  }

  const convId = sanitizeConvId(input.conversationId, 'default');
  const sessions = loadSessions(env);
  const prev = sessions[convId] || null;

  // 仅当宿主明确传入有限 initialNumSteps <= 3 时才认定为刚创建的首轮新会话，防旧会话误领空白页预置
  const stepsNum = Number(input.initialNumSteps);
  const isFreshConversation =
    !prev &&
    input.initialNumSteps !== undefined &&
    input.initialNumSteps !== null &&
    Number.isFinite(stepsNum) &&
    stepsNum <= 3;

  const rawState = loadEffectiveState(convId, env, {
    claimPendingNewConv: isFreshConversation,
  });

  // 代码仓防误触护栏：检测到 package.json / pyproject.toml 等代码工程且护栏开启时，强制保持 Tech 0 注入
  const shieldedByCodeRepo =
    Boolean(rawState.codeRepoGuard) && isCodeWorkspace(input.workspacePaths);
  const state = shieldedByCodeRepo
    ? { ...rawState, profile: 'tech', spacerMode: 0 }
    : rawState;

  const loreText = shieldedByCodeRepo
    ? ''
    : resolveActiveLoreText(convId, state, prev, env, {
        claimPendingNewConv: isFreshConversation,
      });

  // 纯开发态新会话且未开插桩：零锁、零写入、零注入、零打扰
  if (!prev && state.profile === 'tech' && state.spacerMode === 0) {
    return { output: {} };
  }

  const hash = computeConfigHash(state, env, { loreText });

  // 会话指纹未变化：跳过重复注入，保护上下文缓存
  if (prev && prev.hash === hash) {
    return { output: {} };
  }

  const payload = assemblePromptPayload(state, { prevSession: prev, loreText }, env);
  const nextRecord = {
    hash,
    profile: state.profile,
    spacerMode: state.spacerMode,
    delimiter: state.delimiter,
    forceReanchorSeq: state.forceReanchorSeq,
    activeLoreText: loreText,
    updatedAt: Date.now(),
  };

  if (!payload.systemText && !payload.userAnchorText) {
    updateSessionRecord(convId, nextRecord, 200, env);
    return { output: {} };
  }

  const injectSteps = [];
  if (payload.systemText) {
    const sysInner = {
      systemMessage: payload.systemText,
    };
    if (state.showInlineBadge) {
      sysInner.metadata = {
        user_markdown: `\uD83C\uDFAD **RP Studio** \u00B7 \`${payload.badgeText}\``,
      };
    }
    injectSteps.push({ systemMessage: sysInner });
  }

  if (payload.userAnchorText && state.profile !== 'tech' && state.anchorRole === 'user') {
    injectSteps.push({ userMessage: payload.userAnchorText });
  }

  updateSessionRecord(convId, nextRecord, 200, env);

  if (injectSteps.length === 0) {
    return { output: {} };
  }
  return { output: { injectSteps } };
}

function main() {
  try {
    const rawStdin = readFileSync(0, 'utf8').trim();
    if (!rawStdin) {
      emitEmptyAndExit();
    }
    const input = JSON.parse(rawStdin);
    const { output } = evaluatePreInvocation(input, process.env);
    process.stdout.write(`${JSON.stringify(output)}\n`);
    process.exit(0);
  } catch {
    emitEmptyAndExit();
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main();
}
