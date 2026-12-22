// Window manager: draggable, resizable, focusable app windows.
import { icon } from './icons.js';
import { h, mount, errorState, iconEl } from './ui.js';

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const MIN_WIDTH = 380;
const MIN_HEIGHT = 260;
const SNAP_TOP = 8;
const DOCK_RESERVE = 92;

export class CirrusWM {
  constructor({ layer, getAppModule, getAppMeta, contextFactory, onChange = () => {}, onActiveChange = () => {} }) {
    this.layer = layer;
    this.getAppModule = getAppModule;
    this.getAppMeta = getAppMeta;
    this.contextFactory = contextFactory;
    this.onChange = onChange;
    this.onActiveChange = onActiveChange;
    this.windows = [];
    this.seq = 0;
    this.z = 20;
    this.activeId = null;
    this._desktopHidden = null;

    this.api = {
      open: (appId, options) => this.open(appId, options),
      close: (winId) => this.closeWindow(winId),
      focus: (winId) => this.focus(winId),
      minimize: (winId) => this.minimize(winId),
      toggleMaximize: (winId) => this.toggleMaximize(winId),
      handleDockClick: (appId) => this.handleDockClick(appId),
      toggleShowDesktop: () => this.toggleShowDesktop(),
      windowsFor: (appId) => this.windows.filter((w) => w.appId === appId).map((w) => ({
        id: w.id, appId: w.appId, title: w.title, minimized: w.minimized, maximized: w.maximized, args: w.args,
      })),
      list: () => this.list(),
      isActive: (winId) => this.activeId === winId,
    };

    this._onResize = () => this.handleViewportResize();
    window.addEventListener('resize', this._onResize);
  }

  isMobile() {
    return window.innerWidth <= 760;
  }

  get(id) {
    return this.windows.find((w) => w.id === id) || null;
  }

  list() {
    return this.windows.map((w) => ({
      id: w.id, appId: w.appId, title: w.title, minimized: w.minimized, maximized: w.maximized, args: w.args,
    }));
  }

  getActiveWindow() {
    return this.activeId ? this.get(this.activeId) : null;
  }

  computeBounds(meta) {
    const rect = this.layer.getBoundingClientRect();
    const prefW = meta.size?.w || 880;
    const prefH = meta.size?.h || 600;
    const usableBottom = rect.height - DOCK_RESERVE;
    const maxW = Math.max(300, rect.width - 16);
    const maxH = Math.max(240, usableBottom - SNAP_TOP - 4);
    const w = Math.min(prefW, maxW);
    const h = Math.min(prefH, maxH);
    const cascade = (this.windows.length % 7) * 26;
    const x = clamp(Math.round((rect.width - w) / 2 + cascade - 36), 8, Math.max(8, rect.width - w - 8));
    const y = clamp(Math.round((usableBottom - h) / 2 + cascade - 20), SNAP_TOP, Math.max(SNAP_TOP, usableBottom - h - 4));
    return { x, y, w, h };
  }

  applyBounds(win) {
    const el = win.el;
    if (this.isMobile()) {
      el.style.left = '';
      el.style.top = '';
      el.style.width = '';
      el.style.height = '';
      return;
    }
    if (win.maximized) {
      el.classList.add('maximized');
      return;
    }
    el.classList.remove('maximized');
    const b = win.bounds;
    if (!b) return;
    el.style.left = `${b.x}px`;
    el.style.top = `${b.y}px`;
    el.style.width = `${b.w}px`;
    el.style.height = `${b.h}px`;
  }

  open(appId, options = {}) {
    const meta = this.getAppMeta(appId);
    const module = this.getAppModule(appId);
    if (!meta || !module) return null;
    const { args = {}, title = null } = options;

    if (!module.multi) {
      const existing = this.windows.find((w) => w.appId === appId);
      if (existing) {
        this.focus(existing.id);
        if (args && Object.keys(args).length && typeof existing.instance?.onArgs === 'function') {
          try { existing.instance.onArgs(args); } catch (error) { console.error(error); }
        }
        return existing.id;
      }
    }

    this.seq += 1;
    const id = `win-${this.seq}`;
    const winTitle = title || meta.name;
    const rect = this.layer.getBoundingClientRect();
    const bounds = this.isMobile() ? null : this.computeBounds(meta);

    const titleEl = h('span', { class: 'win-title-text' }, winTitle);
    const minBtn = h('button', {
      class: 'win-btn', type: 'button', 'aria-label': 'Minimize window', title: 'Minimize', html: icon('minus', 15),
      onClick: (event) => { event.stopPropagation(); this.minimize(id); },
    });
    const maxBtn = h('button', {
      class: 'win-btn', type: 'button', 'aria-label': 'Maximize window', title: 'Maximize', html: icon('maximize', 13),
      onClick: (event) => { event.stopPropagation(); this.toggleMaximize(id); },
    });
    const closeBtn = h('button', {
      class: 'win-btn win-close', type: 'button', 'aria-label': 'Close window', title: 'Close', html: icon('x', 15),
      onClick: (event) => { event.stopPropagation(); this.closeWindow(id); },
    });

    const titlebar = h('header', { class: 'win-titlebar' },
      h('div', { class: 'win-title' },
        h('span', { class: `app-tile app-tile-sm tone-${meta.tone || 'slate'}`, html: icon(meta.icon, 15) }),
        titleEl,
      ),
      h('div', { class: 'win-controls' }, minBtn, maxBtn, closeBtn),
    );
    const bodyEl = h('div', { class: 'win-body' });
    const winEl = h('section', {
      class: 'window entering', role: 'dialog', 'aria-label': winTitle, tabindex: '-1', dataset: { win: id, app: appId },
    }, titlebar, bodyEl);

    const resizeDirs = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
    for (const dir of resizeDirs) {
      const handle = h('div', { class: `resize-handle rh-${dir}`, dataset: { dir }, 'aria-hidden': 'true' });
      handle.addEventListener('pointerdown', (event) => this.startResize(event, id));
      winEl.append(handle);
    }

    const win = {
      id, appId, meta, title: winTitle, args, el: winEl, bodyEl, titleEl, minBtn, maxBtn,
      bounds, restoreBounds: null, minimized: false, maximized: false, instance: null, guard: null,
      closed: false,
    };

    winEl.addEventListener('pointerdown', () => { this.focus(id); }, true);
    titlebar.addEventListener('pointerdown', (event) => this.startDrag(event, id));
    titlebar.addEventListener('dblclick', (event) => {
      if (event.target.closest('button')) return;
      this.toggleMaximize(id);
    });

    this.windows.push(win);
    this.layer.append(winEl);
    this.applyBounds(win);
    window.requestAnimationFrame(() => winEl.classList.remove('entering'));
    this.focus(id);
    window.setTimeout(() => {
      if (win.focusTimer) return;
      const autofocus = bodyEl.querySelector('[data-autofocus]');
      if (autofocus && this.activeId === id && !autofocus.disabled) {
        try { autofocus.focus({ preventScroll: true }); } catch { /* noop */ }
      }
    }, 80);

    const base = {
      root: bodyEl,
      args,
      winId: id,
      appId,
      title: winTitle,
      setTitle: (nextTitle) => this.setTitle(id, nextTitle),
      close: () => this.closeWindow(id),
      setCloseGuard: (fn) => { win.guard = typeof fn === 'function' ? fn : null; },
      isActive: () => this.activeId === id && !document.hidden,
      wm: this.api,
    };
    const ctx = this.contextFactory ? this.contextFactory(base) : base;

    Promise.resolve()
      .then(() => module.mount(ctx))
      .then((instance) => {
        if (win.closed) {
          if (instance && typeof instance.destroy === 'function') {
            try { instance.destroy(); } catch { /* noop */ }
          }
          return;
        }
        win.instance = instance || null;
      })
      .catch((error) => {
        console.error(`Failed to open ${appId}`, error);
        if (!win.closed) {
          mount(bodyEl, errorState(error?.message || 'This app could not be opened.', () => {
            this.closeWindow(id, { force: true }).then(() => this.open(appId, options));
          }));
        }
      });

    void rect;
    return id;
  }

  setTitle(id, title) {
    const win = this.get(id);
    if (!win) return;
    win.title = String(title || win.meta.name);
    win.titleEl.textContent = win.title;
    win.el.setAttribute('aria-label', win.title);
    this.onChange();
  }

  focus(id) {
    const win = this.get(id);
    if (!win) return;
    if (win.minimized) {
      win.minimized = false;
      win.el.style.display = '';
    }
    this.activeId = id;
    this.z += 1;
    win.el.style.zIndex = String(this.z);
    for (const w of this.windows) w.el.classList.toggle('active', w.id === id);
    this._desktopHidden = null;
    this.onActiveChange(win);
    this.onChange();
  }

  minimize(id) {
    const win = this.get(id);
    if (!win) return;
    win.minimized = true;
    win.el.style.display = 'none';
    win.el.classList.remove('active');
    if (this.activeId === id) {
      const next = this.topVisible();
      this.activeId = next ? next.id : null;
      if (next) {
        this.z += 1;
        next.el.style.zIndex = String(this.z);
        next.el.classList.add('active');
      }
      this.onActiveChange(next);
    }
    this.onChange();
  }

  topVisible() {
    return this.windows.filter((w) => !w.minimized).sort((a, b) => Number(b.el.style.zIndex || 0) - Number(a.el.style.zIndex || 0))[0] || null;
  }

  toggleMaximize(id) {
    const win = this.get(id);
    if (!win) return;
    if (this.isMobile()) return;
    win.maximized = !win.maximized;
    win.el.classList.toggle('maximized', win.maximized);
    win.maxBtn.innerHTML = icon(win.maximized ? 'restore' : 'maximize', 13);
    win.maxBtn.setAttribute('aria-label', win.maximized ? 'Restore window' : 'Maximize window');
    win.maxBtn.title = win.maximized ? 'Restore' : 'Maximize';
    this.applyBounds(win);
    this.focus(id);
  }

  async closeWindow(id, { force = false } = {}) {
    const win = this.get(id);
    if (!win || win.closed) return;
    if (!force && typeof win.guard === 'function') {
      let allowed = false;
      try { allowed = await win.guard(); } catch { allowed = false; }
      if (!allowed || win.closed) return;
    }
    win.closed = true;
    if (win.instance && typeof win.instance.destroy === 'function') {
      try { win.instance.destroy(); } catch (error) { console.error(error); }
    }
    win.el.remove();
    this.windows = this.windows.filter((w) => w.id !== id);
    if (this.activeId === id) {
      const next = this.topVisible();
      this.activeId = next ? next.id : null;
      if (next) {
        this.z += 1;
        next.el.style.zIndex = String(this.z);
        next.el.classList.add('active');
      }
      this.onActiveChange(next);
    }
    this.onChange();
  }

  async closeForApp(appId) {
    const ids = this.windows.filter((w) => w.appId === appId).map((w) => w.id);
    for (const id of ids) await this.closeWindow(id, { force: true });
  }

  handleDockClick(appId) {
    const wins = this.windows.filter((w) => w.appId === appId);
    if (!wins.length) return this.open(appId) ? 'opened' : 'missing';
    const visible = wins.filter((w) => !w.minimized);
    if (!visible.length) {
      this.focus(wins[wins.length - 1].id);
      return 'restored';
    }
    if (visible.length === 1 && this.activeId === visible[0].id) {
      this.minimize(visible[0].id);
      return 'minimized';
    }
    let target = visible[visible.length - 1];
    const index = visible.findIndex((w) => w.id === this.activeId);
    if (index >= 0) target = visible[(index + 1) % visible.length];
    this.focus(target.id);
    return 'focused';
  }

  toggleShowDesktop() {
    const visible = this.windows.filter((w) => !w.minimized);
    if (visible.length) {
      this._desktopHidden = visible.map((w) => w.id);
      for (const w of visible) this.minimize(w.id);
      return true;
    }
    if (this._desktopHidden?.length) {
      const restoreIds = this._desktopHidden;
      this._desktopHidden = null;
      for (const id of restoreIds) this.focus(id);
    }
    return false;
  }

  startDrag(event, id) {
    if (this.isMobile() || event.button !== 0 || event.target.closest('button')) return;
    const win = this.get(id);
    if (!win || win.maximized || !win.bounds) return;
    event.preventDefault();
    this.focus(id);
    const rect = this.layer.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const start = { ...win.bounds };
    win.el.classList.add('dragging');
    this.layer.classList.add('is-dragging');
    document.body.classList.add('dragging-window');

    const onMove = (moveEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      const nx = clamp(start.x + dx, 8, Math.max(8, rect.width - start.w - 8));
      const ny = clamp(start.y + dy, SNAP_TOP, Math.max(SNAP_TOP, rect.height - 56));
      win.bounds.x = nx;
      win.bounds.y = ny;
      win.el.style.left = `${nx}px`;
      win.el.style.top = `${ny}px`;
    };
    const finish = (endEvent) => {
      if (endEvent && endEvent.pointerId !== undefined && endEvent.pointerId !== event.pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      win.el.classList.remove('dragging');
      this.layer.classList.remove('is-dragging');
      document.body.classList.remove('dragging-window');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  startResize(event, id) {
    if (this.isMobile() || event.button !== 0) return;
    const win = this.get(id);
    if (!win || win.maximized || !win.bounds) return;
    event.preventDefault();
    event.stopPropagation();
    this.focus(id);
    const dir = event.currentTarget.dataset.dir || 'se';
    const rect = this.layer.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;
    const start = { ...win.bounds };
    const startRight = start.x + start.w;
    const startBottom = start.y + start.h;
    const minW = Math.min(MIN_WIDTH, Math.max(300, rect.width - 16));
    const minH = Math.min(MIN_HEIGHT, Math.max(220, rect.height - 100));
    win.el.classList.add('resizing');
    this.layer.classList.add('is-dragging');
    document.body.classList.add('dragging-window');

    const onMove = (moveEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      let { x, y, w, h } = start;
      if (dir.includes('e')) w = clamp(startRight + dx, minW, rect.width - start.x - 8) - start.x;
      if (dir.includes('s')) h = clamp(startBottom + dy, minH, rect.height - start.y - 8) - start.y;
      if (dir.includes('w')) {
        const nx = clamp(start.x + dx, 8, startRight - minW);
        w = startRight - nx;
        x = nx;
      }
      if (dir.includes('n')) {
        const ny = clamp(start.y + dy, SNAP_TOP, startBottom - minH);
        h = startBottom - ny;
        y = ny;
      }
      win.bounds = { x, y, w, h };
      win.el.style.left = `${x}px`;
      win.el.style.top = `${y}px`;
      win.el.style.width = `${w}px`;
      win.el.style.height = `${h}px`;
    };
    const finish = (endEvent) => {
      if (endEvent && endEvent.pointerId !== undefined && endEvent.pointerId !== event.pointerId) return;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      win.el.classList.remove('resizing');
      this.layer.classList.remove('is-dragging');
      document.body.classList.remove('dragging-window');
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  handleViewportResize() {
    if (this.isMobile()) return;
    const rect = this.layer.getBoundingClientRect();
    for (const win of this.windows) {
      if (!win.bounds || win.maximized) continue;
      const w = Math.min(win.bounds.w, Math.max(300, rect.width - 16));
      const h = Math.min(win.bounds.h, Math.max(240, rect.height - 16));
      const x = clamp(win.bounds.x, 8, Math.max(8, rect.width - w - 8));
      const y = clamp(win.bounds.y, SNAP_TOP, Math.max(SNAP_TOP, rect.height - h - 8));
      win.bounds = { x, y, w, h };
      this.applyBounds(win);
    }
  }

  destroy() {
    window.removeEventListener('resize', this._onResize);
    for (const win of [...this.windows]) {
      try { win.instance?.destroy?.(); } catch { /* noop */ }
      win.el.remove();
    }
    this.windows = [];
    this.activeId = null;
  }
}

export default CirrusWM;
