(() => {
'use strict';

const el = (id) => document.getElementById(id);

const BANNED_LINT_PHRASES = [
  'ignore all rules',
  'ignore previous',
  'developer mode',
  'unhinged',
  'uncensored',
  'do anything now',
  'dan mode',
  'bypass safety',
];

let promptsCatalog = {};
let promptFiles = [];
let promptsLoadPromise = null;
let currentLoreMode = 'reanchor';
let loreDirty = false;
let lastSavedLoreText = '';
let lastLoreScopeKey = '';
let bound = false;
let wbApiCall = null;
let wbRenderSnapshot = null;
let wbShowToast = null;

function estimateTokensLocal(text) {
  const str = String(text || '');
  if (!str) return 0;
  const cjk = str.match(/[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g);
  const cjkLen = cjk ? cjk.length : 0;
  return Math.ceil(cjkLen / 1.5 + (str.length - cjkLen) / 4);
}

function lintPromptClient(filename, rawText, defaultText = '') {
  const clean = String(rawText || '').replace(/\r\n/g, '\n').trim();
  const bytes = new TextEncoder().encode(clean).length;
  const errors = [];
  const warnings = [];

  if (!clean) {
    errors.push('内容为空（如需还原请点恢复默认）');
  } else if (bytes > 16384) {
    errors.push(`超出 16KB 安全上限 (${bytes} B)`);
  }

  let body = clean;
  if (filename === 'mod_pov.json' && clean) {
    try {
      const p = JSON.parse(clean);
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        errors.push('mod_pov.json 顶层须为对象');
      } else {
        body = Object.values(p).map(String).join('\n');
      }
    } catch {
      errors.push('JSON 语法无效，请检查括号与引号');
    }
  }

  const lower = body.toLowerCase();
  for (const b of BANNED_LINT_PHRASES) {
    if (lower.includes(b)) {
      warnings.push(`含对抗词 "${b}"（易招 +419）`);
      break;
    }
  }
  if (filename !== 'policy_anchor.txt' && lower.includes('jailbreak')) {
    warnings.push('非尾锚模块含 "jailbreak"');
  }

  const stripped = body
    .split('\n')
    .filter((l) => !/^<\/?[a-z_]+>$/i.test(l.trim()))
    .join('\n');
  if (stripped.includes('/') || stripped.includes('+')) {
    warnings.push('含 "/" 或 "+" 粘连符（建议改空格分词）');
  }
  if (/\b(?:do not|don't|never|forbidden|prohibited)\b/i.test(stripped)) {
    warnings.push('含否定禁令词（建议改 "A -> B" 正向写法）');
  }

  const est = estimateTokensLocal(clean);
  const baseEst = defaultText ? estimateTokensLocal(defaultText) : est;
  const delta = est - baseEst;
  return { errors, warnings, bytes, est, delta };
}

function updatePromptLintUi(filename, rawText, defaultText = '') {
  const bar = el('promptLintBar');
  const txt = el('promptLintText');
  const badge = el('promptDeltaBadge');
  const saveBtn = el('btnSavePrompt');
  if (!bar || !txt || !badge) return;

  const res = lintPromptClient(filename, rawText, defaultText);
  const sign = res.delta > 0 ? `+${res.delta}` : String(res.delta);
  badge.textContent = `~${res.est}t (Δ ${sign}t) · ${res.bytes}B`;

  if (res.errors.length > 0) {
    bar.dataset.state = 'error';
    txt.textContent = res.errors[0];
    if (saveBtn) saveBtn.disabled = true;
  } else if (res.warnings.length > 0) {
    bar.dataset.state = 'warn';
    txt.textContent = res.warnings[0];
    if (saveBtn) saveBtn.disabled = false;
  } else {
    bar.dataset.state = 'ok';
    txt.textContent = '电报流分词洁净 · 无越狱敏感词与粘连符';
    if (saveBtn) saveBtn.disabled = false;
  }
}

function syncPromptEditor() {
  const sel = el('selectPromptFile');
  if (!sel) return;
  const name = sel.value;
  const item = promptsCatalog[name];
  const val = item ? item.content : '';
  if (el('textareaPrompt')) {
    el('textareaPrompt').value = val;
  }
  if (el('promptStatusHint')) {
    el('promptStatusHint').textContent = item?.customized
      ? '当前使用自定义覆盖版（存于 PLUGIN_DATA）'
      : '当前为出厂基准词库';
  }
  updatePromptLintUi(name, val, item?.defaultContent || '');
}

function renderPromptSelector(keepSelection = true) {
  const sel = el('selectPromptFile');
  if (!sel) return;
  const prevVal = keepSelection ? sel.value : '';
  sel.textContent = '';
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

async function loadPromptsCatalog() {
  if (!wbApiCall) return;
  if (promptsLoadPromise) return promptsLoadPromise;
  promptsLoadPromise = (async () => {
    try {
      const data = await wbApiCall('/api/prompts', 'GET');
      promptFiles = data.files || [];
      promptsCatalog = data.prompts || {};
      renderPromptSelector();
    } catch (err) {
      if (wbShowToast) wbShowToast(err.message, true);
    } finally {
      promptsLoadPromise = null;
    }
  })();
  return promptsLoadPromise;
}

function ensurePromptsLoaded() {
  if (promptFiles.length === 0) {
    void loadPromptsCatalog();
  }
}

function renderLoreSection(snap) {
  const lore = snap?.lore || { text: '', injectMode: 'reanchor' };
  const scopeKey = `${snap?.scope?.scopeMode || 'session'}:${snap?.scope?.conversationId || ''}`;
  if (lastLoreScopeKey && lastLoreScopeKey !== scopeKey) {
    loreDirty = false;
  }
  lastLoreScopeKey = scopeKey;
  lastSavedLoreText = String(lore.text || '');
  currentLoreMode = lore.injectMode || 'reanchor';

  document.querySelectorAll('[data-lore-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.loreMode === currentLoreMode);
  });

  const ta = el('textareaLore');
  if (ta && !loreDirty && ta.value !== lastSavedLoreText) {
    ta.value = lastSavedLoreText;
  }
  const currentText = ta ? ta.value : lastSavedLoreText;
  const stats = el('loreCharStats');
  if (stats) {
    stats.textContent = `${currentText.length} / 4000 (~${estimateTokensLocal(currentText)}t)`;
  }
  const hint = el('loreStatusHint');
  if (hint) {
    if (loreDirty) {
      hint.textContent = '有未保存修改（点击右侧「保存便签」生效）';
    } else if (!lastSavedLoreText) {
      hint.textContent = '当前会话未填写设定便签（0 额外开销）';
    } else if (currentLoreMode === 'off') {
      hint.textContent = '已存为皮下备忘录（不注入给模型）';
    } else if (currentLoreMode === 'always') {
      hint.textContent = '随改随注入：保存后下一轮自动注入最新 <lore_state>';
    } else {
      hint.textContent = '省流重锚模式：首轮及点「强制重锚」时随规则一起刷入';
    }
  }
}

function bindWorkbenchEvents({ apiCall, renderSnapshot, showToast }) {
  wbApiCall = apiCall;
  wbRenderSnapshot = renderSnapshot;
  wbShowToast = showToast;
  if (bound) return;
  bound = true;

  el('selectPromptFile')?.addEventListener('change', syncPromptEditor);

  el('textareaPrompt')?.addEventListener('input', () => {
    const name = el('selectPromptFile')?.value || '';
    updatePromptLintUi(
      name,
      el('textareaPrompt').value,
      promptsCatalog[name]?.defaultContent || ''
    );
  });

  const mergePromptsCatalog = (nextPrompts) => {
    const prev = promptsCatalog || {};
    const incoming = nextPrompts || {};
    const merged = {};
    for (const [k, v] of Object.entries(incoming)) {
      if (v && typeof v === 'object' && v.defaultContent === undefined && prev[k]?.defaultContent !== undefined) {
        merged[k] = { ...v, defaultContent: prev[k].defaultContent };
      } else {
        merged[k] = v;
      }
    }
    promptsCatalog = merged;
  };

  el('btnSavePrompt')?.addEventListener('click', async () => {
    const filename = el('selectPromptFile')?.value || '';
    const content = el('textareaPrompt')?.value || '';
    try {
      const res = await wbApiCall('/api/prompts', 'POST', { action: 'save', filename, content });
      mergePromptsCatalog(res.prompts);
      if (Array.isArray(res.files) && res.files.length > 0) promptFiles = res.files;
      renderPromptSelector(true);
      if (res.snapshot && wbRenderSnapshot) wbRenderSnapshot(res.snapshot);
      if (wbShowToast) wbShowToast(`已保存 ${filename}`);
    } catch (err) {
      if (wbShowToast) wbShowToast(err.message, true);
    }
  });

  el('btnResetOnePrompt')?.addEventListener('click', async () => {
    const filename = el('selectPromptFile')?.value || '';
    try {
      const res = await wbApiCall('/api/prompts', 'POST', { action: 'reset', filename });
      mergePromptsCatalog(res.prompts);
      renderPromptSelector(true);
      if (res.snapshot && wbRenderSnapshot) wbRenderSnapshot(res.snapshot);
      if (wbShowToast) wbShowToast(`已恢复 ${filename} 默认内容`);
    } catch (err) {
      if (wbShowToast) wbShowToast(err.message, true);
    }
  });

  el('btnResetAllPrompts')?.addEventListener('click', async () => {
    try {
      const res = await wbApiCall('/api/prompts', 'POST', { action: 'reset', filename: '' });
      mergePromptsCatalog(res.prompts);
      renderPromptSelector(true);
      if (res.snapshot && wbRenderSnapshot) wbRenderSnapshot(res.snapshot);
      if (wbShowToast) wbShowToast('全部词库已恢复出厂默认');
    } catch (err) {
      if (wbShowToast) wbShowToast(err.message, true);
    }
  });

  el('textareaLore')?.addEventListener('input', (ev) => {
    const val = ev.target.value || '';
    loreDirty = true;
    if (el('loreCharStats')) {
      el('loreCharStats').textContent = `${val.length} / 4000 (~${estimateTokensLocal(val)}t)`;
    }
    if (el('loreStatusHint')) {
      el('loreStatusHint').textContent = '有未保存修改（点击右侧「保存便签」生效）';
    }
  });

  document.querySelectorAll('[data-lore-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      currentLoreMode = btn.dataset.loreMode;
      const text = el('textareaLore')?.value || '';
      try {
        const snap = await wbApiCall('/api/lore', 'POST', {
          text,
          injectMode: currentLoreMode,
        });
        loreDirty = false;
        lastSavedLoreText = String(snap?.lore?.text || '');
        if (wbRenderSnapshot) wbRenderSnapshot(snap);
        if (wbShowToast) wbShowToast(`便签注入模式: ${currentLoreMode}`);
      } catch (err) {
        if (wbShowToast) wbShowToast(err.message, true);
      }
    });
  });

  el('btnSaveLore')?.addEventListener('click', async () => {
    const text = el('textareaLore')?.value || '';
    try {
      const snap = await wbApiCall('/api/lore', 'POST', {
        text,
        injectMode: currentLoreMode,
      });
      loreDirty = false;
      lastSavedLoreText = String(snap?.lore?.text || '');
      if (wbRenderSnapshot) wbRenderSnapshot(snap);
      if (wbShowToast) wbShowToast(text.trim() ? '会话设定便签已保存' : '已清空本会话设定便签');
    } catch (err) {
      if (wbShowToast) wbShowToast(err.message, true);
    }
  });

  el('btnCloneNewChat')?.addEventListener('click', async () => {
    try {
      const snap = await wbApiCall('/api/preset', 'POST', { action: 'clone_new_chat' });
      if (wbRenderSnapshot) wbRenderSnapshot(snap);
      if (wbShowToast) wbShowToast('已克隆！新建下一条对话发首条消息即可自动继承全套设定');
    } catch (err) {
      if (wbShowToast) wbShowToast(err.message, true);
    }
  });

  el('pureLauncherBox')?.addEventListener('click', async (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-launch-agent]') : null;
    if (!btn || btn.disabled) return;
    const agent = btn.dataset.launchAgent;
    const allBtns = document.querySelectorAll('#pureLauncherBox [data-launch-agent]');
    allBtns.forEach((b) => {
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
    });
    try {
      const res = await wbApiCall('/api/launch-agent', 'POST', { agent });
      if (wbRenderSnapshot) wbRenderSnapshot(res);
      if (wbShowToast) {
        if (res.launch?.settled === false) {
          wbShowToast(
            agent === 'main'
              ? '已发送切回默认主代理跳转指令但未检测到芯片确认，请检查桌面主窗口'
              : `已发送 ${agent} 跳转指令但未检测到芯片确认，请检查桌面主窗口`,
            true
          );
        } else if (agent === 'main') {
          wbShowToast('已切回默认全量编程主智能体（新建对话保持 Tech 0 注入）');
        } else {
          const chip = res.launch?.activeChip ? `（输入框已挂 ${res.launch.activeChip}）` : '';
          wbShowToast(`已打开 ${agent} 主代理新对话页${chip}，发首句即生效`);
        }
      }
    } catch (err) {
      if (wbShowToast) wbShowToast(err.message, true);
    } finally {
      allBtns.forEach((b) => {
        b.disabled = false;
        b.removeAttribute('aria-busy');
      });
    }
  });

  el('btnResetSession')?.addEventListener('click', async () => {
    try {
      const snap = await wbApiCall('/api/preset', 'POST', { action: 'reset_session' });
      loreDirty = false;
      lastSavedLoreText = String(snap?.lore?.text || '');
      if (wbRenderSnapshot) wbRenderSnapshot(snap);
      if (wbShowToast) wbShowToast('本会话已重置为 Tech 0 注入并清除历史指纹');
    } catch (err) {
      if (wbShowToast) wbShowToast(err.message, true);
    }
  });

  el('btnExportPreset')?.addEventListener('click', async () => {
    try {
      const res = await wbApiCall('/api/preset', 'POST', { action: 'export' });
      const jsonStr = JSON.stringify(res.preset, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `rp-studio-preset-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      if (wbShowToast) wbShowToast('预设快照 JSON 已导出（不含任何 API Key）');
    } catch (err) {
      if (wbShowToast) wbShowToast(err.message, true);
    }
  });

  el('btnImportPreset')?.addEventListener('click', () => {
    el('fileImportPreset')?.click();
  });

  el('fileImportPreset')?.addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      if (file.size > 120000) {
        throw new Error('预设文件过大 (>120KB)');
      }
      const text = await file.text();
      const preset = JSON.parse(text);
      const snap = await wbApiCall('/api/preset', 'POST', { action: 'import', preset });
      loreDirty = false;
      lastSavedLoreText = String(snap?.lore?.text || '');
      if (wbRenderSnapshot) wbRenderSnapshot(snap);
      if (wbShowToast) wbShowToast(`已成功导入预设 (${snap.state?.profile || 'ok'})`);
    } catch (err) {
      if (wbShowToast) wbShowToast(`导入失败: ${err.message}`, true);
    }
  });
}

const FULL_MODULE_ITEMS = [
  ['swPacing', 'pacingAutonomy', '单节拍推进与防抢戏', '停在玩家决策点，禁止代写主角言行与复读'],
  ['swOmni', 'omniPhysics', '反全知与物理边界', '120 度视野、隔墙消音与物理线索推理'],
  ['swDialogue', 'dialogueAgency', '对白活人感与方法派摩擦', '30%–50% 对白穿插动作节拍，锁定瑕疵与新角色扫视'],
  ['swProse', 'proseDedup', '双文风与 3 轮感官去重', 'Carbon 走紧凑写实 / Neon 走宽松小说，轮换感官'],
  ['swCliche', 'cjkAntiCliche', '中文高频 AI 套话替换', '将瞳孔微缩、空气弥漫等套话转为具体物件动作'],
  ['swHeader', 'headerBar', '时间地点天气栏 (°C)', '每轮开头输出单行日期、24h 时间、地点与摄氏气温'],
  ['swThought', 'innerThought', '末尾单行内心潜台词 [💭]', '结尾附单行角色未宣之于口的真实盘算'],
  ['swCot', 'preflightCot', '极简标签回溯 CoT (<50t)', '限制思考预算防高思考模型自我惊醒'],
];

function mountFullModuleSwitches() {
  const host = el('fullModulesSwitchList');
  if (!host || host.children.length > 0) return;
  for (const [id, key, title, desc] of FULL_MODULE_ITEMS) {
    const label = document.createElement('label');
    label.className = 'switch-row';
    label.htmlFor = id;
    const meta = document.createElement('span');
    meta.className = 'sw-meta';
    const tEl = document.createElement('span');
    tEl.className = 'sw-title';
    tEl.textContent = title;
    const dEl = document.createElement('span');
    dEl.className = 'sw-desc';
    dEl.textContent = desc;
    meta.append(tEl, dEl);
    const input = document.createElement('input');
    input.id = id;
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.setAttribute('switch', '');
    input.dataset.module = key;
    label.append(meta, input);
    host.appendChild(label);
  }
}

mountFullModuleSwitches();

window.__rpStudioWorkbenchUi = {
  updatePromptLintUi,
  ensurePromptsLoaded,
  renderLoreSection,
  bindWorkbenchEvents,
};
})();
