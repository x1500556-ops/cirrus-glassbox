import { api } from './api.js';
import {
  h, clear, iconEl, brandEl, formatBytes, dirname, fileVisual, kindForEntry, escapeHtml,
} from './ui.js';
import { VISIBLE_APPS } from './apps/catalog.js';

function greeting() {
  const hour = new Date().getHours();
  if (hour < 5) return 'Still up';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function createLauncher({
  desktopEl, getUser, getPrefs, getInstalled, openApp, openFile, openAppCenter, signOut, openSearch,
}) {
  let isOpen = false;
  let query = '';
  let recents = null;
  let storage = null;
  let activeIndex = 0;
  let loadToken = 0;

  const backdrop = h('div', { class: 'launcher-backdrop', hidden: true });
  const panel = h('div', { class: 'launcher-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'App launcher' });

  const userRow = h('div', { class: 'launcher-user' });
  const bodyEl = h('div', { class: 'launcher-body' });
  const footEl = h('div', { class: 'launcher-foot' });
  const searchInput = h('input', {
    class: 'launcher-search-input', type: 'text', placeholder: 'Search apps and recent files…', autocomplete: 'off',
    spellcheck: false, 'aria-label': 'Search apps and recent files',
  });

  panel.append(
    userRow,
    h('div', { class: 'launcher-search' },
      h('span', { class: 'launcher-search-ico', html: iconEl('search', 18).outerHTML }),
      searchInput,
      h('kbd', { class: 'launcher-esc' }, 'Esc'),
    ),
    bodyEl,
    footEl,
  );
  backdrop.append(panel);
  desktopEl.append(backdrop);

  function renderUser() {
    const user = getUser();
    if (!user) return;
    const prefs = getPrefs();
    const displayName = (prefs.profileName || user.username || 'C').trim();
    const initial = (displayName.charAt(0) || 'C').toUpperCase();
    clear(userRow);
    userRow.append(
      h('span', { class: 'launcher-avatar' }, initial),
      h('div', { class: 'launcher-user-copy' },
        h('span', { class: 'launcher-hello' }, `${greeting()}, ${displayName.split(/\s+/)[0]}`),
        h('span', { class: 'launcher-username' }, `@${user.username}`),
      ),
      h('span', { class: 'launcher-brand', html: `${brandEl(18).outerHTML}<span>Cirrus</span>` }),
      h('button', {
        class: 'icon-btn launcher-lock', type: 'button', title: 'Lock & sign out', 'aria-label': 'Lock and sign out',
        html: iconEl('lock', 17).outerHTML, onClick: () => { close(); signOut(); },
      }),
    );
  }

  function installedApps() {
    const installed = new Set(getInstalled());
    return VISIBLE_APPS.filter((app) => installed.has(app.id));
  }

  function recentRow(entry) {
    const visual = fileVisual(entry);
    return h('button', {
      class: 'launcher-recent launcher-item', type: 'button', dataset: { launcherItem: '' },
      onClick: () => {
        close();
        if (entry.type === 'folder') openApp('files', { path: entry.path });
        else openFile(entry.path, entry);
      },
    },
      h('span', { class: `file-tile tone-${visual.tone}`, html: iconEl(visual.icon, 17).outerHTML }),
      h('span', { class: 'launcher-recent-copy' },
        h('span', { class: 'launcher-recent-name' }, entry.name),
        h('span', { class: 'launcher-recent-path' }, dirname(entry.path) === '/' ? 'All files' : dirname(entry.path)),
      ),
    );
  }

  function renderBody() {
    clear(bodyEl);
    const q = query.toLowerCase();
    const apps = installedApps().filter((app) => !q || `${app.name} ${app.tagline} ${app.description}`.toLowerCase().includes(q));
    const files = (recents || []).filter((entry) => !q || `${entry.name} ${entry.path}`.toLowerCase().includes(q)).slice(0, q ? 6 : 5);

    if (q && !apps.length && !files.length && recents !== null) {
      bodyEl.append(h('div', { class: 'launcher-empty' },
        h('span', { class: 'launcher-empty-ico', html: iconEl('search', 22).outerHTML }),
        h('p', { class: 'launcher-empty-title' }, `No quick matches for “${query}”`),
        h('p', { class: 'launcher-empty-text' }, 'Search inside your files and folders with Spotlight.'),
        h('button', {
          class: 'btn btn-secondary btn-compact', type: 'button',
          html: `${iconEl('search', 15).outerHTML}<span>Search all files</span>`,
          onClick: () => { const text = query; close(); openSearch?.(text); },
        }),
      ));
      updateActive();
      return;
    }

    if (apps.length) {
      bodyEl.append(h('div', { class: 'launcher-section-title' }, q ? 'Applications' : 'Applications'));
      const grid = h('div', { class: 'launcher-apps' });
      for (const app of apps) {
        grid.append(h('button', {
          class: 'launcher-app launcher-item', type: 'button', title: app.tagline, dataset: { launcherItem: '' },
          onClick: () => { close(); openApp(app.id); },
        },
          h('span', { class: `app-tile app-tile-lg tone-${app.tone}`, html: iconEl(app.icon, 25).outerHTML }),
          h('span', { class: 'launcher-app-name' }, app.name),
        ));
      }
      bodyEl.append(grid);
    }

    if (!q || files.length) {
      bodyEl.append(h('div', { class: 'launcher-section-title' }, 'Recent files'));
      if (recents === null) {
        bodyEl.append(h('div', { class: 'launcher-note' }, h('span', { class: 'spinner spinner-sm' }), 'Gathering recent files…'));
      } else if (!files.length) {
        bodyEl.append(h('div', { class: 'launcher-note' }, 'Nothing here yet. Files you edit or upload will appear for quick access.'));
      } else {
        const list = h('div', { class: 'launcher-recents' });
        for (const entry of files) list.append(recentRow(entry));
        bodyEl.append(list);
      }
    }
    updateActive();
  }

  function renderFoot() {
    clear(footEl);
    let storageText = 'Cloud storage';
    if (storage) {
      const used = formatBytes(storage.used || 0);
      const free = storage.available ? `${formatBytes(storage.available)} free` : '';
      storageText = `${used} used${free ? ` · ${free}` : ''}`;
    }
    footEl.append(
      h('span', { class: 'launcher-storage', html: `${iconEl('hard-drive', 15).outerHTML}<span>${escapeHtml(storageText)}</span>` }),
      h('button', {
        class: 'launcher-store-btn', type: 'button',
        html: `${iconEl('app-center', 16).outerHTML}<span>App Center</span>`,
        onClick: () => { close(); openAppCenter(); },
      }),
    );
  }

  function items() {
    return Array.from(bodyEl.querySelectorAll('.launcher-item'));
  }

  function updateActive() {
    const list = items();
    if (!list.length) return;
    if (activeIndex < 0) activeIndex = list.length - 1;
    if (activeIndex >= list.length) activeIndex = 0;
    list.forEach((item, index) => item.classList.toggle('kb-active', index === activeIndex));
  }

  function render() {
    renderUser();
    renderBody();
    renderFoot();
  }

  async function loadDynamic() {
    const token = ++loadToken;
    recents = null;
    storage = null;
    renderFoot();
    renderBody();
    try {
      const [recentData, storageData] = await Promise.all([
        api.recent(8).catch(() => ({ results: [] })),
        api.storage().catch(() => null),
      ]);
      if (token !== loadToken) return;
      recents = recentData.results || [];
      storage = storageData;
    } catch {
      if (token !== loadToken) return;
      recents = recents || [];
    }
    if (isOpen) { renderBody(); renderFoot(); }
  }

  function open() {
    if (isOpen) return;
    window.dispatchEvent(new CustomEvent('cirrus:close-spotlight'));
    isOpen = true;
    query = '';
    activeIndex = 0;
    searchInput.value = '';
    backdrop.hidden = false;
    render();
    loadDynamic();
    window.setTimeout(() => { if (isOpen) searchInput.focus({ preventScroll: true }); }, 30);
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    backdrop.hidden = true;
    loadToken += 1;
  }

  function toggle() { if (isOpen) close(); else open(); }

  function refresh() {
    if (isOpen) render();
  }

  function selectActive() {
    const list = items();
    const item = list[activeIndex] || list[0];
    if (item) item.click();
  }

  searchInput.addEventListener('input', () => {
    query = searchInput.value.trim();
    activeIndex = 0;
    renderBody();
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); activeIndex += 1; updateActive(); items()[activeIndex]?.scrollIntoView({ block: 'nearest' }); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); activeIndex -= 1; updateActive(); items()[activeIndex]?.scrollIntoView({ block: 'nearest' }); }
    else if (event.key === 'Enter') { event.preventDefault(); selectActive(); }
  });
  bodyEl.addEventListener('mousemove', (event) => {
    const item = event.target.closest('.launcher-item');
    if (!item) return;
    const list = items();
    const index = list.indexOf(item);
    if (index >= 0 && index !== activeIndex) { activeIndex = index; updateActive(); }
  });
  backdrop.addEventListener('mousedown', (event) => { if (event.target === backdrop) close(); });
  document.addEventListener('keydown', (event) => {
    if (isOpen && event.key === 'Escape') { event.preventDefault(); close(); }
  });
  window.addEventListener('cirrus:close-launcher', close);

  return { open, close, toggle, refresh, isOpen: () => isOpen };
}
