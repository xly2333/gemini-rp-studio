/**
 * ctl.mjs 动态换核与 MCP/技能热挂载子命令实现 (ctl_mount.mjs)。
 * 供用户终端或 AI 自身在对话中安全查询/请求挂载（严格白名单、零密钥输出）。
 */

import {
  buildPublicMountsSnapshot,
  resolveWhiteListedMcps,
  resolveWhiteListedSkills,
} from '../sidecars/panel/mount_compiler.mjs';
import { loadState, saveState } from './core_state.mjs';
import {
  clearConvMount,
  enqueueAutoContinue,
  loadSessionMounts,
  normalizeMountKernel,
  setMountHostFlags,
  updateConvMount,
} from './session_mounts.mjs';

function parseFlagValues(args, flagName) {
  const vals = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === flagName) {
      let j = i + 1;
      while (j < args.length && !args[j].startsWith('--')) {
        vals.push(...String(args[j]).split(',').map((s) => s.trim()).filter(Boolean));
        j += 1;
      }
      i = j - 1;
    } else if (a.startsWith(`${flagName}=`)) {
      vals.push(...a.slice(flagName.length + 1).split(',').map((s) => s.trim()).filter(Boolean));
    }
  }
  return vals;
}

function parseBoolSwitch(raw, current) {
  if (!raw) return !current;
  const v = String(raw).trim().toLowerCase();
  if (['on', 'true', '1', 'yes', 'enable', 'enabled'].includes(v)) return true;
  if (['off', 'false', '0', 'no', 'disable', 'disabled'].includes(v)) return false;
  throw new Error(`Invalid toggle value "${raw}" (expected on|off)`);
}

function maybeQueueAutoContinue(convId, hasFlag, reason, env) {
  if (!hasFlag) return null;
  if (!convId) {
    return { ok: false, reason: 'missing_conv_id', message: '未指定 --conv，无法预约自动续跑' };
  }
  const store = loadSessionMounts(env);
  if (!store.aiAutoContinueEnabled) {
    return {
      ok: false,
      reason: 'disabled',
      message: '挂载已写入；当前 aiAutoContinueEnabled 为关闭，请提醒用户发“继续”或开启自动续跑开关',
    };
  }
  const res = enqueueAutoContinue(convId, { prompt: reason }, env);
  if (!res.ok) {
    return {
      ok: false,
      reason: res.reason,
      message: `已超过连续自动续跑上限 (${res.maxChain || 2})，已保留挂载请手动发“继续”`,
    };
  }
  return { ok: true, ticketId: res.ticket.ticketId, chainCount: res.ticket.chainCount };
}

export function handleMountCommand(args, { convId = '', forceGlobal = false, asJson = false } = {}, env = process.env) {
  const sub = String(args[0] || 'status').toLowerCase();
  const wantAutoContinue = args.includes('--auto-continue');
  const gState = loadState(env);

  if (sub === 'list') {
    const snap = buildPublicMountsSnapshot(convId, gState.defaultAgentSwapTarget, env);
    if (asJson) {
      console.log(JSON.stringify({ ok: true, ...snap }, null, 2));
      return;
    }
    console.log(
      `[RP Studio Mounts] globalKernel=${snap.globalDefaultKernel || '(off)'} | convKernel=${snap.convKernel || '(inherit)'} | effective=${snap.effectiveKernel || '(off)'}`
    );
    console.log(
      `  kernels: ${snap.availableKernels.map((k) => k.name).join(', ') || 'none'}`
    );
    console.log(
      `  mcps(${snap.availableMcps.length}): ${snap.availableMcps.map((m) => `${m.id}[${m.globallyEnabled ? 'global:on' : 'global:off'}/${m.toolCount}t]`).join(', ') || 'none'}`
    );
    console.log(
      `  skills(${snap.availableSkills.length}): ${snap.availableSkills.map((s) => s.id).join(', ') || 'none'}`
    );
    return;
  }

  if (sub === 'status') {
    const snap = buildPublicMountsSnapshot(convId, gState.defaultAgentSwapTarget, env);
    if (asJson) {
      console.log(JSON.stringify({ ok: true, ...snap }, null, 2));
      return;
    }
    console.log(
      `[RP Studio Mount Status] conv=${snap.conversationId || '(pending-new)'} | global=${snap.globalDefaultKernel || '(off)'} | convKernel=${snap.convKernel || '(inherit)'} | effective=${snap.effectiveKernel || '(off)'}`
    );
    console.log(`  mounted_mcps: ${snap.mountedMcpIds.join(', ') || 'none'}`);
    console.log(`  mounted_skills: ${snap.mountedSkillIds.join(', ') || 'none'}`);
    console.log(
      `  ai_hint=${snap.aiSelfMountHintEnabled ? 'on' : 'off'} | ai_auto_continue=${snap.aiAutoContinueEnabled ? 'on' : 'off'}`
    );
    return;
  }

  if (sub === 'kernel') {
    const rawTarget = String(args[1] || '').trim().toLowerCase();
    if (!rawTarget) {
      throw new Error('Usage: ctl.mjs mount kernel <name|inherit|off> [--conv <id>] [--global] [--auto-continue]');
    }
    const snapBefore = buildPublicMountsSnapshot(convId, gState.defaultAgentSwapTarget, env);
    if (forceGlobal) {
      const isResetKeyword = ['off', 'main', 'default', 'none', 'inherit', 'global'].includes(rawTarget);
      const nextGlobal = isResetKeyword ? '' : normalizeMountKernel(rawTarget);
      if (!isResetKeyword && !nextGlobal) {
        throw new Error(`无效的内核名称: ${rawTarget}`);
      }
      if (nextGlobal && !snapBefore.availableKernels.some((k) => k.name === nextGlobal)) {
        throw new Error(`未找到主代理内核: ${rawTarget}`);
      }
      saveState({ defaultAgentSwapTarget: nextGlobal }, env);
    } else {
      const nextConv = normalizeMountKernel(rawTarget);
      if (!['', 'off'].includes(nextConv) && !snapBefore.availableKernels.some((k) => k.name === nextConv)) {
        throw new Error(`未找到主代理内核: ${rawTarget}`);
      }
      if (rawTarget !== 'inherit' && rawTarget !== 'global' && rawTarget !== 'off' && rawTarget !== 'main' && rawTarget !== 'default' && rawTarget !== 'none' && !nextConv) {
        throw new Error(`无效的内核名称: ${rawTarget}`);
      }
      updateConvMount(convId, { kernel: nextConv }, env);
    }
    const autoCont = maybeQueueAutoContinue(convId, wantAutoContinue, `已切换内核为 ${rawTarget}，请继续任务。`, env);
    const snap = buildPublicMountsSnapshot(convId, loadState(env).defaultAgentSwapTarget, env);
    if (asJson) console.log(JSON.stringify({ ok: true, mounts: snap, autoContinue: autoCont }, null, 2));
    else console.log(`[RP Studio Mount] kernel updated -> ${forceGlobal ? snap.globalDefaultKernel || '(off)' : snap.convKernel || '(inherit)'}${autoCont?.ok ? ' (auto-continue queued)' : autoCont?.message ? ` | ${autoCont.message}` : ''}`);
    return;
  }

  if (sub === 'add' || sub === 'remove') {
    const reqMcps = parseFlagValues(args.slice(1), '--mcp');
    const reqSkills = parseFlagValues(args.slice(1), '--skill');
    if (reqMcps.length === 0 && reqSkills.length === 0) {
      throw new Error(`Usage: ctl.mjs mount ${sub} [--mcp <id>...] [--skill <idOrName>...] [--conv <id>] [--auto-continue]`);
    }
    const mRes = resolveWhiteListedMcps(reqMcps, env);
    const sRes = resolveWhiteListedSkills(reqSkills, env);
    if (sub === 'add' && (mRes.ignoredIds.length > 0 || sRes.ignoredIds.length > 0)) {
      throw new Error(
        `未授权或未找到挂载项: ${[...mRes.ignoredIds, ...sRes.ignoredIds].join(', ')}`
      );
    }
    updateConvMount(
      convId,
      (curr) => {
        const mcps = new Set(curr.mcpIds);
        const skills = new Set(curr.skillIds);
        if (sub === 'add') {
          mRes.resolvedIds.forEach((id) => mcps.add(id));
          sRes.resolvedIds.forEach((id) => skills.add(id));
        } else {
          reqMcps.forEach((id) => mcps.delete(id));
          mRes.resolvedIds.forEach((id) => mcps.delete(id));
          reqSkills.forEach((id) => skills.delete(id));
          sRes.resolvedIds.forEach((id) => skills.delete(id));
        }
        return { ...curr, mcpIds: Array.from(mcps), skillIds: Array.from(skills) };
      },
      env
    );
    const autoCont =
      sub === 'add'
        ? maybeQueueAutoContinue(
            convId,
            wantAutoContinue,
            `已按需挂载 ${[...mRes.resolvedIds, ...sRes.resolvedIds].join(', ')}，请继续刚才的任务。`,
            env
          )
        : null;
    const snap = buildPublicMountsSnapshot(convId, loadState(env).defaultAgentSwapTarget, env);
    if (asJson) console.log(JSON.stringify({ ok: true, mounts: snap, autoContinue: autoCont }, null, 2));
    else console.log(`[RP Studio Mount] ${sub} ok | mcps=[${snap.mountedMcpIds.join(',')}] skills=[${snap.mountedSkillIds.join(',')}]${autoCont?.ok ? ' (auto-continue queued)' : autoCont?.message ? ` | ${autoCont.message}` : ''}`);
    return;
  }

  if (sub === 'clear') {
    clearConvMount(convId, env);
    const snap = buildPublicMountsSnapshot(convId, loadState(env).defaultAgentSwapTarget, env);
    if (asJson) console.log(JSON.stringify({ ok: true, mounts: snap }, null, 2));
    else console.log(`[RP Studio Mount] cleared override for ${convId || '(pending-new)'}`);
    return;
  }

  if (sub === 'hint' || sub === 'auto-continue') {
    const store = loadSessionMounts(env);
    const key = sub === 'hint' ? 'aiSelfMountHintEnabled' : 'aiAutoContinueEnabled';
    const nextVal = parseBoolSwitch(args[1], store[key]);
    const flags = setMountHostFlags({ [key]: nextVal }, env);
    if (asJson) console.log(JSON.stringify({ ok: true, ...flags }, null, 2));
    else console.log(`[RP Studio Mount] ${key}=${flags[key] ? 'on' : 'off'}`);
    return;
  }

  throw new Error('Usage: ctl.mjs mount <list|status|kernel|add|remove|clear|hint|auto-continue>');
}
