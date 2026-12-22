// Shared UI helpers: safe DOM building, dialogs, toasts, menus, formatting.
import { icon, brandMark } from './icons.js';
import { contentUrl } from './api.js';

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function appendChildren(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === true) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

const PROP_KEYS = new Set([
  'value', 'checked', 'disabled', 'selected', 'readOnly', 'tabIndex', 'hidden',
  'multiple', 'spellcheck', 'autofocus', 'indeterminate', 'open',
]);

// Build an element. Strings become text nodes, so untrusted text is safe by default.
// `html` is reserved for trusted markup only (icons, sanitized markdown).
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props && typeof props === 'object') {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class') {
        el.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : String(value);
      } else if (key === 'dataset') {
        Object.assign(el.dataset, value);
      } else if (key === 'style' && typeof value === 'string') {
        el.style.cssText = value;
      } else if (key === 'html') {
        el.innerHTML = value;
      } else if (key === 'ref' && typeof value === 'function') {
        value(el);
      } else if (key.startsWith('on') && typeof value === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (PROP_KEYS.has(key)) {
        try { el[key] = value; } catch { el.setAttribute(key, value === true ? '' : value); }
      } else if (value === true) {
        el.setAttribute(key, '');
      } else {
        el.setAttribute(key, String(value));
      }
    }
  }
  appendChildren(el, children);
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function mount(el, ...children) {
  clear(el);
  appendChildren(el, children);
  return el;
}

export function iconEl(name, size = 20, className = '') {
  const tpl = document.createElement('template');
  tpl.innerHTML = icon(name, size, className);
  return tpl.content.firstElementChild;
}

export function brandEl(size = 30, className = '') {
  const tpl = document.createElement('template');
  tpl.innerHTML = brandMark(size, className);
  return tpl.content.firstElementChild;
}

let uidCounter = 0;
export function uid(prefix = 'u') {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter.toString(36)}`;
}

// ---------- Event bus ----------
const busTarget = new EventTarget();
export function emit(name, detail) {
  busTarget.dispatchEvent(new CustomEvent(name, { detail }));
}
export function on(name, handler) {
  const wrapped = (event) => handler(event.detail);
  busTarget.addEventListener(name, wrapped);
  return () => busTarget.removeEventListener(name, wrapped);
}

// ---------- Formatting ----------
export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unit]}`;
}

export function formatClock(date, clock24 = false) {
  const d = date instanceof Date ? date : new Date(date);
  return new Intl.DateTimeFormat(undefined, {
    hour: clock24 ? '2-digit' : 'numeric',
    minute: '2-digit',
    hour12: !clock24,
    hourCycle: clock24 ? 'h23' : 'h12',
  }).format(d);
}

export function formatLongDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(d);
}

export function formatFileDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) {
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `Today, ${hh}:${mm}`;
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }),
  }).format(d);
}

export function formatDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d);
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// ---------- Paths ----------
export function joinPath(...parts) {
  const joined = parts.filter((part) => part !== null && part !== undefined && part !== '').join('/').replace(/\/+/g, '/');
  const prefixed = joined.startsWith('/') ? joined : `/${joined}`;
  return prefixed.length > 1 ? prefixed.replace(/\/+$/, '') : prefixed;
}

export function dirname(path) {
  if (!path || path === '/') return '/';
  const index = path.lastIndexOf('/');
  return index <= 0 ? '/' : path.slice(0, index);
}

export function basename(path) {
  if (!path || path === '/') return '/';
  return path.slice(path.lastIndexOf('/') + 1);
}

export function normalizePath(input, base = '/') {
  let raw = String(input ?? '').trim();
  if (!raw) return base;
  if (!raw.startsWith('/')) raw = joinPath(base, raw);
  const parts = [];
  for (const segment of raw.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') { parts.pop(); continue; }
    parts.push(segment);
  }
  return `/${parts.join('/')}`;
}

export function validateEntryName(name) {
  const value = String(name ?? '').trim();
  if (!value) return 'Enter a name.';
  if (value === '.' || value === '..') return 'That name is reserved.';
  if (value.length > 255) return 'Keep the name under 255 characters.';
  if (/[/\\]/.test(value)) return 'Names cannot contain slashes.';
  if (/[\u0000-\u001f\u007f]/.test(value)) return 'Names cannot contain control characters.';
  return null;
}

// ---------- File types ----------
const KINDS = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico'],
  audio: ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus'],
  video: ['mp4', 'webm', 'mov', 'mkv', 'ogv'],
  pdf: ['pdf'],
  text: ['txt', 'md', 'markdown', 'rtf', 'log', 'csv', 'tsv'],
  code: ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'json', 'html', 'htm', 'css', 'scss', 'less', 'py', 'rb', 'go', 'rs', 'java', 'c', 'h', 'cpp', 'hpp', 'sh', 'bash', 'zsh', 'yml', 'yaml', 'xml', 'toml', 'ini', 'sql', 'graphql', 'vue', 'svelte'],
  archive: ['zip', 'tar', 'gz', 'tgz', '7z', 'rar'],
};
const EXT_KIND = {};
for (const [kind, exts] of Object.entries(KINDS)) for (const ext of exts) EXT_KIND[ext] = kind;

export const TEXT_KINDS = new Set(['text', 'code']);

export function extOf(name) {
  const base = basename(name);
  const index = base.lastIndexOf('.');
  return index > 0 ? base.slice(index + 1).toLowerCase() : '';
}

export function kindFromName(name, type = 'file') {
  if (type === 'folder') return 'folder';
  return EXT_KIND[extOf(name)] || 'other';
}

export function kindForEntry(entry) {
  return entry.kind || kindFromName(entry.name, entry.type);
}

const VISUALS = {
  folder: { icon: 'folder', tone: 'amber' },
  image: { icon: 'image', tone: 'sky' },
  audio: { icon: 'music', tone: 'rose' },
  video: { icon: 'film', tone: 'indigo' },
  pdf: { icon: 'pdf', tone: 'coral' },
  text: { icon: 'file-text', tone: 'mint' },
  code: { icon: 'file-code', tone: 'blue' },
  archive: { icon: 'file-archive', tone: 'gold' },
  other: { icon: 'file', tone: 'slate' },
};

export function visualFor(kind) {
  return VISUALS[kind] || VISUALS.other;
}

export function iconForKind(kind) {
  return visualFor(kind).icon;
}

export function fileVisual(entry) {
  return visualFor(kindForEntry(entry));
}

export function isTextEntry(entry) {
  return TEXT_KINDS.has(kindForEntry(entry));
}

export function downloadPath(path) {
  const link = document.createElement('a');
  link.href = contentUrl(path, false);
  link.download = basename(path);
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
}

// ---------- Markdown (escaped first, then a small, safe subset) ----------
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inlineMarkdown(text) {
  const codes = [];
  let out = text.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000C${codes.length - 1}\u0000`;
  });
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, url) => {
    const safe = /^(https?:\/\/|mailto:)/i.test(url);
    if (!safe) return label;
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/(^|[^_])_([^_]+)_/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/\u0000C(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
  return out;
}

export function renderMarkdown(source) {
  const escaped = escapeHtml(String(source ?? '').replace(/\r\n?/g, '\n'));
  const lines = escaped.split('\n');
  const html = [];
  let i = 0;
  const listRe = /^(\s*)([-*+]|\d+\.)\s+(.*)$/;

  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line.trim())) {
      const lang = line.trim().slice(3).trim().replace(/[^a-zA-Z0-9_-]/g, '');
      const code = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i].trim())) { code.push(lines[i]); i += 1; }
      i += 1;
      html.push(`<pre><code${lang ? ` class="lang-${lang}"` : ''}>${code.join('\n')}</code></pre>`);
      continue;
    }
    if (!line.trim()) { i += 1; continue; }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      html.push(`<h${level}>${inlineMarkdown(heading[2].replace(/\s+#+\s*$/, ''))}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^\s*(([-*_]\s*){3,})$/.test(line)) { html.push('<hr>'); i += 1; continue; }
    if (/^\s*&gt;\s?/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*&gt;\s?/, ''));
        i += 1;
      }
      html.push(`<blockquote><p>${quote.map(inlineMarkdown).join('<br>')}</p></blockquote>`);
      continue;
    }
    const listMatch = line.match(listRe);
    if (listMatch) {
      const ordered = /\d+\./.test(listMatch[2]);
      const tag = ordered ? 'ol' : 'ul';
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(listRe);
        if (!m || (/\d+\./.test(m[2])) !== ordered) break;
        items.push(`<li>${inlineMarkdown(m[3])}</li>`);
        i += 1;
      }
      html.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6})\s/.test(lines[i]) && !/^```/.test(lines[i].trim()) && !/^\s*(([-*_]\s*){3,})$/.test(lines[i]) && !/^\s*&gt;\s?/.test(lines[i]) && !listRe.test(lines[i])) {
      para.push(lines[i]);
      i += 1;
    }
    html.push(`<p>${para.map(inlineMarkdown).join('<br>')}</p>`);
  }
  return html.join('\n');
}

// ---------- Toasts ----------
export function toast(message, type = 'info', options = {}) {
  let container = document.getElementById('toasts');
  if (!container) {
    container = h('div', { id: 'toasts', 'aria-live': 'polite' });
    document.body.append(container);
  }
  const icons = { info: 'info', success: 'check-circle', error: 'alert-circle', warning: 'alert-triangle' };
  const timeout = options.timeout ?? (type === 'error' ? 6500 : 4200);
  const el = h('div', { class: `toast toast-${type}`, role: type === 'error' ? 'alert' : 'status' },
    h('span', { class: 'toast-icon', html: icon(icons[type] || 'info', 19) }),
    h('div', { class: 'toast-copy' },
      options.title ? h('strong', {}, options.title) : null,
      h('span', { class: 'toast-message' }, String(message ?? '')),
    ),
    h('button', {
      class: 'toast-close', type: 'button', 'aria-label': 'Dismiss notification',
      html: icon('x', 15),
      onClick: () => dismiss(),
    }),
  );
  let gone = false;
  let timer = null;
  function dismiss() {
    if (gone) return;
    gone = true;
    if (timer) clearTimeout(timer);
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 220);
  }
  container.append(el);
  while (container.children.length > 4) container.firstElementChild.remove();
  if (timeout > 0) timer = setTimeout(dismiss, timeout);
  return { close: dismiss, el };
}

// ---------- Modal dialogs ----------
const modalStack = [];

function getOverlayRoot() {
  return document.getElementById('overlays') || document.body;
}

export function showModal({
  title = '', iconName = '', content = null, actions = [], size = 'sm', dismissible = true,
  className = '', onClose = null, labelledBy = '',
}) {
  const root = getOverlayRoot();
  const previousFocus = document.activeElement;
  const titleId = title ? uid('modal-title') : '';
  let closed = false;

  const backdrop = h('div', { class: 'modal-backdrop' });
  const body = h('div', { class: 'modal-body' }, content instanceof Node ? content : String(content ?? ''));
  const box = h('div', {
    class: ['modal', `modal-${size}`, className].filter(Boolean).join(' '),
    role: 'dialog', 'aria-modal': 'true',
    ...(titleId ? { 'aria-labelledby': titleId } : {}),
    ...(labelledBy ? { 'aria-label': labelledBy } : {}),
    tabindex: '-1',
  });

  if (title) {
    box.append(h('header', { class: 'modal-head' },
      h('div', { class: 'modal-title-wrap' },
        iconName ? h('span', { class: 'modal-title-ico', html: icon(iconName, 19) }) : null,
        h('h2', { class: 'modal-title', id: titleId }, title),
      ),
      h('button', {
        class: 'icon-btn modal-x', type: 'button', 'aria-label': 'Close dialog', html: icon('x', 18),
        onClick: () => { if (dismissible) close(null); },
      }),
    ));
  }
  box.append(body);
  if (actions.length) {
    const foot = h('footer', { class: 'modal-foot' });
    for (const action of actions) {
      const btn = h('button', {
        class: `btn btn-${action.variant || 'secondary'}${action.className ? ` ${action.className}` : ''}`,
        type: action.type || 'button',
        disabled: !!action.disabled,
        html: `${action.icon ? icon(action.icon, 17) : ''}<span>${escapeHtml(action.label)}</span>`,
        onClick: async (event) => {
          if (action.onClick) {
            const result = await action.onClick({ close, event, button: btn });
            if (result === false) return;
          }
          close(action.value !== undefined ? action.value : null);
        },
      });
      foot.append(btn);
    }
    box.append(foot);
  }

  const entry = { close };
  function onKeydown(event) {
    if (modalStack[modalStack.length - 1] !== entry) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (dismissible) close(null);
      return;
    }
    if (event.key === 'Tab') {
      const focusables = $$('button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])', box)
        .filter((el) => el.offsetParent !== null);
      if (!focusables.length) { event.preventDefault(); box.focus(); return; }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === box)) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    }
  }

  function close(result = null) {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeydown, true);
    const index = modalStack.indexOf(entry);
    if (index >= 0) modalStack.splice(index, 1);
    backdrop.classList.add('leaving');
    window.setTimeout(() => backdrop.remove(), 170);
    if (onClose) onClose(result);
    if (previousFocus && typeof previousFocus.focus === 'function' && document.contains(previousFocus)) {
      window.setTimeout(() => { try { previousFocus.focus({ preventScroll: true }); } catch { /* noop */ } }, 0);
    }
  }

  entry.close = close;
  modalStack.push(entry);
  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop && dismissible) close(null);
  });
  document.addEventListener('keydown', onKeydown, true);
  backdrop.append(box);
  root.append(backdrop);

  window.setTimeout(() => {
    const preferred = $$('[data-autofocus]', box)[0]
      || $$('input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled])', box).find((el) => el.offsetParent !== null)
      || $$('.modal-foot .btn-primary, .modal-foot .btn-danger', box)[0]
      || $$('button:not([disabled])', box).find((el) => el.offsetParent !== null)
      || box;
    try { preferred.focus({ preventScroll: true }); } catch { /* noop */ }
  }, 30);

  return { close, el: box, body, backdrop };
}

export function confirmDialog({
  title = 'Are you sure?', message = '', confirmText = 'Confirm', cancelText = 'Cancel',
  danger = false, iconName = '', size = 'sm',
} = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const content = h('div', { class: 'confirm-copy' },
      typeof message === 'string' ? h('p', {}, message) : message,
    );
    showModal({
      title, iconName, content, size,
      onClose: (result) => { if (!answered) { answered = true; resolve(result === true); } },
      actions: [
        { label: cancelText, variant: 'ghost', value: false },
        { label: confirmText, variant: danger ? 'danger' : 'primary', value: true, className: 'confirm-primary' },
      ],
    });
  });
}

export function promptDialog({
  title = 'Name', message = '', label = 'Name', value = '', placeholder = '',
  confirmText = 'Save', validate = null, hint = '', selectBase = false, inputMode = 'text',
} = {}) {
  return new Promise((resolve) => {
    let answered = false;
    const input = h('input', {
      class: 'input', type: 'text', value, placeholder, autocomplete: 'off', spellcheck: false,
      'aria-label': label, 'data-autofocus': '', inputmode: inputMode, maxlength: 255,
    });
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const form = h('form', { class: 'modal-form', novalidate: true },
      message ? h('p', { class: 'modal-lead' }, message) : null,
      h('label', { class: 'field' },
        h('span', { class: 'field-label' }, label),
        input,
        hint ? h('span', { class: 'field-hint' }, hint) : null,
      ),
      error,
    );
    let modal = null;
    function submit() {
      const raw = input.value.trim();
      const problem = validate ? validate(raw) : (raw ? null : 'Enter a value.');
      if (problem) {
        error.textContent = problem;
        error.hidden = false;
        input.focus();
        return false;
      }
      answered = true;
      modal.close(raw);
      return true;
    }
    form.addEventListener('submit', (event) => { event.preventDefault(); submit(); });
    input.addEventListener('input', () => { error.hidden = true; });
    modal = showModal({
      title, iconName: 'pencil', content: form,
      onClose: (result) => { if (!answered) { answered = true; resolve(null); } else resolve(result); },
      actions: [
        { label: 'Cancel', variant: 'ghost', onClick: ({ close }) => { close(null); return false; } },
        { label: confirmText, variant: 'primary', onClick: () => { submit(); return false; } },
      ],
    });
    window.setTimeout(() => {
      input.focus();
      const dot = input.value.lastIndexOf('.');
      if (selectBase && dot > 0) input.setSelectionRange(0, dot);
      else input.select();
    }, 50);
  });
}

// ---------- Context menu ----------
let activeMenu = null;

export function closeContextMenus() {
  if (activeMenu) { activeMenu(); activeMenu = null; }
}

export function showContextMenu(x, y, items = []) {
  closeContextMenus();
  const root = getOverlayRoot();
  const menu = h('div', { class: 'context-menu', role: 'menu', tabindex: '-1' });
  for (const item of items) {
    if (!item) continue;
    if (item.separator) { menu.append(h('div', { class: 'ctx-sep', role: 'separator' })); continue; }
    const button = h('button', {
      class: `ctx-item${item.danger ? ' danger' : ''}`, type: 'button', role: 'menuitem',
      disabled: !!item.disabled,
      onClick: () => { closeContextMenus(); item.action?.(); },
    },
      item.icon ? h('span', { class: 'ctx-ico', html: icon(item.icon, 16) }) : h('span', { class: 'ctx-ico' }),
      h('span', { class: 'ctx-label' }, item.label),
      item.shortcut ? h('span', { class: 'ctx-kbd' }, item.shortcut) : null,
    );
    menu.append(button);
  }
  if (!menu.children.length) return;
  root.append(menu);
  const rect = menu.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(8, Math.min(x, vw - rect.width - 8));
  const top = Math.max(8, Math.min(y, vh - rect.height - 8));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  function onPointerDown(event) {
    if (!menu.contains(event.target)) closeContextMenus();
  }
  function onKeydown(event) {
    if (event.key === 'Escape') { event.preventDefault(); closeContextMenus(); return; }
    const buttons = $$('.ctx-item:not([disabled])', menu);
    if (!buttons.length) return;
    const current = buttons.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') { event.preventDefault(); buttons[(current + 1) % buttons.length].focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); buttons[(current - 1 + buttons.length) % buttons.length].focus(); }
    else if (event.key === 'Home') { event.preventDefault(); buttons[0].focus(); }
    else if (event.key === 'End') { event.preventDefault(); buttons[buttons.length - 1].focus(); }
  }
  const onWinChange = () => closeContextMenus();
  activeMenu = () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('keydown', onKeydown, true);
    window.removeEventListener('resize', onWinChange);
    window.removeEventListener('blur', onWinChange);
    menu.remove();
  };
  window.setTimeout(() => {
    if (!activeMenu) return;
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeydown, true);
    window.addEventListener('resize', onWinChange);
    window.addEventListener('blur', onWinChange);
    const first = menu.querySelector('.ctx-item:not([disabled])');
    if (first) first.focus({ preventScroll: true });
  }, 0);
  return menu;
}

export function openMenuForButton(button, items, options = {}) {
  const rect = button.getBoundingClientRect();
  const menu = showContextMenu(rect.left, rect.bottom + 6, items);
  if (menu) menu.classList.add('ctx-anchored');
  return menu;
}

// ---------- Small shared pieces ----------
export function emptyState({ iconName = 'sparkles', title, text, action = null, compact = false }) {
  return h('div', { class: `empty-state${compact ? ' compact' : ''}` },
    h('div', { class: 'empty-icon', html: icon(iconName, compact ? 24 : 30) }),
    h('h3', { class: 'empty-title' }, title),
    text ? h('p', { class: 'empty-text' }, text) : null,
    action ? h('button', {
      class: 'btn btn-secondary', type: 'button', onClick: action.onClick,
      html: `${action.icon ? icon(action.icon, 16) : ''}<span>${escapeHtml(action.label)}</span>`,
    }) : null,
  );
}

export function loader(label = 'Loading') {
  return h('div', { class: 'loader', role: 'status', 'aria-label': label },
    h('span', { class: 'spinner' }),
    h('span', { class: 'loader-text' }, label),
  );
}

export function errorState(message, onRetry = null) {
  return h('div', { class: 'empty-state error-state', role: 'alert' },
    h('div', { class: 'empty-icon', html: icon('alert-triangle', 28) }),
    h('h3', { class: 'empty-title' }, 'Something went wrong'),
    h('p', { class: 'empty-text' }, message || 'Please try again.'),
    onRetry ? h('button', { class: 'btn btn-secondary', type: 'button', onClick: onRetry, html: `${icon('refresh', 16)}<span>Try again</span>` }) : null,
  );
}

export function debounce(fn, wait = 200) {
  let timer = null;
  const wrapped = (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; fn(...args); }, wait);
  };
  wrapped.cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  return wrapped;
}

export function trapScrollNone(on) {
  document.documentElement.classList.toggle('no-scroll', !!on);
}

export function setBusy(button, busy, busyLabel = 'Working…') {
  if (!button) return;
  if (busy) {
    if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.innerHTML = `<span class="spinner spinner-sm"></span><span>${escapeHtml(busyLabel)}</span>`;
  } else {
    button.disabled = false;
    button.removeAttribute('aria-busy');
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}
