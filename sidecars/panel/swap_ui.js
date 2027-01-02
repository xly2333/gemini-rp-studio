/**
 * 全局默认内核换芯 + 本对话实时热换核 & MCP/技能动态热挂载 UI 模块 (swap_ui.js)。
 * 严格使用经典 IIFE，绝不暴露任何 MCP 凭据或命令。
 */
(() => {
  'use strict';

  let lastGlobalSig = '';
  let lastConvSig = '';
  let lastMcpSig = '';
  let lastSkillSig = '';
  let skillFilterText = '';
  let cachedMounts = null;
  let patchStateFn = null;
  let apiCallFn = null;
  let renderSnapFn = null;
  let showToastFn = null;
  let mountReqSeq = 0;
  let pendingMountOps = 0;

  let mountedBox = false;
  let boundSelectNode = null;
  const el = (id) => document.getElementById(id);

  function mk(tag, attrs = {}, children = []) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'className') n.className = v;
      else if (k === 'text') n.textContent = String(v);
      else if (k === 'checked') n.checked = Boolean(v);
      else if (v === true) n.setAttribute(k, '');
      else n.setAttribute(k, String(v));
    }
    for (const c of children) if (c) n.appendChild(c);
    return n;
  }

  function ensureKernelMountDom() {
    const box = el('kernelMountBox');
    if (!box) return false;
    if (mountedBox && el('selDefaultSwap')) return true;
    if (el('selDefaultSwap')) {
      mountedBox = true;
      return true;
    }
    const selG = mk('select', { id: 'selDefaultSwap', className: 'prompt-select', 'aria-label': '全局默认主代理换芯目标' }, [
      mk('option', { value: '', text: '关闭（保持原版官方默认主代理）' }),
    ]);
    const selC = mk('select', { id: 'selConvSwap', className: 'prompt-select', 'aria-label': '本对话独立内核' }, [
      mk('option', { value: '', text: '跟随全局默认' }),
    ]);
    const swRow = (id, title, desc) => {
      const inp = mk('input', { id, type: 'checkbox', role: 'switch', switch: true });
      return mk('label', { className: 'switch-row', for: id }, [
        mk('span', { className: 'sw-meta' }, [
          mk('span', { className: 'sw-title', text: title }),
          mk('span', { className: 'sw-desc', text: desc }),
        ]),
        inp,
      ]);
    };
    box.replaceChildren(
      mk('label', { className: 'sub-label', for: 'selDefaultSwap', text: '全局默认内核换芯（自动双分支）' }),
      selG,
      mk('div', { className: 'mount-conv-row' }, [
        mk('label', { className: 'sub-label', for: 'selConvSwap', id: 'lblConvSwap', text: '本对话独立内核（可中途热换）' }),
        selC,
      ]),
      mk('div', {
        className: 'sw-desc',
        id: 'defaultSwapHint',
        text: '默认关闭。选中任意主代理后，官方默认主代理单模型自动裁工具与正文，切折叠 Orchestrator 自动补回双阶段协议。',
      }),
      mk('details', { className: 'mount-drawer', id: 'dynamicMountDrawer' }, [
        mk('summary', {}, [
          mk('span', { text: '本对话实时热挂载 MCP & 技能' }),
          mk('span', { className: 'as-pill mono', id: 'mountCountPill', text: '0' }),
        ]),
        mk('div', { className: 'mount-drawer-body' }, [
          mk('div', { className: 'mount-group' }, [
            mk('div', { className: 'mount-group-head' }, [
              mk('span', { className: 'sub-label', text: 'MCP 服务器（含全局禁用项，懒加载按需）' }),
              mk('button', { type: 'button', className: 'btn-ghost mount-reset-btn', id: 'btnResetConvMount', text: '重置本对话' }),
            ]),
            mk('div', { className: 'mount-chip-list', id: 'mountMcpList' }),
          ]),
          mk('div', { className: 'mount-group' }, [
            mk('span', { className: 'sub-label', text: '技能 Skills（按需挂入本对话）' }),
            mk('input', { id: 'inputMountSkillFilter', className: 'as-input mono mount-filter', type: 'search', placeholder: '筛选技能名或插件...' }),
            mk('div', { className: 'mount-chip-list', id: 'mountSkillList' }),
          ]),
          mk('div', { className: 'switch-list mount-switches' }, [
            swRow('swAiMountHint', 'AI 自挂载索引 (<available_mounts>)', '注入极简可用 ID 与 ctl.mjs 用法'),
            swRow('swAiAutoContinue', 'AI 自挂载后自动续跑', 'AI 请求挂载并 IDLE 后自动发一句继续（上限 2 次）'),
          ]),
        ]),
      ])
    );
    mountedBox = true;
    return true;
  }

  function buildGlobalOptions(agents, target) {
    const entries = [{ value: '', label: '关闭（保持原版官方默认主代理）' }];
    const seen = new Set(['']);
    for (const agent of agents) {
      if (!agent || !agent.name || agent.name === 'main' || seen.has(agent.name)) continue;
      seen.add(agent.name);
      const srcTag =
        agent.source === 'builtin' ? ' [内置]' : agent.source === 'external' ? ' [外部]' : '';
      const tokTag = agent.estTokens ? ` (~${agent.estTokens}t)` : '';
      entries.push({ value: agent.name, label: `${agent.name}${srcTag}${tokTag}` });
    }
    if (target && !seen.has(target)) {
      entries.push({ value: target, label: `${target} (未找到文件)` });
    }
    return entries;
  }

  function buildConvOptions(agents, convKernel, globalTarget) {
    const inheritLabel = globalTarget
      ? `跟随全局默认 (${globalTarget})`
      : '跟随全局默认 (关闭)';
    const entries = [
      { value: '', label: inheritLabel },
      { value: 'off', label: '关闭（本对话用原版官方默认）' },
    ];
    const seen = new Set(['', 'off']);
    for (const agent of agents) {
      if (!agent || !agent.name || agent.name === 'main' || seen.has(agent.name)) continue;
      seen.add(agent.name);
      const tokTag = agent.estTokens ? ` (~${agent.estTokens}t)` : '';
      entries.push({ value: agent.name, label: `${agent.name}${tokTag}` });
    }
    if (convKernel && !seen.has(convKernel)) {
      entries.push({ value: convKernel, label: `${convKernel} (未找到文件)` });
    }
    return entries;
  }

  function syncSelect(sel, entries, prevSig, setSig) {
    if (!sel) return false;
    const sig = entries.map((e) => `${e.value}\u0000${e.label}`).join('\u0001');
    if (sig === prevSig && sel.options.length === entries.length) return false;
    setSig(sig);
    const frag = document.createDocumentFragment();
    for (const entry of entries) {
      const opt = document.createElement('option');
      opt.value = entry.value;
      opt.textContent = entry.label;
      frag.appendChild(opt);
    }
    sel.replaceChildren(frag);
    return true;
  }

  function renderChips(container, items, activeSet, kind, force = false) {
    if (!container) return;
    const sig = items
      .map((it) => `${it.id}\u0000${activeSet.has(it.id) ? 1 : 0}\u0000${it.badge || ''}`)
      .join('\u0001');
    const prev = kind === 'mcp' ? lastMcpSig : lastSkillSig;
    if (!force && sig === prev) return;
    if (kind === 'mcp') lastMcpSig = sig;
    else lastSkillSig = sig;

    container.textContent = '';
    if (items.length === 0) {
      const empty = document.createElement('span');
      empty.className = 'hint';
      empty.textContent = kind === 'mcp' ? '本机未发现可用 MCP' : '无匹配技能';
      container.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const it of items) {
      const active = activeSet.has(it.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `mount-chip${active ? ' active' : ''}`;
      btn.dataset.mountKind = kind;
      btn.dataset.mountId = it.id;
      btn.setAttribute('aria-pressed', String(active));
      btn.title = it.title || it.label;

      const label = document.createElement('span');
      label.textContent = it.label;
      btn.appendChild(label);

      if (it.badge) {
        const b = document.createElement('span');
        b.className = 'mount-chip-badge mono';
        b.textContent = it.badge;
        btn.appendChild(b);
      }
      frag.appendChild(btn);
    }
    container.appendChild(frag);
  }

  function renderSkillChips(mounts, force = false) {
    const listEl = el('mountSkillList');
    if (!listEl || !mounts) return;
    const q = skillFilterText.trim().toLowerCase();
    const activeSkills = new Set(Array.isArray(mounts.mountedSkillIds) ? mounts.mountedSkillIds : []);
    const allSkills = Array.isArray(mounts.availableSkills) ? mounts.availableSkills : [];
    const allMatched = allSkills
      .filter((s) => {
        if (!s || !s.id) return false;
        if (!q) return activeSkills.has(s.id) || s.activeByDefault || allSkills.indexOf(s) < 16;
        return (
          s.name.toLowerCase().includes(q) ||
          s.id.toLowerCase().includes(q) ||
          String(s.sourceLabel || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => Number(activeSkills.has(b.id)) - Number(activeSkills.has(a.id)));
    const filtered = allMatched.slice(0, 28).map((s) => ({
      id: s.id,
      label: s.name,
      badge: s.source === 'global' ? '全局' : s.activeByDefault ? '已启' : '插件',
      title: `${s.sourceLabel || s.source} · ${s.desc || s.id}`,
    }));
    renderChips(listEl, filtered, activeSkills, 'skill', force);
    if (allMatched.length > filtered.length) {
      const more = document.createElement('span');
      more.className = 'hint mono';
      more.textContent = `已显示 ${filtered.length} / ${allMatched.length} 项，可输入筛选`;
      listEl.appendChild(more);
    }
  }

  function renderSwapSection(snap) {
    ensureKernelMountDom();
    const state = snap?.state || {};
    const mounts = snap?.mounts || null;
    cachedMounts = mounts;

    const target = String(state.defaultAgentSwapTarget || mounts?.globalDefaultKernel || '').trim();
    const convKernel = String(mounts?.convKernel || '').trim();
    const agents = Array.isArray(snap?.launchableAgents) ? snap.launchableAgents : [];
    const swap = snap?.cdp?.defaultSwap || null;

    const selGlobal = el('selDefaultSwap');
    if (selGlobal) {
      const rebuilt = syncSelect(selGlobal, buildGlobalOptions(agents, target), lastGlobalSig, (s) => {
        lastGlobalSig = s;
      });
      if (rebuilt || (document.activeElement !== selGlobal && selGlobal.value !== target)) {
        selGlobal.value = target;
      }
    }

    const selConv = el('selConvSwap');
    if (selConv) {
      const rebuilt = syncSelect(selConv, buildConvOptions(agents, convKernel, target), lastConvSig, (s) => {
        lastConvSig = s;
      });
      if (rebuilt || (document.activeElement !== selConv && selConv.value !== convKernel)) {
        selConv.value = convKernel;
      }
    }

    const lblConv = el('lblConvSwap');
    if (lblConv) {
      lblConv.textContent = mounts?.isPendingNewConv
        ? '下一新建对话内核预置（单次领用）'
        : '本对话独立内核（可中途热换）';
    }

    const hint = el('defaultSwapHint');
    if (hint) {
      const eff = String(mounts?.effectiveKernel || target || '').trim();
      const mcpCnt = Array.isArray(mounts?.mountedMcpIds) ? mounts.mountedMcpIds.length : 0;
      const skillCnt = Array.isArray(mounts?.mountedSkillIds) ? mounts.mountedSkillIds.length : 0;
      const extraTag = mcpCnt + skillCnt > 0 ? ` · 热挂 ${mcpCnt} MCP / ${skillCnt} 技能` : '';

      if (!eff || eff === 'off') {
        hint.textContent =
          convKernel === 'off'
            ? `本对话已显式关闭换芯（原版官方默认）${extraTag}`
            : `默认关闭。选中主代理后单模型自动裁工具与正文，切折叠 Orchestrator 自动补回双阶段协议。${extraTag}`;
      } else if (swap && swap.active) {
        const dynTurns = Number(swap.dynamicTurns || 0);
        const swappedStarts = Number(swap.swappedStarts || 0);
        const orcTurns = Number(swap.orcTurns || 0);
        const scopeTag = convKernel ? `本对话「${convKernel}」` : `全局「${eff}」`;
        hint.textContent = `${scopeTag} · 换芯 ${swappedStarts} 次 · 热切 ${dynTurns} 轮 · ORC ${orcTurns} 轮${extraTag}`;
      } else {
        hint.textContent = `生效内核「${eff}」，等待桌面 CDP 同步生效${extraTag}`;
      }
    }

    const countPill = el('mountCountPill');
    if (countPill) {
      const total =
        (Array.isArray(mounts?.mountedMcpIds) ? mounts.mountedMcpIds.length : 0) +
        (Array.isArray(mounts?.mountedSkillIds) ? mounts.mountedSkillIds.length : 0);
      countPill.textContent = mounts?.hasConvOverride ? `${total} · 已覆写` : `${total}`;
    }

    const mcpListEl = el('mountMcpList');
    if (mcpListEl && mounts) {
      const activeMcps = new Set(Array.isArray(mounts.mountedMcpIds) ? mounts.mountedMcpIds : []);
      const mcpItems = (Array.isArray(mounts.availableMcps) ? mounts.availableMcps : []).map((m) => ({
        id: m.id,
        label: m.id,
        badge: `${m.globallyEnabled ? '常开' : '禁用·可挂'}/${m.toolCount || 0}t`,
        title: `${m.summary || m.id} · ${m.sourceLabel || ''}`,
      }));
      renderChips(mcpListEl, mcpItems, activeMcps, 'mcp');
    }

    if (mounts) renderSkillChips(mounts);

    const swHint = el('swAiMountHint');
    if (swHint && mounts && pendingMountOps === 0 && document.activeElement !== swHint) {
      swHint.checked = Boolean(mounts.aiSelfMountHintEnabled);
    }
    const swAuto = el('swAiAutoContinue');
    if (swAuto && mounts && pendingMountOps === 0 && document.activeElement !== swAuto) {
      swAuto.checked = Boolean(mounts.aiAutoContinueEnabled);
    }

    const btnReset = el('btnResetConvMount');
    if (btnReset) btnReset.disabled = !mounts?.hasConvOverride;
  }

  async function postMountAction(payload, okToast) {
    if (!apiCallFn) return;
    const seq = ++mountReqSeq;
    pendingMountOps += 1;
    try {
      const res = await apiCallFn('/api/mounts', 'POST', payload);
      if (seq === mountReqSeq) {
        if (res?.snapshot && renderSnapFn) renderSnapFn(res.snapshot);
        if (okToast && showToastFn) showToastFn(okToast);
      }
    } catch (err) {
      if (showToastFn) showToastFn(err?.message || '挂载操作失败', true);
    } finally {
      pendingMountOps = Math.max(0, pendingMountOps - 1);
    }
  }

  function bindSwapEvents({ patchState, apiCall, renderSnapshot, showToast } = {}) {
    ensureKernelMountDom();
    patchStateFn = patchState || null;
    apiCallFn = apiCall || null;
    renderSnapFn = renderSnapshot || null;
    showToastFn = showToast || null;

    const selGlobal = el('selDefaultSwap');
    if (!selGlobal || boundSelectNode === selGlobal) return;
    boundSelectNode = selGlobal;

    selGlobal.addEventListener('change', (ev) => {
      if (typeof patchStateFn !== 'function') return;
      const val = String(ev.target.value || '').trim();
      const status = val ? `已将全局默认内核设为「${val}」` : '已关闭全局默认内核换芯';
      void patchStateFn({ defaultAgentSwapTarget: val }, status);
    });

    const selConv = el('selConvSwap');
    if (selConv) {
      selConv.addEventListener('change', (ev) => {
        const val = String(ev.target.value || '').trim();
        const msg =
          val === 'off'
            ? '本对话已关闭换芯（下轮生效）'
            : val
              ? `本对话内核已切为「${val}」（下轮生效）`
              : '本对话已恢复跟随全局默认内核';
        void postMountAction({ action: 'set_conv_kernel', kernel: val }, msg);
      });
    }

    el('mountMcpList')?.addEventListener('click', (ev) => {
      const btn = ev.target?.closest?.('[data-mount-kind="mcp"]');
      if (!btn) return;
      const id = btn.dataset.mountId;
      const nextOn = !btn.classList.contains('active');
      void postMountAction(
        { action: 'toggle_mcp', mcpId: id, enabled: nextOn },
        nextOn ? `已挂入 MCP「${id}」（下轮生效）` : `已卸载 MCP「${id}」（下轮生效）`
      );
    });

    el('mountSkillList')?.addEventListener('click', (ev) => {
      const btn = ev.target?.closest?.('[data-mount-kind="skill"]');
      if (!btn) return;
      const id = btn.dataset.mountId;
      const nextOn = !btn.classList.contains('active');
      void postMountAction(
        { action: 'toggle_skill', skillId: id, enabled: nextOn },
        nextOn ? `已挂入技能「${id}」（下轮生效）` : `已卸载技能「${id}」（下轮生效）`
      );
    });

    el('inputMountSkillFilter')?.addEventListener('input', (ev) => {
      skillFilterText = String(ev.target.value || '');
      if (cachedMounts) renderSkillChips(cachedMounts, true);
    });

    el('btnResetConvMount')?.addEventListener('click', () => {
      void postMountAction({ action: 'clear_conv' }, '已清除本对话内核与热挂载覆写');
    });

    el('swAiMountHint')?.addEventListener('change', (ev) => {
      void postMountAction(
        { action: 'set_host_flags', aiSelfMountHintEnabled: Boolean(ev.target.checked) },
        ev.target.checked ? '已启用 AI 自挂载索引提示' : '已关闭 AI 自挂载索引提示'
      );
    });

    el('swAiAutoContinue')?.addEventListener('change', (ev) => {
      void postMountAction(
        { action: 'set_host_flags', aiAutoContinueEnabled: Boolean(ev.target.checked) },
        ev.target.checked ? '已启用 AI 自挂载后自动续跑' : '已关闭 AI 自挂载自动续跑'
      );
    });
  }

  window.__rpStudioSwapUi = {
    renderSwapSection,
    bindSwapEvents,
  };
})();
