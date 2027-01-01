(() => {
'use strict';

const el = (id) => document.getElementById(id);
let radarBound = false;

function fmtNum(v, withSign = false) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  const n = Math.round(Number(v));
  if (withSign && n > 0) return `+${n}`;
  return String(n);
}

function formatTokenSourceBadge(tokenSource, radarKey) {
  const src = String(tokenSource || '');
  if (src === 'api_live' || src === 'api_cached') {
    return 'Key 精确分词';
  }
  if (
    src.startsWith('api_http_') ||
    src === 'api_timeout_fallback' ||
    src === 'api_bad_payload'
  ) {
    return 'Key 异常·已回退本地';
  }
  if (radarKey?.configured) {
    return `Key 已配 (${radarKey.maskedHint})`;
  }
  return '本地分词';
}

function formatHistoryPillValue(item) {
  const sig = String(item?.signal || '');
  if (sig === 'first_turn_ok') return '首轮';
  if (sig === 'sonar_triggered') return 'Sonar';
  if (sig === 'reverted_or_compacted' || sig === 'recovered_from_419') return '回落';
  if (
    sig === 'tool_or_skill_exempt' ||
    sig === 'media_exempt' ||
    sig === 'context_spike_exempt'
  ) {
    return '豁免';
  }
  if (item?.residual !== null && item?.residual !== undefined) {
    return `${fmtNum(item.residual, true)}t`;
  }
  if (sig === 'stream_cutoff') return '断尾';
  if (sig === 'thinking_quota_exhausted') return '配额';
  return '豁免';
}

function renderHistoryStrip(historyList) {
  const box = el('radarHistoryStrip');
  if (!box) return;
  const items = Array.isArray(historyList) ? historyList : [];
  if (items.length === 0) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.hidden = false;
  box.replaceChildren();
  for (const item of items) {
    const pill = document.createElement('span');
    pill.className = 'rh-pill';
    pill.dataset.level = item.level || 'ok';
    const resStr = formatHistoryPillValue(item);
    pill.textContent = `#${item.stepIdx} ${resStr}`;
    pill.title = `${item.label || item.signal} | ΔP=${fmtNum(item.deltaP, true)}t | 思考=${fmtNum(item.thinkingTokens)}t`;
    box.appendChild(pill);
  }
}

function renderRadarSection(snap) {
  const radar = snap?.radar || {};
  const radarKey = snap?.radarKey || { configured: false, maskedHint: '' };
  const state = snap?.state || {};

  const statusBadge = el('radarStatusBadge');
  if (!statusBadge) return;

  statusBadge.dataset.level = radar.level || 'idle';
  statusBadge.textContent = radar.label || '等待扫描';

  const detailEl = el('radarDetailText');
  if (detailEl) {
    const bgCnt = Number(radar.backgroundMonitorCount || 0);
    const bgSuffix =
      bgCnt > 0 ? `（另有 ${bgCnt} 条后台其它窗口风控日志已隔离未触发改档）` : '';
    detailEl.textContent =
      (radar.detail || '监控宿主静默审查日志与相邻轮次云端账单残差') + bgSuffix;
  }

  const m = radar.metrics;
  const sonarList = Array.isArray(radar.triggeredMonitors) ? radar.triggeredMonitors : [];
  el('rmDeltaP').textContent = m && m.deltaP !== null ? `${fmtNum(m.deltaP, true)}t` : '首轮/待测';
  el('rmPrevResp').textContent =
    m && m.prevResponseTokens !== null ? `${fmtNum(m.prevResponseTokens)}t` : '—';
  el('rmThink').textContent = m ? `${fmtNum(m.thinkingTokens)}t` : '—';
  if (sonarList.length > 0) {
    el('rmResidual').textContent = `触发 (${sonarList[0].monitor})`;
  } else if (m && m.residual !== null) {
    el('rmResidual').textContent = `${fmtNum(m.residual, true)}t`;
  } else {
    el('rmResidual').textContent = '已豁免/无';
  }

  renderHistoryStrip(radar.history);

  const swAuto = el('swAutoMitigate');
  if (swAuto) {
    swAuto.checked = Boolean(state.autoMitigate ?? true);
  }

  const actionRow = el('radarMitigationBar');
  const actionText = el('radarMitigationText');
  const manualBtn = el('btnRadarManualMitigate');
  const mit = radar.mitigation;

  if (mit) {
    actionRow.hidden = false;
    if (mit.applied) {
      actionRow.dataset.applied = 'true';
      actionText.textContent = `\uD83D\uDEE1\uFE0F 自动对冲已介入：${mit.summary}`;
      manualBtn.hidden = true;
    } else {
      actionRow.dataset.applied = 'false';
      actionText.textContent = `${mit.exemptReason || '未自动改档'} · 可手动一键处理`;
      manualBtn.hidden = false;
      manualBtn.textContent = mit.manualLabel || '一键执行对冲';
    }
  } else {
    actionRow.hidden = true;
    manualBtn.hidden = true;
  }

  const keyBtn = el('btnToggleKeyDrawer');
  if (keyBtn) {
    keyBtn.textContent = formatTokenSourceBadge(radar.tokenSource, radarKey);
  }
  const keyStatusHint = el('radarKeyStatusHint');
  if (keyStatusHint) {
    keyStatusHint.textContent = radarKey.configured
      ? `已配置校准 Key (${radarKey.maskedHint})，单步缓存零重复请求`
      : '未配置 Key（默认使用本地估算；填免费 AI Studio Key 可将 +55 误差压至 ±5t）';
  }
  const clearBtn = el('btnClearRadarKey');
  if (clearBtn) {
    clearBtn.hidden = !radarKey.configured;
  }

  // 唯一收口渲染顶部回滚横幅（消除与 app.js 双处写 DOM 竞态）
  const alertBox = el('rollbackAlert');
  const alertHead = el('rollbackAlertHead');
  const alertBody = el('rollbackAlertBody');
  const urgentRollback = Boolean(radar.stickyRollbackAdvised || radar.rollbackAdvised);
  if (alertBox && alertHead && alertBody) {
    if (urgentRollback) {
      alertBox.hidden = false;
      alertBox.dataset.urgent = 'true';
      alertHead.textContent = `风控联动提醒 · ${radar.label}`;
      alertBody.textContent =
        '检测到本轮触发隐式审查或流式断尾：若聊天窗口上一楼已生成报错框或软道歉，请务必先手动删除/撤回上一楼再继续发消息（删除后本横幅自动消退）。';
    } else {
      alertBox.dataset.urgent = 'false';
      alertBox.hidden = state.profile === 'tech' && state.spacerMode === 0;
      alertHead.textContent = '报错回滚提醒';
      alertBody.textContent =
        '若某轮回复触发外审截断或报错，请先在聊天窗口删除或回滚报错那一轮消息，再切至 Spacer 2/1 或开启「文学隐喻」重试，避免拒答记录留在上下文惯性中。';
    }
  }
}

function bindRadarEvents({ apiCall, patchState, renderSnapshot, showToast }) {
  if (radarBound) return;
  radarBound = true;

  el('swAutoMitigate')?.addEventListener('change', (ev) => {
    void patchState(
      { autoMitigate: ev.target.checked },
      ev.target.checked ? '已开启剧情态自动对冲' : '已关闭自动对冲（仅亮灯提示）'
    );
  });

  const scanBtn = el('btnRadarScan');
  scanBtn?.addEventListener('click', async () => {
    if (scanBtn.disabled) return;
    scanBtn.disabled = true;
    try {
      const snap = await apiCall('/api/radar/scan', 'POST', {});
      renderSnapshot(snap);
      showToast(`雷达扫描完成：${snap.radar?.label || '已更新'}`);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      scanBtn.disabled = false;
    }
  });

  const manualBtn = el('btnRadarManualMitigate');
  manualBtn?.addEventListener('click', async () => {
    if (manualBtn.disabled) return;
    manualBtn.disabled = true;
    try {
      const snap = await apiCall('/api/radar/mitigate', 'POST');
      renderSnapshot(snap);
      showToast('已执行一键对冲配置切换');
    } catch (err) {
      showToast(err.message, true);
    } finally {
      manualBtn.disabled = false;
    }
  });

  el('btnToggleKeyDrawer')?.addEventListener('click', () => {
    const drawer = el('radarKeyDrawer');
    if (drawer) drawer.hidden = !drawer.hidden;
  });

  const saveKeyBtn = el('btnSaveRadarKey');
  saveKeyBtn?.addEventListener('click', async () => {
    if (saveKeyBtn.disabled) return;
    const input = el('inputRadarKey');
    const val = (input?.value || '').trim();
    if (!val) {
      showToast('请输入有效的 AI Studio API Key，或点击清除', true);
      return;
    }
    saveKeyBtn.disabled = true;
    try {
      const snap = await apiCall('/api/radar/key', 'POST', { apiKey: val });
      input.value = '';
      if (el('radarKeyDrawer')) el('radarKeyDrawer').hidden = true;
      renderSnapshot(snap);
      showToast(`校准 Key 已隔离保存 (${snap.radarKey?.maskedHint || ''})`);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      saveKeyBtn.disabled = false;
    }
  });

  const clearKeyBtn = el('btnClearRadarKey');
  clearKeyBtn?.addEventListener('click', async () => {
    if (clearKeyBtn.disabled) return;
    clearKeyBtn.disabled = true;
    try {
      const snap = await apiCall('/api/radar/key', 'POST', { apiKey: '' });
      if (el('inputRadarKey')) el('inputRadarKey').value = '';
      renderSnapshot(snap);
      showToast('已清除校准 Key，恢复纯本地分词估算');
    } catch (err) {
      showToast(err.message, true);
    } finally {
      clearKeyBtn.disabled = false;
    }
  });
}

window.__rpStudioRadarUi = {
  renderRadarSection,
  bindRadarEvents,
};
})();
