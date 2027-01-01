/**
 * 浏览器端幂等 DOM 隐身清洗与干净复制引擎 (v3 - 跨 SPAN 实时清洗、块级保换行复制与按需断监听)。
 *
 * 背景：Antigravity 2.43.1 流式输出中文段落时，前端 Stagger 组件会用 Intl.Segmenter("word")
 * 将标点逐字符拆成独立 <span>@</span><span>@</span>，待整段流式结束 settled 后才合并回单文本节点。
 * 本引擎在同一块级容器的连续行内文本流 (Inline Run) 上执行跨节点区间剥离，仅修改 TextNode.nodeValue，
 * 不增删任何 React 持有的 <span> 元素，做到流式逐字零延迟隐藏且绝不破坏 React 虚拟 DOM 卸载。
 */

export const DOM_CLEANER_VERSION = 3;

export function installDomCleanerInWindow(
  win,
  initialDelimiter = '@@',
  initialEnabled = true,
  extraDelimiters = []
) {
  const CLEANER_VERSION = 3;
  const doc = win && win.document;
  if (!doc || !doc.documentElement) {
    return { status: 'no_document' };
  }
  if (
    doc.documentElement.dataset?.rpStudioPanel === 'true' ||
    doc.title === 'RP Studio'
  ) {
    return { skipped: 'self_panel' };
  }

  function escapeRe(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function normalizeDelims(primary, extras) {
    const base = String(primary || '@@').trim() || '@@';
    const list = [base];
    if (Array.isArray(extras)) {
      for (const item of extras) {
        const s = String(item || '').trim();
        if (s && !list.includes(s)) list.push(s);
      }
    }
    list.sort((a, b) => b.length - a.length);
    return { primary: base, list };
  }

  function buildRegexes(delimList) {
    const body = delimList.map(escapeRe).join('|');
    return {
      matchRe: new RegExp(`[ \\t]*(?:${body})[ \\t]*`, 'g'),
      quickRe: new RegExp(`(?:${body})`),
    };
  }

  if (win.__rpStudioCleaner) {
    if (
      win.__rpStudioCleaner.version === CLEANER_VERSION &&
      typeof win.__rpStudioCleaner.update === 'function'
    ) {
      win.__rpStudioCleaner.update(initialDelimiter, initialEnabled, extraDelimiters);
      return {
        status: 'updated',
        version: CLEANER_VERSION,
        enabled: win.__rpStudioCleaner.enabled,
        delimiter: win.__rpStudioCleaner.delimiter,
        delimiters: win.__rpStudioCleaner.delimiters,
      };
    }
    if (typeof win.__rpStudioCleaner.destroy === 'function') {
      try {
        win.__rpStudioCleaner.destroy();
      } catch {}
    }
  }

  const SKIP_TAGS = new Set([
    'PRE',
    'CODE',
    'KBD',
    'SAMP',
    'TEXTAREA',
    'INPUT',
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
  ]);

  const BLOCK_BOUNDARY_TAGS = new Set([
    'ADDRESS',
    'ARTICLE',
    'ASIDE',
    'BLOCKQUOTE',
    'BR',
    'CAPTION',
    'DD',
    'DETAILS',
    'DIALOG',
    'DIV',
    'DL',
    'DT',
    'FIELDSET',
    'FIGCAPTION',
    'FIGURE',
    'FOOTER',
    'FORM',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'HEADER',
    'HGROUP',
    'HR',
    'LI',
    'MAIN',
    'NAV',
    'OL',
    'P',
    'PRE',
    'SECTION',
    'SUMMARY',
    'TABLE',
    'TBODY',
    'TD',
    'TFOOT',
    'TH',
    'THEAD',
    'TR',
    'UL',
  ]);

  const DOUBLE_BREAK_BLOCKS = new Set([
    'P',
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'BLOCKQUOTE',
    'PRE',
    'HR',
  ]);

  const initDelims = normalizeDelims(initialDelimiter, extraDelimiters);
  const initRe = buildRegexes(initDelims.list);

  const api = {
    version: CLEANER_VERSION,
    delimiter: initDelims.primary,
    delimiters: initDelims.list,
    enabled: Boolean(initialEnabled),
    regex: initRe.matchRe,
    quickRe: initRe.quickRe,
    observer: null,
    observing: false,
  };

  function isSelfProtectedElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName ? el.tagName.toUpperCase() : '';
    if (SKIP_TAGS.has(tag)) return true;
    if (el.isContentEditable === true) return true;
    if (typeof el.getAttribute === 'function') {
      const ce = el.getAttribute('contenteditable');
      if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
      if (el.getAttribute('data-rp-raw') === 'true') return true;
    }
    return false;
  }

  function isProtectedNode(node) {
    if (!node) return true;
    let cur = node.nodeType === 1 ? node : node.parentElement;
    if (!cur) return true;
    while (cur) {
      if (isSelfProtectedElement(cur)) return true;
      if (cur.parentElement) {
        cur = cur.parentElement;
      } else {
        const root = typeof cur.getRootNode === 'function' ? cur.getRootNode() : null;
        cur = root && root.host ? root.host : null;
      }
    }
    return false;
  }

  function findInlineBlockRoot(node) {
    if (!node) return null;
    let cur = node.nodeType === 1 ? node : node.parentElement;
    if (!cur) return null;
    let lastValid = cur;
    while (cur) {
      if (isSelfProtectedElement(cur)) return null;
      const tag = cur.tagName ? cur.tagName.toUpperCase() : '';
      if (BLOCK_BOUNDARY_TAGS.has(tag)) {
        return isProtectedNode(cur) ? null : cur;
      }
      lastValid = cur;
      cur = cur.parentElement;
    }
    return isProtectedNode(lastValid) ? null : lastValid;
  }

  function cleanInlineRun(textNodes) {
    if (!api.enabled || textNodes.length === 0) return false;
    if (textNodes.length === 1) {
      const single = textNodes[0];
      const raw = single.nodeValue || '';
      if (!raw || !api.quickRe.test(raw)) return false;
      api.regex.lastIndex = 0;
      const cleaned = raw.replace(api.regex, '');
      if (cleaned !== raw) {
        single.nodeValue = cleaned;
        return true;
      }
      return false;
    }

    let fullText = '';
    const segments = [];
    for (let i = 0; i < textNodes.length; i += 1) {
      const n = textNodes[i];
      const val = n.nodeValue || '';
      if (!val) continue;
      const start = fullText.length;
      fullText += val;
      segments.push({ node: n, start, end: fullText.length, text: val });
    }
    if (!fullText || !api.quickRe.test(fullText)) return false;

    api.regex.lastIndex = 0;
    const removals = [];
    let match;
    while ((match = api.regex.exec(fullText)) !== null) {
      if (match[0].length === 0) {
        api.regex.lastIndex += 1;
        continue;
      }
      removals.push([match.index, match.index + match[0].length]);
    }
    if (removals.length === 0) return false;

    let mutated = false;
    let remIdx = 0;
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      while (remIdx < removals.length && removals[remIdx][1] <= seg.start) {
        remIdx += 1;
      }
      if (remIdx >= removals.length || removals[remIdx][0] >= seg.end) {
        continue;
      }
      if (removals[remIdx][0] <= seg.start && removals[remIdx][1] >= seg.end) {
        if (seg.text !== '') {
          seg.node.nodeValue = '';
          mutated = true;
        }
        continue;
      }
      let out = '';
      let cursor = seg.start;
      let k = remIdx;
      while (k < removals.length && removals[k][0] < seg.end) {
        const rStart = removals[k][0];
        const rEnd = removals[k][1];
        if (rStart > cursor) {
          out += seg.text.slice(cursor - seg.start, rStart - seg.start);
        }
        if (rEnd > cursor) {
          cursor = Math.min(seg.end, rEnd);
        }
        k += 1;
      }
      if (cursor < seg.end) {
        out += seg.text.slice(cursor - seg.start);
      }
      if (out !== seg.text) {
        seg.node.nodeValue = out;
        mutated = true;
      }
    }
    return mutated;
  }

  function scanSubtree(root) {
    if (!api.enabled || !root) return false;
    if (root.nodeType === 3) {
      const block = findInlineBlockRoot(root);
      if (block) {
        return scanSubtree(block);
      }
      if (!isProtectedNode(root)) {
        return cleanInlineRun([root]);
      }
      return false;
    }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return false;
    if (root.nodeType === 1 && isProtectedNode(root)) return false;

    let anyMutated = false;
    let currentRun = [];
    const flush = () => {
      if (currentRun.length > 0) {
        if (cleanInlineRun(currentRun)) anyMutated = true;
        currentRun = [];
      }
    };

    const visit = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        if (node.nodeValue) {
          currentRun.push(node);
        }
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
      if (node.nodeType === 1) {
        if (isSelfProtectedElement(node)) {
          flush();
          return;
        }
        const tag = node.tagName ? node.tagName.toUpperCase() : '';
        const isBlock = BLOCK_BOUNDARY_TAGS.has(tag);
        if (isBlock) flush();
        const children = node.childNodes;
        if (children) {
          for (let i = 0; i < children.length; i += 1) {
            visit(children[i]);
          }
        }
        if (isBlock) flush();
        return;
      }
      const children = node.childNodes;
      if (children) {
        for (let i = 0; i < children.length; i += 1) {
          visit(children[i]);
        }
      }
    };

    visit(root);
    flush();
    return anyMutated;
  }

  function serializePlainPreservingBlocks(root) {
    let out = '';
    const ensureBreak = (count) => {
      if (!out) return;
      let trailing = 0;
      for (let i = out.length - 1; i >= 0 && out[i] === '\n'; i -= 1) {
        trailing += 1;
      }
      if (trailing < count) {
        out += '\n'.repeat(count - trailing);
      }
    };

    const walk = (node, isTopWrapper) => {
      if (!node) return;
      if (node.nodeType === 3) {
        out += node.nodeValue || '';
        return;
      }
      if (node.nodeType !== 1 && node.nodeType !== 11) return;
      const tag = node.nodeType === 1 && node.tagName ? node.tagName.toUpperCase() : '';
      if (tag === 'BR') {
        out += '\n';
        return;
      }
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') {
        return;
      }
      const isBlock = !isTopWrapper && BLOCK_BOUNDARY_TAGS.has(tag);
      const breakCount = DOUBLE_BREAK_BLOCKS.has(tag) ? 2 : 1;
      if (isBlock) ensureBreak(breakCount);
      const children = node.childNodes;
      if (children) {
        for (let i = 0; i < children.length; i += 1) {
          walk(children[i], false);
        }
      }
      if (isBlock) ensureBreak(breakCount);
    };

    walk(root, true);
    return out.replace(/\n+$/, '');
  }

  function cleanCopyPayload(rawText, contextNode = null) {
    if (!api.enabled || typeof rawText !== 'string') return rawText;
    if (contextNode && isProtectedNode(contextNode)) return rawText;
    if (!api.quickRe.test(rawText)) return rawText;
    api.regex.lastIndex = 0;
    return rawText.replace(api.regex, '');
  }

  function onCopy(ev) {
    if (!api.enabled) return;
    const active = doc.activeElement;
    if (active) {
      const activeTag = active.tagName ? active.tagName.toUpperCase() : '';
      if (
        activeTag === 'TEXTAREA' ||
        activeTag === 'INPUT' ||
        active.isContentEditable === true ||
        (active.nodeType === 1 && isProtectedNode(active))
      ) {
        return;
      }
    }
    const composedFirst =
      typeof ev.composedPath === 'function' ? ev.composedPath()[0] : null;
    if (composedFirst && composedFirst.nodeType === 1 && isProtectedNode(composedFirst)) {
      return;
    }
    if (ev.target && ev.target.nodeType === 1 && isProtectedNode(ev.target)) {
      return;
    }
    const sel = typeof win.getSelection === 'function' ? win.getSelection() : null;
    if (!sel || sel.isCollapsed) return;
    if (
      sel.anchorNode &&
      sel.focusNode &&
      isProtectedNode(sel.anchorNode) &&
      isProtectedNode(sel.focusNode)
    ) {
      return;
    }
    const selectedText = sel.toString();
    if (!selectedText || !api.quickRe.test(selectedText)) return;
    if (ev.clipboardData && typeof ev.clipboardData.setData === 'function') {
      let cleanedPlain = '';
      let cleanedHtml = '';
      let handledDom = false;
      if (
        typeof sel.rangeCount === 'number' &&
        sel.rangeCount > 0 &&
        typeof sel.getRangeAt === 'function' &&
        typeof doc.createElement === 'function'
      ) {
        try {
          const box = doc.createElement('div');
          let beforeTotalText = '';
          for (let i = 0; i < sel.rangeCount; i += 1) {
            const frag = sel.getRangeAt(i).cloneContents();
            if (frag) {
              beforeTotalText += frag.textContent || '';
              box.appendChild(frag);
            }
          }
          const mutated = scanSubtree(box);
          const afterTotalText = box.textContent || '';
          handledDom = true;
          if (!mutated && beforeTotalText === afterTotalText) {
            return;
          }
          cleanedHtml = typeof box.innerHTML === 'string' ? box.innerHTML : '';
          cleanedPlain = serializePlainPreservingBlocks(box);
        } catch {}
      }
      if (!handledDom) {
        api.regex.lastIndex = 0;
        cleanedPlain = selectedText.replace(api.regex, '');
      }
      if (!cleanedPlain && cleanedPlain !== '') return;
      ev.clipboardData.setData('text/plain', cleanedPlain);
      if (cleanedHtml) {
        try {
          ev.clipboardData.setData('text/html', cleanedHtml);
        } catch {}
      }
      ev.preventDefault();
    }
  }

  doc.addEventListener('copy', onCopy, true);

  function startObserving() {
    if (!api.observer || api.observing || !doc.documentElement) return;
    api.observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    api.observing = true;
  }

  function stopObserving() {
    if (!api.observer || !api.observing) return;
    api.observer.disconnect();
    api.observing = false;
  }

  if (typeof win.MutationObserver === 'function') {
    api.observer = new win.MutationObserver((mutations) => {
      if (!api.enabled) return;
      const roots = new Set();
      for (const m of mutations) {
        if (m.type === 'characterData') {
          const r = findInlineBlockRoot(m.target);
          if (r) roots.add(r);
        } else if (m.type === 'childList' && m.addedNodes && m.addedNodes.length > 0) {
          let needParentBlock = false;
          for (const added of m.addedNodes) {
            if (!added) continue;
            if (added.nodeType === 3) {
              needParentBlock = true;
            } else if (added.nodeType === 1) {
              if (isSelfProtectedElement(added)) continue;
              const tag = added.tagName ? added.tagName.toUpperCase() : '';
              if (BLOCK_BOUNDARY_TAGS.has(tag)) {
                if (!isProtectedNode(added)) roots.add(added);
              } else {
                needParentBlock = true;
              }
            }
          }
          if (needParentBlock) {
            const r = findInlineBlockRoot(m.target);
            if (r) roots.add(r);
          }
        }
      }
      for (const r of roots) {
        if (r && r.isConnected !== false) {
          scanSubtree(r);
        }
      }
    });
    if (api.enabled) {
      startObserving();
    }
  }

  api.scanNow = () => scanSubtree(doc.body || doc.documentElement);
  api.cleanCopyPayload = cleanCopyPayload;
  api.isProtectedNode = isProtectedNode;
  api.update = (nextDelimiter, nextEnabled, nextExtraDelimiters = []) => {
    const norm = normalizeDelims(nextDelimiter, nextExtraDelimiters);
    const res = buildRegexes(norm.list);
    api.delimiter = norm.primary;
    api.delimiters = norm.list;
    api.enabled = Boolean(nextEnabled);
    api.regex = res.matchRe;
    api.quickRe = res.quickRe;
    if (api.enabled) {
      startObserving();
      api.scanNow();
    } else {
      stopObserving();
    }
  };
  api.destroy = () => {
    api.enabled = false;
    stopObserving();
    doc.removeEventListener('copy', onCopy, true);
    delete win.__rpStudioCleaner;
  };

  win.__rpStudioCleaner = api;
  if (api.enabled) {
    api.scanNow();
  }
  return {
    status: 'installed',
    version: CLEANER_VERSION,
    enabled: api.enabled,
    delimiter: api.delimiter,
    delimiters: api.delimiters,
  };
}
