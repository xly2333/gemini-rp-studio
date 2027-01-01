/**
 * 浏览器端轻量纯文本卡片视觉装饰器 (DOM Decorator v1 - 零 HTML 历史污染、零 React 卸载冲突)。
 *
 * 安全铁律：
 * 1. 严禁调用 insertBefore / appendChild / removeChild 包裹或删改聊天消息节点树（防止 React 卸载崩溃）；
 * 2. 仅向 head 注入单条 <style data-rp-decorator-style="true">，并对非保护块中匹配单行叙事状态栏
 *    `[日期 | 时间 | 地点 | 天气 °C]` 或 `[💭 角色: 潜台词]` 的独立 <p> 打上 `data-rp-card` 属性；
 * 3. 函数闭包完全自包含（不引用外部模块常量），可安全序列化发往 CDP Runtime.evaluate。
 */

export const DOM_DECORATOR_VERSION = 1;

export function installDomDecoratorInWindow(win, initialEnabled = true) {
  const DECORATOR_VERSION = 1;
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

  if (win.__rpStudioDecorator) {
    if (
      win.__rpStudioDecorator.version === DECORATOR_VERSION &&
      typeof win.__rpStudioDecorator.update === 'function'
    ) {
      win.__rpStudioDecorator.update(initialEnabled);
      return {
        status: 'updated',
        version: DECORATOR_VERSION,
        enabled: win.__rpStudioDecorator.enabled,
      };
    }
    if (typeof win.__rpStudioDecorator.destroy === 'function') {
      try {
        win.__rpStudioDecorator.destroy();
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

  const HEADER_BAR_RE = /^\[[^\[\]\n|]{2,64}(?:\|[^\[\]\n|]{2,80}){2,5}\]$/u;
  const HEADER_SIGNAL_RE =
    /(?:\d{1,2}:\d{2}|°\s*[CF]|℃|\d{4}[-/.年]\d{1,2}|\d{1,2}月\d{1,2}[日号]|Day\s*\d+|第\s*[一二三四五六七八九十百千\d]+\s*[天日夜]|晴|多云|阴天|小雨|中雨|大雨|暴雨|细雨|阵雨|落雪|大雪|微风|寒风|薄雾|浓雾|凌晨|黎明|清晨|上午|正午|午后|傍晚|黄昏|入夜|深夜|午夜|\b(?:clear|cloudy|overcast|rain|rainy|snow|fog|mist|windy|dawn|dusk|morning|noon|afternoon|evening|night|midnight)\b)/i;
  const THOUGHT_LINE_RE = /^\[(?:\uD83D\uDCAD)\s*[^\[\]\n]{2,220}\]$/u;
  const STYLE_ATTR = 'data-rp-decorator-style';
  const CARD_ATTR = 'data-rp-card';

  const CSS_TEXT = [
    'p[data-rp-card="header"] {',
    '  display: inline-flex;',
    '  align-items: center;',
    '  padding: 3px 11px;',
    '  margin: 2px 0 6px 0;',
    '  border-radius: 999px;',
    '  font-size: 0.84em;',
    '  font-family: ui-monospace, "Cascadia Mono", Consolas, monospace;',
    '  letter-spacing: 0.01em;',
    '  background: color-mix(in srgb, currentColor 7%, transparent);',
    '  border: 1px solid color-mix(in srgb, currentColor 16%, transparent);',
    '  opacity: 0.9;',
    '}',
    'p[data-rp-card="thought"] {',
    '  padding: 6px 11px;',
    '  margin: 6px 0 4px 0;',
    '  border-radius: 7px;',
    '  border-left: 3px solid #818cf8;',
    '  background: color-mix(in srgb, #6366f1 9%, transparent);',
    '  font-size: 0.91em;',
    '  font-style: italic;',
    '  opacity: 0.92;',
    '}',
  ].join('\n');

  const api = {
    version: DECORATOR_VERSION,
    enabled: Boolean(initialEnabled),
    observer: null,
    observing: false,
    styleEl: null,
  };

  function isProtectedNode(node) {
    if (!node) return true;
    let cur = node.nodeType === 1 ? node : node.parentElement;
    if (!cur) return true;
    while (cur) {
      const tag = cur.tagName ? cur.tagName.toUpperCase() : '';
      if (SKIP_TAGS.has(tag)) return true;
      if (cur.isContentEditable === true) return true;
      if (typeof cur.getAttribute === 'function') {
        const ce = cur.getAttribute('contenteditable');
        if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
        if (cur.getAttribute('data-rp-raw') === 'true') return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function hasProtectedCodeDescendant(el) {
    if (!el || el.nodeType !== 1) return false;
    if (typeof el.querySelector === 'function') {
      try {
        if (el.querySelector('code, pre, kbd, samp, textarea, input')) return true;
      } catch {}
    }
    const kids = el.children || el.childNodes || [];
    for (let i = 0; i < kids.length; i += 1) {
      const c = kids[i];
      if (!c || c.nodeType !== 1) continue;
      const kt = c.tagName ? c.tagName.toUpperCase() : '';
      if (kt === 'CODE' || kt === 'PRE' || kt === 'KBD' || kt === 'SAMP') return true;
      if (hasProtectedCodeDescendant(c)) return true;
    }
    return false;
  }

  function findAncestorParagraph(node) {
    let cur = node && node.nodeType === 1 ? node : node?.parentElement;
    while (cur) {
      if (cur.tagName && cur.tagName.toUpperCase() === 'P') return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  function classifyCardKind(rawText) {
    const t = String(rawText || '').trim();
    if (t.length < 5 || t.length > 245 || t.includes('\n')) return '';
    if (THOUGHT_LINE_RE.test(t)) return 'thought';
    if (HEADER_BAR_RE.test(t) && HEADER_SIGNAL_RE.test(t)) return 'header';
    return '';
  }

  function ensureStyleMounted() {
    if (!api.enabled || typeof doc.createElement !== 'function') return;
    const host = doc.head || doc.documentElement;
    if (!host) return;
    if (api.styleEl && api.styleEl.parentElement) {
      if (api.styleEl.textContent !== CSS_TEXT) {
        api.styleEl.textContent = CSS_TEXT;
      }
      return;
    }
    const existing =
      typeof doc.querySelector === 'function'
        ? doc.querySelector(`style[${STYLE_ATTR}="true"]`)
        : null;
    if (existing) {
      if (existing.textContent !== CSS_TEXT) {
        existing.textContent = CSS_TEXT;
      }
      api.styleEl = existing;
      return;
    }
    const style = doc.createElement('style');
    style.setAttribute(STYLE_ATTR, 'true');
    style.textContent = CSS_TEXT;
    host.appendChild(style);
    api.styleEl = style;
  }

  function removeOneStyleEl(el) {
    if (!el) return;
    if (typeof el.remove === 'function') {
      try {
        el.remove();
      } catch {}
    } else if (el.parentElement?.removeChild) {
      try {
        el.parentElement.removeChild(el);
      } catch {}
    }
  }

  function removeStyleAndTags() {
    removeOneStyleEl(api.styleEl);
    api.styleEl = null;

    if (typeof doc.querySelectorAll === 'function') {
      try {
        const leftover = doc.querySelectorAll(`style[${STYLE_ATTR}="true"]`);
        for (let i = 0; i < leftover.length; i += 1) {
          removeOneStyleEl(leftover[i]);
        }
      } catch {}
    }

    const clearWalk = (node) => {
      if (!node || node.nodeType !== 1) return;
      if (
        node.tagName?.toUpperCase() === 'STYLE' &&
        node.getAttribute?.(STYLE_ATTR) === 'true'
      ) {
        removeOneStyleEl(node);
        return;
      }
      if (typeof node.removeAttribute === 'function' && node.getAttribute?.(CARD_ATTR)) {
        node.removeAttribute(CARD_ATTR);
      }
      const kids = node.children || node.childNodes || [];
      for (let i = 0; i < kids.length; i += 1) {
        clearWalk(kids[i]);
      }
    };
    clearWalk(doc.head);
    clearWalk(doc.body || doc.documentElement);
  }

  function inspectParagraph(pEl) {
    if (!api.enabled || !pEl || pEl.nodeType !== 1) return;
    const tag = pEl.tagName ? pEl.tagName.toUpperCase() : '';
    if (tag !== 'P') return;
    const prev = typeof pEl.getAttribute === 'function' ? pEl.getAttribute(CARD_ATTR) : null;
    if (isProtectedNode(pEl) || hasProtectedCodeDescendant(pEl)) {
      if (prev && typeof pEl.removeAttribute === 'function') {
        pEl.removeAttribute(CARD_ATTR);
      }
      return;
    }
    const kind = classifyCardKind(pEl.textContent || '');
    if (kind) {
      if (prev !== kind && typeof pEl.setAttribute === 'function') {
        pEl.setAttribute(CARD_ATTR, kind);
      }
    } else if (prev && typeof pEl.removeAttribute === 'function') {
      pEl.removeAttribute(CARD_ATTR);
    }
  }

  function scanSubtree(root) {
    if (!api.enabled || !root) return;
    if (root.nodeType === 3) {
      const p = findAncestorParagraph(root);
      if (p) inspectParagraph(p);
      return;
    }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) {
      if (isProtectedNode(root)) return;
      if (root.tagName?.toUpperCase() === 'P') {
        inspectParagraph(root);
        return;
      }
    }
    const children = root.children || root.childNodes || [];
    for (let i = 0; i < children.length; i += 1) {
      scanSubtree(children[i]);
    }
  }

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
      for (const m of mutations) {
        if (m.type === 'characterData') {
          scanSubtree(m.target);
        } else if (m.type === 'childList') {
          if (m.addedNodes) {
            for (const added of m.addedNodes) {
              if (added && added.nodeType === 1 && added.getAttribute?.(STYLE_ATTR) === 'true') {
                continue;
              }
              scanSubtree(added);
            }
          }
          const ancestorP = findAncestorParagraph(m.target);
          if (ancestorP) {
            inspectParagraph(ancestorP);
          }
        }
      }
    });
    if (api.enabled) {
      startObserving();
    }
  }

  api.classifyCardKind = classifyCardKind;
  api.scanNow = () => {
    ensureStyleMounted();
    scanSubtree(doc.body || doc.documentElement);
  };
  api.update = (nextEnabled) => {
    api.enabled = Boolean(nextEnabled);
    if (api.enabled) {
      startObserving();
      api.scanNow();
    } else {
      stopObserving();
      removeStyleAndTags();
    }
  };
  api.destroy = () => {
    api.enabled = false;
    stopObserving();
    removeStyleAndTags();
    delete win.__rpStudioDecorator;
  };

  win.__rpStudioDecorator = api;
  if (api.enabled) {
    api.scanNow();
  }
  return {
    status: 'installed',
    version: DECORATOR_VERSION,
    enabled: api.enabled,
  };
}

export function buildClientDecoratorScript(enabled = true) {
  return `(${installDomDecoratorInWindow.toString()})(globalThis, ${Boolean(enabled)});`;
}
