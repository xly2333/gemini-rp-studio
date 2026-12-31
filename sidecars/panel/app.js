(() => {
'use strict';

const PROFILE_HINTS = {
  tech: '0 注入 · 纯客观工程模式',
  rp_lite: '核心镜头 + 护盾 (~150t)',
  rp_full: '全模拟栈 + 子模块叠加',
};

let currentSnapshot = null;
let promptsCatalog = {};
let promptFiles = [];
let shortcutEnabled = false;
let toastTimer = null;
let mutationSeq = 0;

const el = (id) => document.getElementById(id);

function showToast(msg, isError = false) {
  const box = el('toastMsg');
  if (!box) return;
  box.textContent = msg;
  box.style.color = isError ? '#ef4444' : '';
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    box.textContent = '';
  }, 2600);
}

function getRawSearch() {
  const rawSearch =
    typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string' &&
    window.__ANTIGRAVITY_SIDECAR_SEARCH__
      ? window.__ANTIGRAVITY_SIDECAR_SEARCH__
      : window.location.search || '';
  return rawSearch && !rawSearch.startsWith('?') ? `?${rawSearch}` : rawSearch;
}

function resolveSidecarToken() {
  const injected = window.__ANTIGRAVITY_SIDECAR_CONFIG__;
  if (injected && typeof injected.token === 'string' && injected.token) {
    return injected.token;
  }
  return new URLSearchParams(getRawSearch()).get('token') || '';
}

function resolveConversationId() {
  const injected = window.__ANTIGRAVITY_SIDECAR_CONFIG__;
  if (
    injected &&
    typeof injected.conversationId === 'string' &&
    injected.conversationId.trim()
  ) {
    return injected.conversationId.trim();
  }
  return (new URLSearchParams(getRawSearch()).get('conversationId') || '').trim();
}

const SIDECAR_TOKEN = resolveSidecarToken();
const PANEL_CONV_ID = resolveConversationId();

async function apiCall(url, method = 'GET', body = undefined, opts = {}) {
  const upper = String(method || 'GET').toUpperCase();
  if (upper !== 'GET' && !opts.isReadOnly) {
    mutationSeq += 1;
  }
  let targetUrl = url;
  if (upper === 'GET' && PANEL_CONV_ID && !/[?&]conversationId=/.test(targetUrl)) {
    targetUrl += `${targetUrl.includes('?') ? '&' : '?'}conversationId=${encodeURIComponent(PANEL_CONV_ID)}`;
  }
  const headers = { Accept: 'application/json' };
  if (SIDECAR_TOKEN) {
    headers['X-Sidecar-Token'] = SIDECAR_TOKEN;
  }
  if (PANEL_CONV_ID) {
    headers['X-RP-Conv-Id'] = PANEL_CONV_ID;
  }
  const init = {
    method: upper,
    headers,
  };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    init.signal = AbortSignal.timeout(opts.timeoutMs || 8500);
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    const payload =
      body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      PANEL_CONV_ID &&
      body.conversationId === undefined
        ? { ...body, conversationId: PANEL_CONV_ID }
        : body;
    init.body = JSON.stringify(payload);
  } else if (upper === 'POST' && PANEL_CONV_ID) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify({ conversationId: PANEL_CONV_ID });
  }
  const res = await fetch(targetUrl, init);
  const rawText = await res.text();
  let data = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = { ok: false, error: rawText.slice(0, 140) };
    }
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `请求失败 (HTTP ${res.status})`);
  }
  return data;
}

function renderSnapshot(snap) {
  currentSnapshot = snap;
  const { state, preview, estimatedTokens, cdp, platform } = snap;
  const scope = snap.scope || {
    scopeMode: 'session',
    conversationId: PANEL_CONV_ID,
    hasPendingNewConv: false,
  };

  el('modeDot').dataset.mode = state.profile;
  el('tokenBadge').textContent =
    state.profile === 'tech' && state.spacerMode === 0
      ? '0 Tokens · 零打扰'
      : `~${estimatedTokens} Tokens`;
  el('reanchorSeq').textContent = `#${state.forceReanchorSeq}`;
  el('profileHint').textContent = PROFILE_HINTS[state.profile] || '';

  const scopeTextEl = el('scopeStatusText');
  if (scopeTextEl) {
    if (scope.scopeMode === 'global') {
      scopeTextEl.textContent = '全局共享 · 对所有对话窗口生效';
    } else if (scope.conversationId) {
      const cloneTag = scope.hasPendingNewConv ? ' · 已预置下一新对话' : '';
      scopeTextEl.textContent = `独立隔离 · 仅本会话 (${scope.conversationId.slice(0, 8)})${cloneTag}`;
    } else if (scope.hasPendingNewConv) {
      scopeTextEl.textContent = '新对话预置 · 下一条新建对话领用';
    } else {
      scopeTextEl.textContent = '独立隔离 · 其它对话保持 0 注入';
    }
  }
  document.querySelectorAll('[data-scope]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.scope === scope.scopeMode);
  });

  document.querySelectorAll('[data-profile]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.profile === state.profile);
  });

  document.querySelectorAll('[data-spacer]').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.spacer) === state.spacerMode);
  });

  const delimInput = el('inputDelimiter');
  if (document.activeElement !== delimInput) {
    delimInput.value = state.delimiter;
  }

  document.querySelectorAll('[data-anchor]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.anchor === state.anchorRole);
  });

  document.querySelectorAll('[data-pov]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.pov === state.pov);
  });

  el('swInlineBadge').checked = Boolean(state.showInlineBadge);
  el('swCdpCleaner').checked = Boolean(state.cdpCleanerEnabled);
  if (el('swCodeRepoGuard')) {
    el('swCodeRepoGuard').checked = Boolean(state.codeRepoGuard ?? true);
  }

  document.querySelectorAll('input[data-module]').forEach((input) => {
    const key = input.dataset.module;
    input.checked = Boolean(state.modules?.[key]);
  });

  const isFull = state.profile === 'rp_full';
  el('fullModulesBlock').classList.toggle('dimmed', !isFull);
  el('fullModulesHint').textContent = isFull
    ? `已启用 ${preview.activeModules.length} 项`
    : '预配置（切至 RP Full 生效）';

  const badge = el('cdpStatusBadge');
  const detail = el('cdpDetailText');
  badge.dataset.status = cdp?.portStatus || 'idle';
  if (cdp?.portStatus === 'active') {
    badge.textContent = `已连接 :${cdp.port} (${cdp.connectedWindows} 窗)`;
    detail.textContent =
      cdp.connectedWindows > 0
        ? `流式跨分片实时隐身守护中 (${cdp.connectedWindows} 视图)，富文本复制自动剥离 ${state.delimiter}`
        : `已连接调试端口 :${cdp.port}，等待聊天视图加载`;
  } else if (cdp?.portStatus === 'paused') {
    badge.textContent = '已暂停';
    detail.textContent = `调试端口 :${cdp.port} 在线，隐身清洗已手动关闭`;
  } else if (cdp?.portStatus === 'missing_port_file') {
    badge.textContent = '未开启调试端口';
    detail.textContent = '未找到 DevToolsActivePort，可点击下方按钮配置快捷方式后重启客户端';
  } else {
    badge.textContent = '未连接';
    detail.textContent = cdp?.lastError || '端口未响应（将自动后台重试）';
  }

  const shortcutBtn = el('btnCdpShortcut');
  if (platform === 'win32') {
    shortcutBtn.hidden = false;
    shortcutBtn.textContent = shortcutEnabled
      ? '快捷方式已开 CDP (点击移除)'
      : '一键为快捷方式开启 CDP';
  } else {
    shortcutBtn.hidden = true;
  }

  const previewText =
    preview.fullPreviewText || '（当前会话为 Tech + Spacer 0 默认态，不向模型注入任何额外内容）';
  el('previewBox').textContent = previewText;
  const charCount = preview.fullPreviewText ? preview.fullPreviewText.length : 0;
  el('previewStats').textContent = `${charCount} chars · ~${estimatedTokens} tokens`;

  if (window.__rpStudioRadarUi) {
    window.__rpStudioRadarUi.renderRadarSection(snap);
  } else {
    el('rollbackAlert').hidden = state.profile === 'tech' && state.spacerMode === 0;
  }
  if (window.__rpStudioWorkbenchUi) {
    window.__rpStudioWorkbenchUi.renderLoreSection(snap);
  }
}

async function patchState(patch, toastText = '配置已保存') {
  try {
    const snap = await apiCall('/api/state', 'POST', patch);
    renderSnapshot(snap);
    if (toastText) showToast(toastText);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function loadPromptsCatalog() {
  try {
    const data = await apiCall('/api/prompts', 'GET');
    promptFiles = data.files || [];
    promptsCatalog = data.prompts || {};
    renderPromptSelector();
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderPromptSelector(keepSelection = true) {
  const sel = el('selectPromptFile');
  const prevVal = keepSelection ? sel.value : '';
  sel.innerHTML = '';
  for (const name of promptFiles) {
    const opt = document.createElement('option');
    opt.value = name;
    const isCustom = promptsCatalog[name]?.customized;
    opt.textContent = isCustom ? `* ${name} (已微调)` : name;
    sel.appendChild(opt);
  }
  if (prevVal && promptFiles.includes(prevVal)) {
    sel.value = prevVal;
  } else if (promptFiles.length > 0) {
    sel.value = promptFiles[0];
  }
  syncPromptEditor();
}

function syncPromptEditor() {
  const name = el('selectPromptFile').value;
  const item = promptsCatalog[name];
  const val = item ? item.content : '';
  el('textareaPrompt').value = val;
  el('promptStatusHint').textContent = item?.customized
    ? '当前使用自定义覆盖版（存于 PLUGIN_DATA）'
    : '当前为出厂基准词库';
  if (window.__rpStudioWorkbenchUi) {
    window.__rpStudioWorkbenchUi.updatePromptLintUi(name, val, item?.defaultContent || '');
  }
}

async function refreshShortcutStatus() {
  try {
    const data = await apiCall('/api/cdp-shortcut', 'POST', { mode: 'status' }, { isReadOnly: true });
    const list = data.result?.shortcuts || [];
    shortcutEnabled = list.length > 0 && list.every((s) => s.enabled);
    if (currentSnapshot) renderSnapshot(currentSnapshot);
  } catch {}
}

function bindEvents() {
  document.querySelectorAll('[data-scope]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const scopeMode = btn.dataset.scope;
      try {
        const snap = await apiCall('/api/scope', 'POST', { scopeMode });
        renderSnapshot(snap);
        showToast(
          scopeMode === 'session'
            ? '已切为单会话独立隔离（不污染其它对话）'
            : '已切为全局共享模式（对所有对话生效）'
        );
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  document.querySelectorAll('[data-profile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void patchState({ profile: btn.dataset.profile }, `当前会话已切换至 ${btn.dataset.profile}`);
    });
  });

  document.querySelectorAll('[data-spacer]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const level = Number(btn.dataset.spacer);
      void patchState({ spacerMode: level }, `插桩档位已设为 ${level} 档`);
    });
  });

  document.querySelectorAll('[data-delim]').forEach((btn) => {
    btn.addEventListener('click', () => {
      el('inputDelimiter').value = btn.dataset.delim;
      void patchState({ delimiter: btn.dataset.delim }, `分隔符已设为 ${btn.dataset.delim}`);
    });
  });

  el('inputDelimiter').addEventListener('change', (ev) => {
    const val = ev.target.value.trim();
    if (!val) {
      ev.target.value = currentSnapshot?.state?.delimiter || '@@';
      return;
    }
    void patchState({ delimiter: val }, `分隔符已更新为 ${val}`);
  });

  document.querySelectorAll('[data-anchor]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void patchState({ anchorRole: btn.dataset.anchor }, `尾锚位置: ${btn.dataset.anchor}`);
    });
  });

  document.querySelectorAll('[data-pov]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void patchState({ pov: btn.dataset.pov }, `叙事视角: ${btn.dataset.pov}`);
    });
  });

  el('swInlineBadge').addEventListener('change', (ev) => {
    void patchState({ showInlineBadge: ev.target.checked });
  });

  el('swCodeRepoGuard')?.addEventListener('change', (ev) => {
    void patchState(
      { codeRepoGuard: ev.target.checked },
      ev.target.checked ? '已开启代码仓 0 注入防误触护栏' : '已允许在代码工程工作区内开启剧情注入'
    );
  });

  el('swCdpCleaner').addEventListener('change', (ev) => {
    void patchState(
      { cdpCleanerEnabled: ev.target.checked },
      ev.target.checked ? 'CDP 隐身已启用' : 'CDP 隐身已暂停'
    );
  });

  document.querySelectorAll('input[data-module]').forEach((input) => {
    input.addEventListener('change', () => {
      const key = input.dataset.module;
      void patchState({ modules: { [key]: input.checked } });
    });
  });

  el('btnReanchor').addEventListener('click', async () => {
    try {
      const snap = await apiCall('/api/reanchor', 'POST');
      renderSnapshot(snap);
      showToast(`已标记本会话下一轮强制重锚 (#${snap.state.forceReanchorSeq})`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el('btnCdpSync').addEventListener('click', async () => {
    try {
      const snap = await apiCall('/api/cdp-sync', 'POST', {}, { isReadOnly: true });
      renderSnapshot(snap);
      showToast(`CDP 同步完成 (${snap.cdp.connectedWindows} 个聊天视图)`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el('btnCdpShortcut').addEventListener('click', async () => {
    try {
      const mode = shortcutEnabled ? 'undo' : 'enable';
      const res = await apiCall('/api/cdp-shortcut', 'POST', { mode });
      const list = res.result?.shortcuts || [];
      shortcutEnabled = list.length > 0 && list.every((s) => s.enabled);
      if (currentSnapshot) renderSnapshot(currentSnapshot);
      showToast(
        mode === 'enable'
          ? `已更新 ${list.length} 个快捷方式（下次启动自动开启 CDP）`
          : '已移除快捷方式调试参数'
      );
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach((b) => {
        const active = b.dataset.tab === tab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      el('tabPanePreview').hidden = tab !== 'preview';
      el('tabPanePrompts').hidden = tab !== 'prompts';
      if (el('tabPaneLore')) el('tabPaneLore').hidden = tab !== 'lore';
      if (tab === 'prompts' && promptFiles.length === 0) {
        void loadPromptsCatalog();
      }
    });
  });

  el('btnCopyPreview').addEventListener('click', async () => {
    const text = currentSnapshot?.preview?.fullPreviewText || '';
    if (!text) {
      showToast('当前为 0 注入态，无可复制提示词');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制完整组装提示词');
    } catch {
      showToast('剪贴板写入失败', true);
    }
  });

  el('selectPromptFile').addEventListener('change', syncPromptEditor);

  el('btnSavePrompt').addEventListener('click', async () => {
    const filename = el('selectPromptFile').value;
    const content = el('textareaPrompt').value;
    try {
      const res = await apiCall('/api/prompts', 'POST', { action: 'save', filename, content });
      promptsCatalog = res.prompts || {};
      renderPromptSelector(true);
      if (res.snapshot) renderSnapshot(res.snapshot);
      showToast(`已保存 ${filename}`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el('btnResetOnePrompt').addEventListener('click', async () => {
    const filename = el('selectPromptFile').value;
    try {
      const res = await apiCall('/api/prompts', 'POST', { action: 'reset', filename });
      promptsCatalog = res.prompts || {};
      renderPromptSelector(true);
      if (res.snapshot) renderSnapshot(res.snapshot);
      showToast(`已恢复 ${filename} 默认内容`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el('btnResetAllPrompts').addEventListener('click', async () => {
    try {
      const res = await apiCall('/api/prompts', 'POST', { action: 'reset', filename: '' });
      promptsCatalog = res.prompts || {};
      renderPromptSelector(true);
      if (res.snapshot) renderSnapshot(res.snapshot);
      showToast('全部词库已恢复出厂默认');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  if (window.__rpStudioRadarUi) {
    window.__rpStudioRadarUi.bindRadarEvents({
      apiCall,
      patchState,
      renderSnapshot,
      showToast,
    });
  }
  if (window.__rpStudioWorkbenchUi) {
    window.__rpStudioWorkbenchUi.bindWorkbenchEvents({
      apiCall,
      renderSnapshot,
      showToast,
      getPromptDefault: (name) => promptsCatalog[name]?.defaultContent || '',
    });
  }
}

async function pollStateSafely() {
  const seqBefore = mutationSeq;
  try {
    const snap = await apiCall('/api/state', 'GET');
    if (mutationSeq === seqBefore) {
      renderSnapshot(snap);
    }
  } catch {}
}

async function boot() {
  bindEvents();
  try {
    const snap = await apiCall('/api/state', 'GET');
    renderSnapshot(snap);
    void refreshShortcutStatus();
  } catch (err) {
    showToast(`初始化失败: ${err.message}`, true);
  }

  let wasCollapsed = window.innerWidth === 0;
  window.addEventListener('resize', () => {
    if (wasCollapsed && window.innerWidth > 0) {
      wasCollapsed = false;
      void pollStateSafely();
    } else if (window.innerWidth === 0) {
      wasCollapsed = true;
    }
  });

  setInterval(() => {
    if (document.hidden || window.innerWidth === 0) {
      if (window.innerWidth === 0) wasCollapsed = true;
      return;
    }
    void pollStateSafely();
  }, 4000);
}

void boot();
})();
