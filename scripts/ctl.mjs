import {
  MODULE_KEYS,
  VALID_ANCHOR_ROLES,
  VALID_POVS,
  assemblePromptPayload,
  getStatePaths,
  isValidDelimiter,
  loadState,
  normalizeProfileInput,
  saveState,
} from './core_state.mjs';

const MODULE_ALIASES = {
  pacing: 'pacingAutonomy',
  pacingautonomy: 'pacingAutonomy',
  omni: 'omniPhysics',
  physics: 'omniPhysics',
  omniphysics: 'omniPhysics',
  prose: 'proseDedup',
  dedup: 'proseDedup',
  prosededup: 'proseDedup',
  soft: 'softMetaphor',
  metaphor: 'softMetaphor',
  softmetaphor: 'softMetaphor',
  header: 'headerBar',
  headerbar: 'headerBar',
  cot: 'preflightCot',
  preflight: 'preflightCot',
  preflightcot: 'preflightCot',
};

const ROOT_BOOL_ALIASES = {
  badge: 'showInlineBadge',
  showinlinebadge: 'showInlineBadge',
  cdp: 'cdpCleanerEnabled',
  cdpcleanerenabled: 'cdpCleanerEnabled',
  automitigate: 'autoMitigate',
  mitigate: 'autoMitigate',
  radar: 'autoMitigate',
};

function parseBoolArg(raw, currentVal) {
  if (raw === undefined || raw === null || raw === '') return !currentVal;
  const v = String(raw).trim().toLowerCase();
  if (['on', 'true', '1', 'yes', 'enable', 'enabled'].includes(v)) return true;
  if (['off', 'false', '0', 'no', 'disable', 'disabled'].includes(v)) return false;
  if (v === 'toggle') return !currentVal;
  throw new Error(`Invalid toggle value "${raw}" (expected on|off)`);
}

function formatSummary(state, asJson = false) {
  const payload = assemblePromptPayload(state);
  const paths = getStatePaths();
  const enabledModules = MODULE_KEYS.filter((k) => state.modules[k]);
  if (asJson) {
    return JSON.stringify(
      {
        profile: state.profile,
        spacerMode: state.spacerMode,
        delimiter: state.delimiter,
        pov: state.pov,
        anchorRole: state.anchorRole,
        showInlineBadge: state.showInlineBadge,
        cdpCleanerEnabled: state.cdpCleanerEnabled,
        autoMitigate: state.autoMitigate,
        forceReanchorSeq: state.forceReanchorSeq,
        enabledModules,
        activeModulesInProfile: payload.activeModules,
        estimatedTokens: payload.estimatedTokens,
        stateFile: paths.stateFile,
      },
      null,
      2
    );
  }
  const modLabel =
    payload.activeModules.length > 0 ? payload.activeModules.join(', ') : 'none';
  return [
    `[RP Studio] profile=${state.profile} | spacer=${state.spacerMode} (${state.delimiter}) | pov=${state.pov} | anchor=${state.anchorRole} | ~${payload.estimatedTokens} tokens`,
    `  active_modules: ${modLabel} | softMetaphor=${state.modules.softMetaphor ? 'on' : 'off'} | autoMitigate=${state.autoMitigate ? 'on' : 'off'} | reanchor_seq=${state.forceReanchorSeq}`,
    `  state_file: ${paths.stateFile}`,
  ].join('\n');
}

function main() {
  const rawArgs = process.argv.slice(2);
  const asJson = rawArgs.includes('--json');
  const args = rawArgs.filter((a) => a !== '--json');
  const cmd = (args[0] || 'status').toLowerCase();

  try {
    if (cmd === 'status') {
      const state = loadState();
      console.log(formatSummary(state, asJson));
      return;
    }

    if (cmd === 'profile' || cmd === 'mode') {
      const nextProfile = normalizeProfileInput(args[1]);
      if (!nextProfile) {
        throw new Error('Usage: node ./scripts/ctl.mjs profile <tech|rp_lite|rp_full>');
      }
      const next = saveState({ profile: nextProfile });
      console.log(formatSummary(next, asJson));
      return;
    }

    if (cmd === 'spacer') {
      const level = Number(args[1]);
      if (![0, 1, 2, 3].includes(level)) {
        throw new Error('Usage: node ./scripts/ctl.mjs spacer <0|1|2|3> [delimiter]');
      }
      const patch = { spacerMode: level };
      if (args[2] !== undefined) {
        if (!isValidDelimiter(args[2])) {
          throw new Error(
            `Invalid delimiter "${args[2]}": use 1-6 punctuation symbols (e.g. @@, %%, ~~) without spaces or letters.`
          );
        }
        patch.delimiter = String(args[2]).trim();
      }
      const next = saveState(patch);
      console.log(formatSummary(next, asJson));
      return;
    }

    if (cmd === 'toggle') {
      const keyRaw = String(args[1] || '').trim().toLowerCase();
      if (!keyRaw) {
        throw new Error(
          `Usage: node ./scripts/ctl.mjs toggle <${MODULE_KEYS.join('|')}> [on|off]`
        );
      }
      const current = loadState();
      if (ROOT_BOOL_ALIASES[keyRaw]) {
        const rootKey = ROOT_BOOL_ALIASES[keyRaw];
        const nextVal = parseBoolArg(args[2], current[rootKey]);
        const next = saveState({ [rootKey]: nextVal });
        console.log(formatSummary(next, asJson));
        return;
      }
      const modKey = MODULE_ALIASES[keyRaw];
      if (!modKey) {
        throw new Error(
          `Unknown module "${args[1]}". Valid modules: ${MODULE_KEYS.join(', ')}`
        );
      }
      const nextVal = parseBoolArg(args[2], current.modules[modKey]);
      const next = saveState({ modules: { [modKey]: nextVal } });
      console.log(formatSummary(next, asJson));
      return;
    }

    if (cmd === 'pov') {
      const pov = String(args[1] || '').trim().toLowerCase();
      if (!VALID_POVS.includes(pov)) {
        throw new Error(`Usage: node ./scripts/ctl.mjs pov <${VALID_POVS.join('|')}>`);
      }
      const next = saveState({ pov });
      console.log(formatSummary(next, asJson));
      return;
    }

    if (cmd === 'anchor') {
      const anchorRole = String(args[1] || '').trim().toLowerCase();
      if (!VALID_ANCHOR_ROLES.includes(anchorRole)) {
        throw new Error(
          `Usage: node ./scripts/ctl.mjs anchor <${VALID_ANCHOR_ROLES.join('|')}>`
        );
      }
      const next = saveState({ anchorRole });
      console.log(formatSummary(next, asJson));
      return;
    }

    if (cmd === 'reanchor') {
      const next = saveState((curr) => ({
        ...curr,
        forceReanchorSeq: Number(curr.forceReanchorSeq || 0) + 1,
      }));
      console.log(formatSummary(next, asJson));
      return;
    }

    throw new Error(
      `Unknown command "${cmd}". Available commands: status, profile, spacer, toggle, pov, anchor, reanchor`
    );
  } catch (err) {
    console.error(`[RP Studio Error] ${err.message}`);
    process.exit(1);
  }
}

main();
