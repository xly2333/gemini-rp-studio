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
  if (/\b(?:do not|don't|never|forbidden)\b/i.test(stripped)) {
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

let currentLoreMode = 'reanchor';
let bound = false;

function renderLoreSection(snap) {
  const lore = snap?.lore || { text: '', injectMode: 'reanchor' };
  currentLoreMode = lore.injectMode || 'reanchor';

  document.querySelectorAll('[data-lore-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.loreMode === currentLoreMode);
  });

  const ta = el('textareaLore');
  if (ta && document.activeElement !== ta) {
    ta.value = lore.text || '';
  }
  const stats = el('loreCharStats');
  if (stats) {
    const len = (ta ? ta.value : lore.text || '').length;
    stats.textContent = `${len} / 4000 (~${estimateTokensLocal(ta ? ta.value : lore.text)}t)`;
  }
  const hint = el('loreStatusHint');
  if (hint) {
    if (!lore.text) {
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

function bindWorkbenchEvents({ apiCall, renderSnapshot, showToast, getPromptDefault }) {
  if (bound) return;
  bound = true;

  el('textareaPrompt')?.addEventListener('input', () => {
    const name = el('selectPromptFile')?.value || '';
    updatePromptLintUi(name, el('textareaPrompt').value, getPromptDefault(name));
  });

  el('textareaLore')?.addEventListener('input', (ev) => {
    const val = ev.target.value || '';
    if (el('loreCharStats')) {
      el('loreCharStats').textContent = `${val.length} / 4000 (~${estimateTokensLocal(val)}t)`;
    }
  });

  document.querySelectorAll('[data-lore-mode]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      currentLoreMode = btn.dataset.loreMode;
      const text = el('textareaLore')?.value || '';
      try {
        const snap = await apiCall('/api/lore', 'POST', {
          text,
          injectMode: currentLoreMode,
        });
        renderSnapshot(snap);
        showToast(`便签注入模式: ${currentLoreMode}`);
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });

  el('btnSaveLore')?.addEventListener('click', async () => {
    const text = el('textareaLore')?.value || '';
    try {
      const snap = await apiCall('/api/lore', 'POST', {
        text,
        injectMode: currentLoreMode,
      });
      renderSnapshot(snap);
      showToast(text.trim() ? '会话设定便签已保存' : '已清空本会话设定便签');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el('btnCloneNewChat')?.addEventListener('click', async () => {
    try {
      const snap = await apiCall('/api/preset', 'POST', { action: 'clone_new_chat' });
      renderSnapshot(snap);
      showToast('已克隆！新建下一条对话发首条消息即可自动继承全套设定');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el('btnResetSession')?.addEventListener('click', async () => {
    try {
      const snap = await apiCall('/api/preset', 'POST', { action: 'reset_session' });
      renderSnapshot(snap);
      showToast('本会话已重置为 Tech 0 注入并清除历史指纹');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  el('btnExportPreset')?.addEventListener('click', async () => {
    try {
      const res = await apiCall('/api/preset', 'POST', { action: 'export' });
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
      showToast('预设快照 JSON 已导出（不含任何 API Key）');
    } catch (err) {
      showToast(err.message, true);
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
      const snap = await apiCall('/api/preset', 'POST', { action: 'import', preset });
      renderSnapshot(snap);
      showToast(`已成功导入预设 (${snap.state?.profile || 'ok'})`);
    } catch (err) {
      showToast(`导入失败: ${err.message}`, true);
    }
  });
}

window.__rpStudioWorkbenchUi = {
  updatePromptLintUi,
  renderLoreSection,
  bindWorkbenchEvents,
};
})();
