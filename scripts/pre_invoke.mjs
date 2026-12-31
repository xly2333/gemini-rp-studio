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
import {
  getDetectedModel,
  loadEffectiveState,
  normalizeModelFamily,
  recordDetectedModel,
} from './session_scope.mjs';

function emitEmptyAndExit() {
  process.stdout.write('{}\n');
  process.exit(0);
}

export function evaluatePreInvocation(input, env = process.env) {
  if (!input || typeof input !== 'object') {
    return { output: {} };
  }
  if (Number(input.invocationNum || 0) !== 0) {
    return { output: {} };
  }

  const convId = sanitizeConvId(input.conversationId, 'default');
  const sessions = loadSessions(env);
  const prev = sessions[convId] || null;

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

  const shieldedByCodeRepo =
    Boolean(rawState.codeRepoGuard) && isCodeWorkspace(input.workspacePaths);
  const state = shieldedByCodeRepo
    ? { ...rawState, profile: 'tech', spacerMode: 0 }
    : rawState;

  const stdinModel = String(input.modelName || '').trim();
  const explicitFamily = normalizeModelFamily(stdinModel);
  if (explicitFamily && convId !== 'default') {
    recordDetectedModel(convId, explicitFamily, env);
  }
  const modelHint =
    explicitFamily ||
    (stdinModel && stdinModel.toLowerCase() !== 'auto' ? stdinModel : getDetectedModel(convId, env));

  const loreText = shieldedByCodeRepo
    ? ''
    : resolveActiveLoreText(convId, state, prev, env, {
        claimPendingNewConv: isFreshConversation,
      });

  if (!prev && state.profile === 'tech' && state.spacerMode === 0) {
    return { output: {} };
  }

  const hash = computeConfigHash(state, env, { loreText, modelHint });

  if (prev && prev.hash === hash) {
    return { output: {} };
  }

  const payload = assemblePromptPayload(
    state,
    { prevSession: prev, loreText, modelHint },
    env
  );
  const nextRecord = {
    hash,
    profile: state.profile,
    spacerMode: state.spacerMode,
    delimiter: state.delimiter,
    forceReanchorSeq: state.forceReanchorSeq,
    activeLoreText: loreText,
    effectiveProse: payload.effectiveProse,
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
