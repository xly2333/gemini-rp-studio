(() => {
  'use strict';

  const invMod = window.__rpStudioAgentInv;
  if (!invMod) {
    throw new Error('agent_inventory_ui.js must be loaded before agent_studio_ui.js');
  }

  const {
    h,
    computeDraftBudget,
    buildBudgetBar,
    renderDynamicLauncher,
    renderInventoryView,
    mkSwitch,
    mkCheckGrid,
    buildAgentSelect,
  } = invMod;
  const el = (id) => document.getElementById(id);

  let apiCallFn = null;
  let renderSnapFn = null;
  let showToastFn = null;
  let loaded = false;
  let loadingPromise = null;
  let loadSeq = 0;
  let busy = false;
  let subView = 'builder';
  let invData = null;
  let agentsData = null;
  let selectedId = '__new__';
  let draft = null;

  function makeBlankDraft() {
    return {
      name: '',
      description: '',
      excludeDefaultComponents: true,
      inheritCustomizations: false,
      inheritMcp: false,
      subagent: false,
      model: 'inherit',
      linkedProfile: 'tech',
      tools: ['read_file', 'write_file', 'edit_file'],
      mcpServerIds: [],
      rules: [],
      skills: [],
      hooks: [],
      plugins: [],
      body: '# Custom Primary Agent\nFocus strictly on the user goal with clean, direct answers.',
      readonly: false,
      source: 'new',
    };
  }

  function findAgentById(id) {
    if (!agentsData) return null;
    const all = [
      ...(agentsData.customAgents || []),
      ...(agentsData.builtinTemplates || []),
      ...(agentsData.externalAgents || []),
    ];
    return all.find((a) => a.name === id) || null;
  }

  function selectAgent(id) {
    selectedId = id;
    if (id === '__new__') {
      draft = makeBlankDraft();
    } else {
      const found = findAgentById(id);
      if (found) {
        draft = {
          name: found.name,
          description: found.description || '',
          excludeDefaultComponents: Boolean(found.excludeDefaultComponents),
          inheritCustomizations: Boolean(found.inheritCustomizations),
          inheritMcp: Boolean(found.inheritMcp),
          subagent: Boolean(found.subagent),
          model: found.model || 'inherit',
          linkedProfile: found.linkedProfile || 'keep',
          tools: [...(found.tools || [])],
          mcpServerIds: [...(found.mcpServerIds || [])],
          rules: [...(found.rules || [])],
          skills: [...(found.skills || [])],
          hooks: [...(found.hooks || [])],
          plugins: [...(found.plugins || [])],
          body: found.body || '',
          readonly: Boolean(found.readonly),
          source: found.source || 'custom',
        };
      } else {
        selectedId = '__new__';
        draft = makeBlankDraft();
      }
    }
    renderTabPane();
  }

  function updateBudgetOnly() {
    const slot = el('asBudgetLiveSlot');
    if (!slot || !draft || !invData) return;
    slot.textContent = '';
    slot.appendChild(buildBudgetBar('本主代理 · 首轮初始上下文预算', computeDraftBudget(draft, invData)));
  }

  function toggleInArray(arr, val, checked) {
    const set = new Set(arr || []);
    if (checked) set.add(val);
    else set.delete(val);
    return Array.from(set);
  }

  function setActionBusy(buttons, isBusy) {
    busy = isBusy;
    for (const btn of buttons) {
      if (!btn) continue;
      btn.disabled = isBusy;
      if (isBusy) btn.setAttribute('aria-busy', 'true');
      else btn.removeAttribute('aria-busy');
    }
  }

  function renderBuilderView(root) {
    if (!draft) draft = makeBlankDraft();
    const isReadonly = Boolean(draft.readonly);
    const builtinTools = Array.isArray(invData.builtinTools) ? invData.builtinTools : [];
    const mcpServers = Array.isArray(invData.mcpServers) ? invData.mcpServers : [];
    const rules = Array.isArray(invData.rules) ? invData.rules : [];
    const skills = Array.isArray(invData.skills) ? invData.skills : [];
    const hooks = Array.isArray(invData.hooks) ? invData.hooks : [];

    const selectEl = buildAgentSelect({ agentsData, selectedId, busy, onSelect: selectAgent });

    const toolbar = h('div', { className: 'as-toolbar' }, [
      selectEl,
      h('button', {
        type: 'button',
        className: 'btn-ghost',
        text: '克隆改版',
        disabled: busy,
        onClick: () => {
          const base = {
            ...draft,
            tools: [...(draft.tools || [])],
            mcpServerIds: [...(draft.mcpServerIds || [])],
            rules: [...(draft.rules || [])],
            skills: [...(draft.skills || [])],
            hooks: [...(draft.hooks || [])],
            plugins: [...(draft.plugins || [])],
            readonly: false,
            source: 'new',
            name: `${draft.name || 'agent'}-custom`.slice(0, 28),
          };
          selectedId = '__new__';
          draft = base;
          renderTabPane();
          if (showToastFn) showToastFn('已复制为可编辑草稿，请确认名称后保存');
        },
      }),
    ]);
    root.appendChild(toolbar);

    if (isReadonly) {
      root.appendChild(
        h('div', { className: 'as-readonly-banner' }, [
          h('span', {
            text: `当前查看只读模板「${draft.name}」，点击右侧“克隆改版”即可另存为你的专属主代理。`,
          }),
        ])
      );
    }

    const budgetSlot = h('div', { id: 'asBudgetLiveSlot' });
    budgetSlot.appendChild(
      buildBudgetBar('本主代理 · 首轮初始上下文预算', computeDraftBudget(draft, invData))
    );
    root.appendChild(budgetSlot);

    const nameId = 'asDraftNameInput';
    const modelId = 'asDraftModelSelect';
    const profileId = 'asDraftProfileSelect';
    const descId = 'asDraftDescInput';
    const bodyId = 'asDraftBodyTextarea';

    const modelSelect = h(
      'select',
      {
        id: modelId,
        className: 'as-select mono',
        disabled: isReadonly || busy,
        onChange: (ev) => {
          draft.model = ev.target.value;
        },
      },
      [
        ['inherit', 'inherit (跟随输入框)'],
        ['pro', 'pro (主力高阶)'],
        ['flash', 'flash (轻量高速)'],
        ['flash_lite', 'flash_lite (极速)'],
      ].map(([v, t]) => h('option', { value: v, text: t }))
    );
    modelSelect.value = draft.model;

    const profileSelect = h(
      'select',
      {
        id: profileId,
        className: 'as-select',
        disabled: isReadonly || busy,
        onChange: (ev) => {
          draft.linkedProfile = ev.target.value;
          updateBudgetOnly();
        },
      },
      [
        ['tech', 'Tech (0 注入纯工作)'],
        ['keep', '保持当前面板档位'],
        ['rp_lite', '自动预置 RP Lite'],
        ['rp_full', '自动预置 RP Full'],
      ].map(([v, t]) => h('option', { value: v, text: t }))
    );
    profileSelect.value = draft.linkedProfile;

    const formGrid = h('div', { className: 'as-form-grid' }, [
      h('div', { className: 'as-field' }, [
        h('label', { for: nameId, text: '主代理 ID (小写字母/数字/-/_)' }),
        h('input', {
          id: nameId,
          className: 'as-input mono',
          type: 'text',
          value: draft.name,
          placeholder: '例如: clean-coder / rea-lab',
          disabled: isReadonly || busy,
          onInput: (ev) => {
            draft.name = ev.target.value;
          },
        }),
      ]),
      h('div', { className: 'as-field' }, [
        h('label', { for: modelId, text: '默认模型档位 (model)' }),
        modelSelect,
      ]),
      h('div', { className: 'as-field' }, [
        h('label', { for: profileId, text: '启动后联动 RP Studio 档位' }),
        profileSelect,
      ]),
      h('div', { className: 'as-field' }, [
        h('label', { for: descId, text: '简介 (description)' }),
        h('input', {
          id: descId,
          className: 'as-input',
          type: 'text',
          value: draft.description,
          placeholder: '一句话说明用途',
          disabled: isReadonly || busy,
          onInput: (ev) => {
            draft.description = ev.target.value;
          },
        }),
      ]),
    ]);
    root.appendChild(formGrid);

    const disabled = isReadonly || busy;
    const sw = (title, desc, key) =>
      mkSwitch(title, desc, draft[key], disabled, (v) => {
        draft[key] = v;
        updateBudgetOnly();
      });

    root.appendChild(
      h('div', { className: 'switch-list' }, [
        sw(
          '剥离官方默认系统提示词 (excludeDefaultComponents)',
          '卸掉默认编程准则/子代理/市场推荐，立省 ~6,200t',
          'excludeDefaultComponents'
        ),
        sw(
          '继承全局规则与外部 Skills (inheritCustomizations)',
          '关闭后物理跳过全局 AGENTS.md 与 25+ 外部技能，改由下方白名单单选',
          'inheritCustomizations'
        ),
        sw(
          '继承全局与已启用插件 MCP (inheritMcp)',
          '关闭后彻底屏蔽全局 MCP，仅加载下方勾选的 MCP 服务器',
          'inheritMcp'
        ),
        sw(
          '允许同时作为子代理被调用 (subagent)',
          '开启后可在其它会话中通过 invoke_subagent 派发此代理',
          'subagent'
        ),
      ])
    );

    const grid = (items, selectedArr, onToggle) =>
      mkCheckGrid(items, selectedArr, disabled, onToggle);

    const toolPresetsBar = h(
      'div',
      { className: 'as-preset-row' },
      Object.entries(invData.toolPresets || {}).map(([, p]) =>
        h('button', {
          type: 'button',
          className: 'chip-btn',
          text: p.label,
          disabled: isReadonly || busy,
          onClick: () => {
            draft.tools = [...(p.tools || [])];
            renderTabPane();
          },
        })
      )
    );
    root.appendChild(
      h('details', { className: 'as-section', open: true }, [
        h('summary', {}, [
          h('span', { text: '① 内置工具白名单 (tools)' }),
          h('span', { className: 'as-pill mono', text: `${draft.tools.length} / ${builtinTools.length}` }),
        ]),
        h('div', { className: 'as-section-body' }, [
          toolPresetsBar,
          grid(
            builtinTools.map((t) => ({
              value: t.name,
              title: t.name,
              sub: `${t.label || ''} · ~${t.estTokens || 0}t`,
            })),
            draft.tools,
            (v, ck) => {
              draft.tools = toggleInArray(draft.tools, v, ck);
              updateBudgetOnly();
            }
          ),
        ]),
      ])
    );

    root.appendChild(
      h('details', { className: 'as-section', open: true }, [
        h('summary', {}, [
          h('span', { text: '② MCP 服务器按需挂载 (mcpServers)' }),
          h('span', { className: 'as-pill mono', text: `已选 ${draft.mcpServerIds.length}` }),
        ]),
        h('div', { className: 'as-section-body' }, [
          h('div', {
            className: 'hint',
            text: '支持单挂全局已禁用的 MCP（如 rea / gws-drive）；env/headers 密钥仅后端本地装配，绝不经前端传输。',
          }),
          grid(
            mcpServers.map((m) => ({
              value: m.id,
              title: m.id,
              sub: `${m.globallyEnabled ? '全局开' : '全局关(可单挂)'} · ${m.toolCount || 0}工具 · ~${m.estimatedTokens || 0}t`,
            })),
            draft.mcpServerIds,
            (v, ck) => {
              draft.mcpServerIds = toggleInArray(draft.mcpServerIds, v, ck);
              updateBudgetOnly();
            }
          ),
        ]),
      ])
    );

    root.appendChild(
      h('details', { className: 'as-section' }, [
        h('summary', {}, [
          h('span', { text: '③ 常驻规则 Rules · 技能 Skills · 钩子 Hooks' }),
          h('span', {
            className: 'as-pill mono',
            text: `R:${draft.rules.length} S:${draft.skills.length} H:${draft.hooks.length}`,
          }),
        ]),
        h('div', { className: 'as-section-body' }, [
          h('div', {
            className: 'hint',
            text: '路径自动转 ~/ 格式防 Windows 盘符报错；开启默认块剥离时，选中规则与技能摘要会自动内联至正文并免重复编辑。',
          }),
          h('span', { className: 'sub-label', text: '常驻规则 (rules)' }),
          grid(
            rules.map((r) => ({ value: r.path, title: r.label || r.path, sub: `~${r.estTokens || 0}t` })),
            draft.rules,
            (v, ck) => {
              draft.rules = toggleInArray(draft.rules, v, ck);
              updateBudgetOnly();
            }
          ),
          h('span', { className: 'sub-label', text: '按需技能 (skills)' }),
          grid(
            skills.map((sk) => ({
              value: sk.path,
              title: sk.name,
              sub: `${sk.sourceLabel || ''} · ~${sk.estTokens || 0}t`,
            })),
            draft.skills,
            (v, ck) => {
              draft.skills = toggleInArray(draft.skills, v, ck);
              updateBudgetOnly();
            }
          ),
          h('span', { className: 'sub-label', text: '生命周期钩子 (hooks)' }),
          grid(
            hooks.map((hk) => ({ value: hk.path, title: hk.label || hk.path, sub: hk.pluginDir || '' })),
            draft.hooks,
            (v, ck) => {
              draft.hooks = toggleInArray(draft.hooks, v, ck);
              updateBudgetOnly();
            }
          ),
        ]),
      ])
    );

    root.appendChild(
      h('div', { className: 'as-field' }, [
        h('label', { for: bodyId, text: '初始系统提示词正文 (写入 agents/<name>.md 正文区)' }),
        h('textarea', {
          id: bodyId,
          className: 'prompt-editor mono',
          rows: 5,
          spellcheck: 'false',
          disabled: isReadonly || busy,
          value: draft.body,
          onInput: (ev) => {
            draft.body = ev.target.value;
            updateBudgetOnly();
          },
        }),
      ])
    );
    const ta = root.querySelector('textarea.prompt-editor');
    if (ta) ta.value = draft.body || '';

    const actionBtns = [];

    const doSave = async (andLaunch = false) => {
      if (busy || !apiCallFn) return;
      setActionBusy(actionBtns, true);
      try {
        const res = await apiCallFn('/api/agents', 'POST', { action: 'save', agent: draft });
        agentsData = res.agents;
        selectedId = res.agent.name;
        renderDynamicLauncher(agentsData.launchable);
        selectAgent(selectedId);
        if (showToastFn) {
          showToastFn(`主代理「${res.agent.name}」已写入 ~/.gemini/config/agents/ (~${res.agent.budget?.total || 0}t)`);
        }
        if (andLaunch) {
          const launchRes = await apiCallFn('/api/launch-agent', 'POST', { agent: res.agent.name });
          if (renderSnapFn) renderSnapFn(launchRes);
          if (showToastFn) showToastFn(`已无刷新切换至自定义主代理「${res.agent.name}」新对话`);
        }
      } catch (err) {
        if (showToastFn) showToastFn(err?.message || String(err), true);
      } finally {
        setActionBusy(actionBtns, false);
        renderTabPane();
      }
    };

    const leftBtns = [];
    if (!isReadonly && selectedId !== '__new__') {
      const delBtn = h('button', {
        type: 'button',
        className: 'btn-ghost',
        text: '删除此代理',
        disabled: busy,
        onClick: async () => {
          if (busy || !apiCallFn) return;
          setActionBusy(actionBtns, true);
          try {
            const res = await apiCallFn('/api/agents', 'POST', { action: 'delete', name: draft.name });
            agentsData = res.agents;
            renderDynamicLauncher(agentsData.launchable);
            selectAgent('__new__');
            if (showToastFn) showToastFn(`已安全删除自定义主代理「${res.deleted}」`);
          } catch (err) {
            if (showToastFn) showToastFn(err?.message || String(err), true);
          } finally {
            setActionBusy(actionBtns, false);
            renderTabPane();
          }
        },
      });
      actionBtns.push(delBtn);
      leftBtns.push(delBtn);
    }

    const rightBtns = [];
    if (!isReadonly) {
      const saveBtn = h('button', {
        type: 'button',
        className: 'btn-secondary',
        text: '仅保存配置',
        disabled: busy,
        onClick: () => doSave(false),
      });
      const saveLaunchBtn = h('button', {
        type: 'button',
        className: 'btn-primary',
        text: '保存并一键启动',
        disabled: busy,
        onClick: () => doSave(true),
      });
      actionBtns.push(saveBtn, saveLaunchBtn);
      rightBtns.push(saveBtn, saveLaunchBtn);
    } else {
      const launchBtn = h('button', {
        type: 'button',
        className: 'btn-primary',
        text: `一键启动 ${draft.name}`,
        disabled: busy,
        onClick: async () => {
          if (busy || !apiCallFn) return;
          setActionBusy(actionBtns, true);
          try {
            const launchRes = await apiCallFn('/api/launch-agent', 'POST', { agent: draft.name });
            if (renderSnapFn) renderSnapFn(launchRes);
            if (showToastFn) showToastFn(`已启动主代理「${draft.name}」新对话`);
          } catch (err) {
            if (showToastFn) showToastFn(err?.message || String(err), true);
          } finally {
            setActionBusy(actionBtns, false);
            renderTabPane();
          }
        },
      });
      actionBtns.push(launchBtn);
      rightBtns.push(launchBtn);
    }

    root.appendChild(
      h('div', { className: 'as-actions' }, [
        h('div', {}, leftBtns),
        h('div', { className: 'as-actions-right' }, rightBtns),
      ])
    );
  }

  function renderTabPane() {
    const pane = el('tabPaneAgents');
    if (!pane) return;
    pane.textContent = '';
    if (!invData || !agentsData) {
      pane.appendChild(h('div', { className: 'hint', text: '正在盘点本机 MCP、工具与初始上下文...' }));
      return;
    }

    const root = h('div', { className: 'as-root' });
    const subnav = h('div', { className: 'as-subnav', role: 'group', 'aria-label': '主代理工坊子视图' }, [
      h('button', {
        type: 'button',
        className: `seg-btn${subView === 'builder' ? ' active' : ''}`,
        text: '自定义主代理工坊',
        onClick: () => {
          subView = 'builder';
          renderTabPane();
        },
      }),
      h('button', {
        type: 'button',
        className: `seg-btn${subView === 'inventory' ? ' active' : ''}`,
        text: '初始上下文全景',
        onClick: () => {
          subView = 'inventory';
          renderTabPane();
        },
      }),
    ]);
    root.appendChild(subnav);

    if (subView === 'inventory') renderInventoryView(root, invData);
    else renderBuilderView(root);

    pane.appendChild(root);
  }

  async function ensureLoaded(force = false) {
    if (!apiCallFn) return;
    if (loaded && !force) return;
    if (loadingPromise && !force) return loadingPromise;
    const seq = ++loadSeq;
    loadingPromise = (async () => {
      try {
        const data = await apiCallFn('/api/context-inventory', 'GET');
        if (seq !== loadSeq) return;
        invData = data.inventory;
        agentsData = data.agents;
        loaded = true;
        renderDynamicLauncher(agentsData?.launchable);
        if (!draft) draft = makeBlankDraft();
        renderTabPane();
      } catch (err) {
        if (seq !== loadSeq) return;
        if (showToastFn) showToastFn(`初始上下文盘点失败: ${err?.message || String(err)}`, true);
      } finally {
        if (seq === loadSeq) loadingPromise = null;
      }
    })();
    return loadingPromise;
  }

  function bindAgentStudioEvents({ apiCall, renderSnapshot, showToast }) {
    apiCallFn = apiCall;
    renderSnapFn = renderSnapshot;
    showToastFn = showToast;
  }

  window.__rpStudioAgentUi = {
    bindAgentStudioEvents,
    ensureLoaded,
    renderDynamicLauncher,
  };
})();
