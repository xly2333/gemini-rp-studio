/**
 * 浏览器端轻量纯文本卡片视觉装饰器 (DOM Decorator v1 - 零 HTML 历史污染、零 React 卸载冲突)。
 *
 * 安全铁律：
 * 1. 严禁调用 insertBefore / appendChild / removeChild 包裹或删改聊天消息节点树（防止 React 卸载崩溃）；
 * 2. 仅向 head 注入单条 <style data-rp-decorator-style="true">，并对非保护块中匹配单行状态栏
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

  function classifyCardKind(rawText) {
    const t = String(rawText || '').trim();
    if (t.length < 5 || t.length > 245 || t.includes('\n')) return '';
    if (THOUGHT_LINE_RE.test(t)) return 'thought';
    if (HEADER_BAR_RE.test(t)) return 'header';
    return '';
  }

  function ensureStyleMounted() {
    if (!api.enabled || typeof doc.createElement !== 'function') return;
    const host = doc.head || doc.documentElement;
    if (!host) return;
    if (api.styleEl && api.styleEl.parentElement) return;
    const existing =
      typeof doc.querySelector === 'function'
        ? doc.querySelector(`style[${STYLE_ATTR}="true"]`)
        : null;
    if (existing) {
      api.styleEl = existing;
      return;
    }
    const style = doc.createElement('style');
    style.setAttribute(STYLE_ATTR, 'true');
    style.textContent = CSS_TEXT;
    host.appendChild(style);
    api.styleEl = style;
  }

  function removeStyleAndTags() {
    if (api.styleEl && typeof api.styleEl.remove === 'function') {
      try {
        api.styleEl.remove();
      } catch {}
    } else if (api.styleEl && api.styleEl.parentElement?.removeChild) {
      try {
        api.styleEl.parentElement.removeChild(api.styleEl);
      } catch {}
    }
    api.styleEl = null;

    const clearWalk = (node) => {
      if (!node || node.nodeType !== 1) return;
      if (typeof node.removeAttribute === 'function' && node.getAttribute?.(CARD_ATTR)) {
        node.removeAttribute(CARD_ATTR);
      }
      const kids = node.children || node.childNodes || [];
      for (let i = 0; i < kids.length; i += 1) {
        clearWalk(kids[i]);
      }
    };
    clearWalk(doc.body || doc.documentElement);
  }

  function inspectParagraph(pEl) {
    if (!api.enabled || !pEl || pEl.nodeType !== 1) return;
    const tag = pEl.tagName ? pEl.tagName.toUpperCase() : '';
    if (tag !== 'P') return;
    if (isProtectedNode(pEl)) return;
    // 若段落内包含代码块子元素则跳过装饰
    const kids = pEl.children || [];
    for (let i = 0; i < kids.length; i += 1) {
      const kt = kids[i].tagName ? kids[i].tagName.toUpperCase() : '';
      if (kt === 'CODE' || kt === 'PRE') return;
    }
    const kind = classifyCardKind(pEl.textContent || '');
    const prev = typeof pEl.getAttribute === 'function' ? pEl.getAttribute(CARD_ATTR) : null;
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
      let cur = root.parentElement;
      while (cur && cur.tagName?.toUpperCase() !== 'P') {
        cur = cur.parentElement;
      }
      if (cur) inspectParagraph(cur);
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

  if (typeof win.MutationObserver === 'function') {
    api.observer = new win.MutationObserver((mutations) => {
      if (!api.enabled) return;
      for (const m of mutations) {
        if (m.type === 'characterData') {
          scanSubtree(m.target);
        } else if (m.type === 'childList' && m.addedNodes) {
          for (const added of m.addedNodes) {
            if (added && added.nodeType === 1 && added.getAttribute?.(STYLE_ATTR) === 'true') {
              continue;
            }
            scanSubtree(added);
          }
          if (m.target && m.target.nodeType === 1 && m.target.tagName?.toUpperCase() === 'P') {
            inspectParagraph(m.target);
          }
        }
      }
    });
    api.observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  api.classifyCardKind = classifyCardKind;
  api.scanNow = () => {
    ensureStyleMounted();
    scanSubtree(doc.body || doc.documentElement);
  };
  api.update = (nextEnabled) => {
    api.enabled = Boolean(nextEnabled);
    if (api.enabled) {
      api.scanNow();
    } else {
      removeStyleAndTags();
    }
  };
  api.destroy = () => {
    api.enabled = false;
    if (api.observer) api.observer.disconnect();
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
