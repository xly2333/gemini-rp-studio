(() => {
  'use strict';

  const invMod = window.__rpStudioAgentInv;
  if (!invMod) {
    throw new Error('agent_inventory_ui.js must be loaded before agent_form_ui.js');
  }

  const {
    h,
    normalizePathKey,
    computeDraftBudget,
    buildBudgetBar,
    renderDynamicLauncher,
    mkCheckGrid,
  } = invMod;
  const el = (id) => document.getElementById(id);

  let deleteConfirmTimer = null;

  function clearDeleteConfirmTimer() {
    if (deleteConfirmTimer) {
      clearTimeout(deleteConfirmTimer);
      deleteConfirmTimer = null;
    }
  }

  function toggleInArray(arr, val, checked) {
    const targetKey = normalizePathKey(val);
    const next = [];
    const seen = new Set();
    for (const item of Array.isArray(arr) ? arr : []) {
      const k = normalizePathKey(item);
      if (!k || seen.has(k)) continue;
      if (!checked && k === targetKey) continue;
      seen.add(k);
      next.push(item);
    }
    if (checked && targetKey && !seen.has(targetKey)) {
      next.push(val);
    }
    return next;
  }

  function updateBudgetOnly(draft, invData) {
    if (!draft || !invData) return;
    const slot = el('asBudgetLiveSlot');
    if (slot) {
      slot.textContent = '';
      slot.appendChild(
        buildBudgetBar('本主代理 · 首轮初始上下文预算', computeDraftBudget(draft, invData))
      );
    }
    const builtinTools = Array.isArray(invData.builtinTools) ? invData.builtinTools : [];
    const toolsPill = el('asToolsCountPill');
    if (toolsPill) {
      toolsPill.textContent = `${(draft.tools || []).length} / ${builtinTools.length}`;
    }
    const mcpPill = el('asMcpCountPill');
    if (mcpPill) {
      mcpPill.textContent = `已选 ${(draft.mcpServerIds || []).length}`;
    }
    const extrasPill = el('asExtrasCountPill');
    if (extrasPill) {
      const rLen = (draft.rules || []).length;
      const sLen = (draft.skills || []).length;
      const hLen = (draft.hooks || []).length;
      extrasPill.textContent = `R:${rLen} S:${sLen} H:${hLen}`;
    }
  }

  function renderWhitelistAndBody(root, ctx) {
    const { invData, draft } = ctx;
    const disabled = Boolean(draft.readonly) || ctx.isBusy();
    const builtinTools = Array.isArray(invData.builtinTools) ? invData.builtinTools : [];
    const mcpServers = Array.isArray(invData.mcpServers) ? invData.mcpServers : [];
    const rules = Array.isArray(invData.rules) ? invData.rules : [];
    const skills = Array.isArray(invData.skills) ? invData.skills : [];
    const hooks = Array.isArray(invData.hooks) ? invData.hooks : [];
    const syncBudget = () => updateBudgetOnly(draft, invData);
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
          disabled,
          onClick: () => {
            draft.tools = [...(p.tools || [])];
            ctx.onRenderTabPane();
          },
        })
      )
    );

    root.appendChild(
      h('details', { className: 'as-section', open: true }, [
        h('summary', {}, [
          h('span', { text: '① 内置工具白名单 (tools)' }),
          h('span', {
            id: 'asToolsCountPill',
            className: 'as-pill mono',
            text: `${draft.tools.length} / ${builtinTools.length}`,
          }),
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
              syncBudget();
            }
          ),
        ]),
      ])
    );

    root.appendChild(
      h('details', { className: 'as-section', open: true }, [
        h('summary', {}, [
          h('span', { text: '② MCP 服务器按需挂载 (mcpServers)' }),
          h('span', {
            id: 'asMcpCountPill',
            className: 'as-pill mono',
            text: `已选 ${draft.mcpServerIds.length}`,
          }),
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
              syncBudget();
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
            id: 'asExtrasCountPill',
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
              syncBudget();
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
              syncBudget();
            }
          ),
          h('span', { className: 'sub-label', text: '生命周期钩子 (hooks)' }),
          grid(
            hooks.map((hk) => ({ value: hk.path, title: hk.label || hk.path, sub: hk.pluginDir || '' })),
            draft.hooks,
            (v, ck) => {
              draft.hooks = toggleInArray(draft.hooks, v, ck);
              syncBudget();
            }
          ),
        ]),
      ])
    );

    const bodyId = 'asDraftBodyTextarea';
    root.appendChild(
      h('div', { className: 'as-field' }, [
        h('label', { for: bodyId, text: '初始系统提示词正文 (写入 agents/<name>.md 正文区)' }),
        h('textarea', {
          id: bodyId,
          className: 'prompt-editor mono',
          rows: 5,
          spellcheck: 'false',
          disabled,
          value: draft.body,
          onInput: (ev) => {
            draft.body = ev.target.value;
            syncBudget();
          },
        }),
      ])
    );
    const ta = root.querySelector('textarea.prompt-editor');
    if (ta) ta.value = draft.body || '';
  }

  function renderFormActions(root, ctx) {
    clearDeleteConfirmTimer();
    const { selectedId, draft, apiCallFn, renderSnapFn, showToastFn } = ctx;
    const busy = ctx.isBusy();
    const isReadonly = Boolean(draft.readonly);
    const isExisting = selectedId !== '__new__';

    const doSave = async (andLaunch = false, triggerBtn = null) => {
      if (ctx.isBusy() || !apiCallFn) return;
      clearDeleteConfirmTimer();
      ctx.onBumpLoadSeq();
      ctx.onSetBusy(true, root, triggerBtn);
      try {
        const res = await apiCallFn('/api/agents', 'POST', { action: 'save', agent: draft });
        ctx.onSetAgentsData(res.agents);
        ctx.onSetSelectedId(res.agent.name);
        renderDynamicLauncher(res.agents?.launchable);
        ctx.onSelectAgent(res.agent.name, true);
        if (showToastFn) {
          showToastFn(
            `主代理「${res.agent.name}」已写入 ~/.gemini/config/agents/ (~${res.agent.budget?.total || 0}t)`
          );
        }
        if (andLaunch) {
          const launchRes = await apiCallFn('/api/launch-agent', 'POST', { agent: res.agent.name });
          if (renderSnapFn) renderSnapFn(launchRes);
          if (showToastFn) {
            if (launchRes.launch?.settled === false) {
              showToastFn(
                `已发送「${res.agent.name}」跳转指令但未检测到芯片确认，请检查桌面主窗口`,
                true
              );
            } else {
              showToastFn(`已无刷新切换至自定义主代理「${res.agent.name}」新对话`);
            }
          }
        }
      } catch (err) {
        if (showToastFn) showToastFn(err?.message || String(err), true);
      } finally {
        ctx.onSetBusy(false, root, triggerBtn);
        ctx.onRenderTabPane();
      }
    };

    const leftBtns = [];
    if (!isReadonly && isExisting) {
      let deleteArmed = false;
      const resetDeleteBtn = (btn) => {
        deleteArmed = false;
        clearDeleteConfirmTimer();
        if (btn) {
          btn.textContent = '删除此代理';
          btn.removeAttribute('data-error');
          btn.classList.remove('as-danger-confirm');
        }
      };
      const delBtn = h('button', {
        type: 'button',
        className: 'btn-ghost',
        text: '删除此代理',
        disabled: busy,
        onClick: async () => {
          if (ctx.isBusy() || !apiCallFn) return;
          if (!deleteArmed) {
            deleteArmed = true;
            delBtn.textContent = '再次点击确认删除';
            delBtn.dataset.error = 'true';
            delBtn.classList.add('as-danger-confirm');
            clearDeleteConfirmTimer();
            deleteConfirmTimer = setTimeout(() => resetDeleteBtn(delBtn), 3000);
            return;
          }
          resetDeleteBtn(delBtn);
          ctx.onBumpLoadSeq();
          ctx.onSetBusy(true, root, delBtn);
          try {
            const res = await apiCallFn('/api/agents', 'POST', {
              action: 'delete',
              name: selectedId,
            });
            ctx.onSetAgentsData(res.agents);
            renderDynamicLauncher(res.agents?.launchable);
            ctx.onSelectAgent('__new__', true);
            if (showToastFn) showToastFn(`已安全删除自定义主代理「${res.deleted}」`);
          } catch (err) {
            if (showToastFn) showToastFn(err?.message || String(err), true);
          } finally {
            ctx.onSetBusy(false, root, delBtn);
            ctx.onRenderTabPane();
          }
        },
      });
      leftBtns.push(delBtn);
    }

    const rightBtns = [];
    if (!isReadonly) {
      const saveBtn = h('button', {
        type: 'button',
        className: 'btn-secondary',
        text: '仅保存配置',
        disabled: busy,
        onClick: () => doSave(false, saveBtn),
      });
      const saveLaunchBtn = h('button', {
        type: 'button',
        className: 'btn-primary',
        text: '保存并一键启动',
        disabled: busy,
        onClick: () => doSave(true, saveLaunchBtn),
      });
      rightBtns.push(saveBtn, saveLaunchBtn);
    } else {
      const launchBtn = h('button', {
        type: 'button',
        className: 'btn-primary',
        text: `一键启动 ${draft.name}`,
        disabled: busy,
        onClick: async () => {
          if (ctx.isBusy() || !apiCallFn) return;
          ctx.onBumpLoadSeq();
          ctx.onSetBusy(true, root, launchBtn);
          try {
            const launchRes = await apiCallFn('/api/launch-agent', 'POST', { agent: draft.name });
            if (renderSnapFn) renderSnapFn(launchRes);
            if (showToastFn) {
              if (launchRes.launch?.settled === false) {
                showToastFn(
                  `已发送「${draft.name}」跳转指令但未检测到芯片确认，请检查桌面主窗口`,
                  true
                );
              } else {
                showToastFn(`已启动主代理「${draft.name}」新对话`);
              }
            }
          } catch (err) {
            if (showToastFn) showToastFn(err?.message || String(err), true);
          } finally {
            ctx.onSetBusy(false, root, launchBtn);
            ctx.onRenderTabPane();
          }
        },
      });
      rightBtns.push(launchBtn);
    }

    root.appendChild(
      h('div', { className: 'as-actions' }, [
        h('div', {}, leftBtns),
        h('div', { className: 'as-actions-right' }, rightBtns),
      ])
    );
  }

  window.RPStudioAgentForm = {
    clearDeleteConfirmTimer,
    updateBudgetOnly,
    renderWhitelistAndBody,
    renderFormActions,
  };
})();
