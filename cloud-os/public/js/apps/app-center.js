import { api } from '../api.js';
import {
  h, mount, clear, iconEl, toast, confirmDialog, emit, loader, errorState, emptyState, setBusy, escapeHtml,
} from '../ui.js';
import { VISIBLE_APPS, CORE_APPS, OPTIONAL_APPS } from './catalog.js';

const FILTERS = [
  { id: 'all', label: 'All apps' },
  { id: 'core', label: 'Built in' },
  { id: 'optional', label: 'Optional' },
  { id: 'installed', label: 'Installed' },
];

export const appCenterApp = {
  name: 'App Center',
  multi: false,

  async mount(ctx) {
    const state = { installed: new Set(ctx.getInstalledApps?.() || []), filter: 'all', loading: true, error: null, busy: null, destroyed: false };

    const root = h('div', { class: 'app store-app' });
    mount(ctx.root, root);

    let gridEl = null;
    let chipsEl = null;
    let countEl = null;

    function filteredApps() {
      return VISIBLE_APPS.filter((app) => {
        if (state.filter === 'core') return app.core;
        if (state.filter === 'optional') return app.optional;
        if (state.filter === 'installed') return app.core || state.installed.has(app.id);
        return true;
      });
    }

    function updateInstalled(installedList) {
      state.installed = new Set(installedList || []);
    }

    function openApp(app) {
      if (app.optional && !state.installed.has(app.id)) {
        toast(`Install ${app.name} first to open it.`, 'info');
        return;
      }
      ctx.openApp(app.id);
    }

    function renderChips() {
      if (!chipsEl) return;
      clear(chipsEl);
      for (const filter of FILTERS) {
        const count = filter.id === 'all' ? VISIBLE_APPS.length
          : filter.id === 'core' ? CORE_APPS.length
            : filter.id === 'optional' ? OPTIONAL_APPS.length
              : CORE_APPS.length + OPTIONAL_APPS.filter((app) => state.installed.has(app.id)).length;
        chipsEl.append(h('button', {
          class: `chip${state.filter === filter.id ? ' active' : ''}`, type: 'button', 'aria-pressed': String(state.filter === filter.id),
          onClick: () => { state.filter = filter.id; renderChips(); renderGrid(); },
        }, filter.label, h('span', { class: 'chip-count' }, String(count))));
      }
    }

    function renderGrid() {
      if (!gridEl) return;
      clear(gridEl);
      const apps = filteredApps();
      if (countEl) countEl.textContent = `${apps.length} app${apps.length === 1 ? '' : 's'}`;
      if (!apps.length) {
        gridEl.append(emptyState({
          iconName: 'app-center', title: 'Nothing here yet',
          text: state.filter === 'installed' ? 'Install an optional app and it will show up here.' : 'Try a different filter.',
        }));
        return;
      }
      for (const app of apps) {
        const installed = app.core || state.installed.has(app.id);
        const busy = state.busy === app.id;
        let actions;
        if (app.core) {
          actions = h('div', { class: 'store-actions' },
            h('button', {
              class: 'btn btn-secondary btn-compact', type: 'button', onClick: () => openApp(app),
              html: `${iconEl('external-link', 16).outerHTML}<span>Open</span>`,
            }),
          );
        } else if (installed) {
          actions = h('div', { class: 'store-actions' },
            h('button', {
              class: 'btn btn-primary btn-compact', type: 'button', onClick: () => openApp(app),
              html: `${iconEl('external-link', 16).outerHTML}<span>Open</span>`,
            }),
            h('button', {
              class: 'btn btn-ghost btn-compact', type: 'button', disabled: busy,
              html: `${iconEl('trash', 15).outerHTML}<span>Uninstall</span>`,
              onClick: () => uninstall(app),
            }),
          );
        } else {
          actions = h('div', { class: 'store-actions' },
            h('button', {
              class: 'btn btn-primary btn-compact', type: 'button', disabled: busy,
              html: `${iconEl('plus', 16).outerHTML}<span>${busy ? 'Installing…' : 'Install'}</span>`,
              onClick: () => install(app),
            }),
          );
        }
        const card = h('article', { class: `store-card${installed ? ' installed' : ''}`, dataset: { app: app.id } },
          h('div', { class: 'store-card-top' },
            h('span', { class: `app-tile app-tile-lg tone-${app.tone}`, html: iconEl(app.icon, 26).outerHTML }),
            h('div', { class: 'store-card-title' },
              h('div', { class: 'store-name-row' },
                h('h3', { class: 'store-name' }, app.name),
                app.core
                  ? h('span', { class: 'badge badge-core' }, 'Built in')
                  : h('span', { class: `badge ${installed ? 'badge-installed' : 'badge-optional'}` }, installed ? 'Installed' : 'Optional'),
              ),
              h('p', { class: 'store-tagline' }, app.tagline),
            ),
          ),
          h('p', { class: 'store-desc' }, app.description),
          h('div', { class: 'store-card-foot' }, actions),
        );
        gridEl.append(card);
      }
    }

    async function install(app) {
      if (state.busy) return;
      state.busy = app.id;
      renderGrid();
      try {
        const data = await api.apps.install(app.id);
        updateInstalled(data.installed);
        emit('apps:changed', { installed: data.installed });
        toast(`${app.name} installed. It is now on your dock and in the launcher.`, 'success');
      } catch (error) {
        toast(error.message || `${app.name} could not be installed.`, 'error');
      } finally {
        state.busy = null;
        if (!state.destroyed) { renderChips(); renderGrid(); }
      }
    }

    async function uninstall(app) {
      if (state.busy) return;
      const ok = await confirmDialog({
        title: `Uninstall ${app.name}?`, message: `${app.name} will leave your dock and launcher. Any open ${app.name} windows will close. You can install it again at any time.`,
        confirmText: 'Uninstall', danger: true, iconName: 'trash',
      });
      if (!ok) return;
      state.busy = app.id;
      renderGrid();
      try {
        const data = await api.apps.uninstall(app.id);
        updateInstalled(data.installed);
        emit('apps:changed', { installed: data.installed });
        toast(`${app.name} uninstalled.`, 'success');
      } catch (error) {
        toast(error.message || `${app.name} could not be uninstalled.`, 'error');
      } finally {
        state.busy = null;
        if (!state.destroyed) { renderChips(); renderGrid(); }
      }
    }

    function build(data) {
      updateInstalled(data.installed);
      clear(root);
      const hero = h('div', { class: 'store-hero' },
        h('div', { class: 'store-hero-copy' },
          h('span', { class: 'eyebrow' }, 'APP CENTER'),
          h('h2', { class: 'store-hero-title' }, 'Make it ', h('em', {}, 'yours.')),
          h('p', { class: 'store-hero-text' }, 'Add focused tools to your desktop. Installed apps stay with your account and appear in every browser you sign in from.'),
        ),
        h('div', { class: 'store-hero-art', 'aria-hidden': 'true' },
          h('span', { class: 'store-orb orb-a' }),
          h('span', { class: 'store-orb orb-b' }),
          ...OPTIONAL_APPS.map((app) => h('span', { class: `store-float app-tile app-tile-lg tone-${app.tone}`, html: iconEl(app.icon, 26).outerHTML })),
        ),
      );
      chipsEl = h('div', { class: 'store-chips', role: 'group', 'aria-label': 'Filter apps' });
      countEl = h('span', { class: 'store-count' });
      const head = h('div', { class: 'store-list-head' }, chipsEl, countEl);
      gridEl = h('div', { class: 'store-grid' });
      const inner = h('div', { class: 'store-inner' }, hero, head, gridEl);
      root.append(h('div', { class: 'store-scroll' }, inner));
      renderChips();
      renderGrid();
    }

    try {
      const data = await api.apps.get();
      if (state.destroyed) return;
      state.loading = false;
      build(data);
    } catch (error) {
      state.loading = false;
      mount(root, errorState(error.message || 'The App Center could not be loaded.', async () => {
        mount(root, loader('Opening App Center…'));
        try { build(await api.apps.get()); } catch (err) { mount(root, errorState(err.message || 'Still unavailable.', () => {})); }
      }));
    }

    return {
      destroy() { state.destroyed = true; },
    };
  },
};

export default appCenterApp;
