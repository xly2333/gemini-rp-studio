(() => {
  'use strict';

  const el = (id) => document.getElementById(id);

  function h(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = String(v);
      else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (k === 'value' && (tag === 'textarea' || tag === 'input' || tag === 'select')) {
        node.value = String(v);
      } else if (v === true) {
        node.setAttribute(k, '');
        if (k in node) node[k] = true;
      } else {
        node.setAttribute(k, String(v));
      }
    }
    for (const c of Array.isArray(children) ? children : [children]) {
      if (c === null || c === undefined || c === false) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function normalizePathKey(p) {
    let s = String(p || '').trim().replace(/\\/g, '/');
    if (!s) return '';
    s = s.replace(/\/+/g, '/');
    if (/^[A-Za-z]:\//.test(s)) {
      if (s.length > 3) s = s.replace(/\/+$/, '');
      return s.toLowerCase();
    }
    if (s.length > 1) s = s.replace(/\/+$/, '');
    return s;
  }

  function estTokensLocal(text) {
    const s = String(text || '').trim();
    if (!s) return 0;
    const cjk = (s.match(/[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g) || []).length;
    return Math.ceil(cjk / 1.5 + (s.length - cjk) / 4);
  }

  function computeDraftBudget(d, inv) {
    if (!inv || !d) return { total: 260, host: 260, sys: 0, body: 0, tools: 0, mcp: 0, extra: 0 };
    const hostList = Array.isArray(inv.hostFixedOverhead) ? inv.hostFixedOverhead : [];
    const host = hostList.reduce((s, x) => s + (Number(x?.estTokens) || 0), 0) || 260;
    const sysList = Array.isArray(inv.defaultSystemComponents) ? inv.defaultSystemComponents : [];
    const sys = d.excludeDefaultComponents ? 0 : sysList.reduce((s, x) => s + (Number(x?.estTokens) || 0), 0);
    const body = estTokensLocal(d.body || '');

    const builtinTools = Array.isArray(inv.builtinTools) ? inv.builtinTools : [];
    const toolMap = new Map(builtinTools.map((t) => [t.name, Number(t.estTokens) || 0]));
    let tools = 0;
    for (const n of new Set(d.tools || [])) {
      if (n !== 'manage_task') tools += toolMap.has(n) ? toolMap.get(n) : 160;
    }

    const mcpServers = Array.isArray(inv.mcpServers) ? inv.mcpServers : [];
    const mcpMap = new Map(mcpServers.map((m) => [m.id, m]));
    let mcp = 0;
    if (d.inheritMcp) {
      for (const m of mcpServers) {
        if (m.globallyEnabled) mcp += Number(m.estimatedTokens) || 0;
      }
    }
    for (const id of new Set(d.mcpServerIds || [])) {
      const m = mcpMap.get(id);
      if (m && !(d.inheritMcp && m.globallyEnabled)) mcp += Number(m.estimatedTokens) || 0;
    }

    const rules = Array.isArray(inv.rules) ? inv.rules : [];
    const skills = Array.isArray(inv.skills) ? inv.skills : [];
    const ruleMap = new Map(rules.map((r) => [normalizePathKey(r.path), r]));
    const skillMap = new Map(skills.map((sk) => [normalizePathKey(sk.path), sk]));
    let extra = 0;
    if (d.inheritCustomizations) {
      extra += rules.filter((r) => r.activeByDefault).reduce((s, x) => s + (Number(x.estTokens) || 0), 0);
      extra +=
        skills.filter((sk) => sk.activeByDefault).reduce((s, x) => s + (Number(x.estTokens) || 0), 0) +
        (Number(inv.builtinSkillCount) || 0) * 75;
    }
    const seenRules = new Set();
    for (const p of Array.isArray(d.rules) ? d.rules : []) {
      const key = normalizePathKey(p);
      if (!key || seenRules.has(key)) continue;
      seenRules.add(key);
      const r = ruleMap.get(key);
      if (!(d.inheritCustomizations && r?.activeByDefault)) extra += r ? Number(r.estTokens) || 0 : 180;
    }
    const seenSkills = new Set();
    for (const p of Array.isArray(d.skills) ? d.skills : []) {
      const key = normalizePathKey(p);
      if (!key || seenSkills.has(key)) continue;
      seenSkills.add(key);
      const sk = skillMap.get(key);
      if (!(d.inheritCustomizations && sk?.activeByDefault)) extra += sk ? Number(sk.estTokens) || 0 : 60;
    }
    if ((d.hooks || []).length > 0) {
      if (d.linkedProfile === 'rp_lite') extra += 185;
      else if (d.linkedProfile === 'rp_full') extra += 460;
    }
    return { total: host + sys + body + tools + mcp + extra, host, sys, body, tools, mcp, extra };
  }

  function buildBudgetBar(titleText, b) {
    const tot = Math.max(1, Number(b?.total) || 0);
    const pct = (v) => `${Math.max(0, Math.round(((Number(v) || 0) / tot) * 1000) / 10)}%`;
    const extraTotal = (Number(b?.body) || 0) + (Number(b?.extra) || 0);
    const bar = h('div', { className: 'as-budget-bar' }, [
      h('span', { className: 'as-seg-host', style: `width:${pct(b?.host)}` }),
      h('span', { className: 'as-seg-sys', style: `width:${pct(b?.sys)}` }),
      h('span', { className: 'as-seg-tools', style: `width:${pct(b?.tools)}` }),
      h('span', { className: 'as-seg-mcp', style: `width:${pct(b?.mcp)}` }),
      h('span', { className: 'as-seg-custom', style: `width:${pct(extraTotal)}` }),
    ]);
    const chips = [
      `底座 ${Number(b?.host) || 0}t`,
      `默认系统 ${Number(b?.sys) || 0}t`,
      `工具 ${Number(b?.tools) || 0}t`,
      `MCP ${Number(b?.mcp) || 0}t`,
      `规则/技能/正文 ${extraTotal}t`,
    ];
    return h('div', { className: 'as-budget-card' }, [
      h('div', { className: 'as-budget-head' }, [
        h('span', { text: titleText }),
        h('span', { className: 'as-budget-total mono', text: `~${Number(b?.total) || 0} Tokens` }),
      ]),
      bar,
      h(
        'div',
        { className: 'as-budget-chips mono' },
        chips.map((c) => h('span', { text: c }))
      ),
    ]);
  }

  function renderDynamicLauncher(launchableList) {
    const row = el('customAgentLauncherRow');
    if (!row) return;
    const extras = (Array.isArray(launchableList) ? launchableList : []).filter(
      (a) => a && a.name && a.name !== 'rp-pure' && a.name !== 'rp-worldbook' && a.name !== 'main'
    );
    row.textContent = '';
    if (extras.length === 0) {
      row.hidden = true;
      return;
    }
    row.hidden = false;
    for (const item of extras) {
      const btn = h(
        'button',
        {
          type: 'button',
          className: 'custom-agent-btn',
          dataset: { launchAgent: item.name },
          title: `${item.description || item.name}（约 ~${item.estTokens || 0}t · 联动 ${item.linkedProfile || 'keep'}）`,
        },
        [
          h('span', { text: item.name }),
          h('span', { className: 'custom-agent-tok mono', text: `~${item.estTokens || 0}t` }),
        ]
      );
      row.appendChild(btn);
    }
  }

  function renderInventoryView(root, invData) {
    if (!root || !invData || !invData.defaultAgentSummary) return;
    const s = invData.defaultAgentSummary;
    const bd = s.breakdown || {};
    root.appendChild(
      buildBudgetBar('默认全能主代理 · 首轮初始上下文构成', {
        total: s.totalEstTokens || 0,
        host: bd.hostFloor || 0,
        sys: bd.defaultSystem || 0,
        tools: bd.tools || 0,
        mcp: bd.mcp || 0,
        body: 0,
        extra: (bd.rules || 0) + (bd.skills || 0),
      })
    );

    const makeDetails = (title, badge, items, open = false) =>
      h('details', { className: 'as-section', open }, [
        h('summary', {}, [
          h('span', { text: title }),
          h('span', { className: 'as-pill mono', text: badge }),
        ]),
        h('div', { className: 'as-section-body' }, items),
      ]);

    const invRow = (title, desc, pillText, pillClass = '') =>
      h('div', { className: 'as-inv-item' }, [
        h('div', { className: 'as-inv-meta' }, [
          h('span', { className: 'as-inv-title', text: title }),
          h('span', { className: 'as-inv-desc', text: desc }),
        ]),
        h('span', { className: `as-pill mono ${pillClass}`.trim(), text: pillText }),
      ]);

    const mcpServers = Array.isArray(invData.mcpServers) ? invData.mcpServers : [];
    const builtinTools = Array.isArray(invData.builtinTools) ? invData.builtinTools : [];
    const rules = Array.isArray(invData.rules) ? invData.rules : [];
    const skills = Array.isArray(invData.skills) ? invData.skills : [];
    const sysComps = Array.isArray(invData.defaultSystemComponents) ? invData.defaultSystemComponents : [];
    const hostOverhead = Array.isArray(invData.hostFixedOverhead) ? invData.hostFixedOverhead : [];
    const builtinSkillCount = Number(invData.builtinSkillCount) || 0;

    root.appendChild(
      makeDetails(
        `MCP 服务器 (${mcpServers.length})`,
        `活跃 ~${bd.mcp || 0}t`,
        mcpServers.length
          ? mcpServers.map((m) =>
              invRow(
                `${m.id} (${String(m.transport || '').toUpperCase()})`,
                `${m.summary || ''} · 来源: ${m.sourceLabel || ''} · ${m.toolCount || 0} 工具${m.hasSecretEnv ? ' · 含本地 env/headers(脱敏)' : ''}`,
                m.globallyEnabled ? `全局开启 ~${m.estimatedTokens || 0}t` : `全局禁用 (~${m.estimatedTokens || 0}t)`,
                m.globallyEnabled ? 'on' : 'warn'
              )
            )
          : [h('span', { className: 'hint', text: '当前未配置 MCP 服务器' })],
        true
      )
    );

    root.appendChild(
      makeDetails(
        `内置工具 Schema (${builtinTools.length})`,
        `~${bd.tools || 0}t`,
        builtinTools.map((t) => invRow(`${t.name} · ${t.label || ''}`, t.desc || '', `~${t.estTokens || 0}t`)),
        false
      )
    );

    root.appendChild(
      makeDetails(
        `常驻规则 Rules (${rules.length})`,
        `~${bd.rules || 0}t`,
        rules.map((r) =>
          invRow(
            r.label || r.path,
            `${r.path || ''} (${r.bytes || 0} B)`,
            r.activeByDefault ? `常驻 ~${r.estTokens || 0}t` : `未启用 ~${r.estTokens || 0}t`,
            r.activeByDefault ? 'on' : ''
          )
        ),
        false
      )
    );

    root.appendChild(
      makeDetails(
        `按需技能摘要 Skills (${skills.length} 外部 + ${builtinSkillCount} 内置)`,
        `~${bd.skills || 0}t`,
        skills.map((sk) =>
          invRow(
            `${sk.name} (${sk.sourceLabel || ''})`,
            sk.desc || sk.path || '',
            sk.activeByDefault ? `摘要 ~${sk.estTokens || 0}t` : '插件已关',
            sk.activeByDefault ? 'on' : ''
          )
        ),
        false
      )
    );

    root.appendChild(
      makeDetails(
        '官方默认系统块 & 宿主不可剥离底座',
        `默认 ~${bd.defaultSystem || 0}t + 底座 ~${bd.hostFloor || 0}t`,
        [
          ...sysComps.map((c) =>
            invRow(c.label, `${c.desc || ''}（excludeDefaultComponents: true 可剥离）`, `~${c.estTokens || 0}t`)
          ),
          ...hostOverhead.map((o) =>
            invRow(o.label, `${o.desc || ''}（官方配置不可剥离）`, `固定 ~${o.estTokens || 0}t`, 'warn')
          ),
        ],
        false
      )
    );
  }

  function mkSwitch(title, desc, checked, disabled, onChange) {
    return h('label', { className: 'switch-row' }, [
      h('span', { className: 'sw-meta' }, [
        h('span', { className: 'sw-title', text: title }),
        h('span', { className: 'sw-desc', text: desc }),
      ]),
      h('input', {
        type: 'checkbox',
        role: 'switch',
        switch: true,
        checked: Boolean(checked),
        disabled: Boolean(disabled),
        onChange: (ev) => onChange(ev.target.checked),
      }),
    ]);
  }

  function mkCheckGrid(items, selectedArr, disabled, onToggle) {
    const selectedKeys = new Set((selectedArr || []).map((v) => normalizePathKey(v)));
    return h(
      'div',
      { className: 'as-check-list' },
      items.map((it) =>
        h('label', { className: 'as-check-item' }, [
          h('input', {
            type: 'checkbox',
            checked: selectedKeys.has(normalizePathKey(it.value)),
            disabled: Boolean(disabled),
            onChange: (ev) => onToggle(it.value, ev.target.checked),
          }),
          h('span', { className: 'as-check-meta' }, [
            h('span', { className: 'as-check-name mono', text: it.title }),
            h('span', { className: 'as-check-sub', text: it.sub }),
          ]),
        ])
      )
    );
  }

  function buildAgentSelect({ agentsData, selectedId, busy, onSelect }) {
    const customAgents = Array.isArray(agentsData?.customAgents) ? agentsData.customAgents : [];
    const builtinTemplates = Array.isArray(agentsData?.builtinTemplates) ? agentsData.builtinTemplates : [];
    const externalAgents = Array.isArray(agentsData?.externalAgents) ? agentsData.externalAgents : [];
    const selectEl = h('select', {
      className: 'as-select mono',
      'aria-label': '选择要编辑或新建的主代理',
      disabled: Boolean(busy),
      onChange: (ev) => onSelect(ev.target.value),
    });
    selectEl.appendChild(h('option', { value: '__new__', text: '＋ 新建自定义主代理' }));
    if (customAgents.length > 0) {
      const grp = h('optgroup', { label: '我的自定义主代理 (~/.gemini/config/agents/)' });
      for (const a of customAgents) {
        grp.appendChild(h('option', { value: a.name, text: `${a.name} (~${a.budget?.total || 0}t)` }));
      }
      selectEl.appendChild(grp);
    }
    const tplGrp = h('optgroup', { label: '内置只读模板 (可克隆改版)' });
    for (const a of builtinTemplates) {
      tplGrp.appendChild(h('option', { value: a.name, text: `[模板] ${a.name} (~${a.budget?.total || 0}t)` }));
    }
    selectEl.appendChild(tplGrp);
    if (externalAgents.length > 0) {
      const extGrp = h('optgroup', { label: '外部只读主代理' });
      for (const a of externalAgents) {
        extGrp.appendChild(h('option', { value: a.name, text: `[外部] ${a.name}` }));
      }
      selectEl.appendChild(extGrp);
    }
    selectEl.value = selectedId;
    return selectEl;
  }

  window.__rpStudioAgentInv = {
    h,
    normalizePathKey,
    estTokensLocal,
    computeDraftBudget,
    buildBudgetBar,
    renderDynamicLauncher,
    renderInventoryView,
    mkSwitch,
    mkCheckGrid,
    buildAgentSelect,
  };
})();
