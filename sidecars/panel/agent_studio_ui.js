(() => {
  'use strict';

  const invMod = window.__rpStudioAgentInv;
  const formMod = window.RPStudioAgentForm;
  if (!invMod || !formMod) {
    throw new Error('agent_inventory_ui.js and agent_form_ui.js must be loaded before agent_studio_ui.js');
  }

  const {
    h,
    computeDraftBudget,
    buildBudgetBar,
    renderDynamicLauncher,
    renderInventoryView,
    mkSwitch,
    buildAgentSelect,
  } = invMod;
  const {
    clearDeleteConfirmTimer,
    updateBudgetOnly,
    renderWhitelistAndBody,
    renderFormActions,
  } = formMod;
  const el = (id) => document.getElementById(id);

  let apiCallFn = null;
  let renderSnapFn = null;
  let showToastFn = null;
  let loaded = false;
  let loadingPromise = null;
  let loadError = '';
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

  function selectAgent(id, silent = false) {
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
    if (!silent) renderTabPane();
  }

  function cloneDraft() {
    if (!draft) draft = makeBlankDraft();
    draft = {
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
    renderTabPane();
    if (showToastFn) showToastFn('已复制为可编辑草稿，请确认名称后保存');
  }

  function setFormBusy(isBusy, rootEl, triggerBtn) {
    busy = Boolean(isBusy);
    const scope = rootEl || el('tabPaneAgents');
    if (scope && busy) {
      scope.querySelectorAll('input, select, textarea, button').forEach((node) => {
        node.disabled = true;
      });
    }
    if (triggerBtn) {
      if (busy) triggerBtn.setAttribute('aria-busy', 'true');
      else triggerBtn.removeAttribute('aria-busy');
    }
  }

  function renderBuilderShell(root) {
    if (!draft) draft = makeBlankDraft();
    const isReadonly = Boolean(draft.readonly);
    const isExisting = selectedId !== '__new__';
    const disabled = isReadonly || busy;
    const syncBudget = () => updateBudgetOnly(draft, invData);

    const selectEl = buildAgentSelect({
      agentsData,
      selectedId,
      busy,
      onSelect: (id) => selectAgent(id),
    });
    root.appendChild(
      h('div', { className: 'as-toolbar' }, [
        selectEl,
        h('button', {
          type: 'button',
          className: 'btn-ghost',
          text: '克隆改版',
          disabled: busy,
          onClick: cloneDraft,
        }),
      ])
    );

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

    const modelSelect = h(
      'select',
      {
        id: modelId,
        className: 'as-select mono',
        disabled,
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
        disabled,
        onChange: (ev) => {
          draft.linkedProfile = ev.target.value;
          syncBudget();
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

    root.appendChild(
      h('div', { className: 'as-form-grid' }, [
        h('div', { className: 'as-field' }, [
          h('label', {
            for: nameId,
            text: isExisting ? '主代理 ID (改名请走克隆改版)' : '主代理 ID (小写字母/数字/-/_)',
          }),
          h('input', {
            id: nameId,
            className: 'as-input mono',
            type: 'text',
            value: draft.name,
            placeholder: '例如: clean-coder / rea-lab',
            disabled: disabled || isExisting,
            title: isExisting ? '编辑既有代理时锁定 ID，如需改名请点击「克隆改版」' : '',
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
            disabled,
            onInput: (ev) => {
              draft.description = ev.target.value;
            },
          }),
        ]),
      ])
    );

    const sw = (title, desc, key) =>
      mkSwitch(title, desc, draft[key], disabled, (v) => {
        draft[key] = v;
        syncBudget();
      });

    root.appendChild(
      h('div', { className: 'switch-list' }, [
        sw(
          '剥离官方默认系统提示词 (excludeDefaultComponents)',
          '卸掉默认编程准则/子代理/市场推荐，立省 ~6,200t',
          'excludeDefaultComponents'
        ),
        sw(
          '继承全局 Rules / Skills / Hooks (inheritCustomizations)',
          '关闭后物理跳过全局 AGENTS.md 与 25+ 外部技能，改由下方白名单单选；开启后输入框 / 菜单将显示自定义技能（配合剥离默认系统块仍不带回官方内置技能与 MCP）',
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

    const ctx = {
      invData,
      agentsData,
      selectedId,
      draft,
      apiCallFn,
      renderSnapFn,
      showToastFn,
      isBusy: () => busy,
      onSelectAgent: selectAgent,
      onRenderTabPane: renderTabPane,
      onSetAgentsData: (next) => {
        agentsData = next;
      },
      onSetSelectedId: (id) => {
        selectedId = id;
      },
      onSetBusy: setFormBusy,
      onBumpLoadSeq: () => {
        loadSeq += 1;
      },
    };
    renderWhitelistAndBody(root, ctx);
    renderFormActions(root, ctx);
  }

  function renderTabPane() {
    const pane = el('tabPaneAgents');
    if (!pane) return;
    clearDeleteConfirmTimer();
    pane.textContent = '';

    if (!invData || !agentsData) {
      if (loadError) {
        pane.appendChild(
          h('div', { className: 'as-error-box' }, [
            h('span', {
              dataset: { error: 'true' },
              text: `初始上下文盘点失败：${loadError}`,
            }),
            h('button', {
              type: 'button',
              className: 'btn-secondary',
              text: '重试',
              onClick: () => {
                void ensureLoaded(true);
              },
            }),
          ])
        );
      } else {
        pane.appendChild(h('div', { className: 'hint', text: '正在盘点本机 MCP、工具与初始上下文...' }));
      }
      return;
    }

    const root = h('div', { className: 'as-root' });
    const subnav = h('div', { className: 'as-subnav', role: 'group', 'aria-label': '主代理工坊子视图' }, [
      h('button', {
        type: 'button',
        className: `seg-btn${subView === 'builder' ? ' active' : ''}`,
        text: '自定义主代理工坊',
        disabled: busy,
        onClick: () => {
          subView = 'builder';
          renderTabPane();
        },
      }),
      h('button', {
        type: 'button',
        className: `seg-btn${subView === 'inventory' ? ' active' : ''}`,
        text: '初始上下文全景',
        disabled: busy,
        onClick: () => {
          subView = 'inventory';
          renderTabPane();
        },
      }),
    ]);
    root.appendChild(subnav);

    if (subView === 'inventory') renderInventoryView(root, invData);
    else renderBuilderShell(root);

    pane.appendChild(root);
  }

  async function ensureLoaded(force = false) {
    if (!apiCallFn) return;
    if (loaded && !force) return;
    if (loadingPromise && !force) return loadingPromise;
    const seq = ++loadSeq;
    loadError = '';
    if (!invData || !agentsData) renderTabPane();
    loadingPromise = (async () => {
      try {
        const data = await apiCallFn('/api/context-inventory', 'GET');
        if (seq !== loadSeq) return;
        invData = data.inventory;
        agentsData = data.agents;
        loaded = true;
        loadError = '';
        renderDynamicLauncher(agentsData?.launchable);
        if (!draft) draft = makeBlankDraft();
        renderTabPane();
      } catch (err) {
        if (seq !== loadSeq) return;
        loadError = err?.message || String(err);
        renderTabPane();
        if (showToastFn) showToastFn(`初始上下文盘点失败: ${loadError}`, true);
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
