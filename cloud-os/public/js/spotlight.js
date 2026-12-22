import { api } from './api.js';
import {
  h, clear, iconEl, fileVisual, kindForEntry, dirname,
} from './ui.js';
import { VISIBLE_APPS, DOCK_ORDER } from './apps/catalog.js';

const isMac = /Mac|iPhone|iPad/.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '');
export const MOD_KEY_LABEL = isMac ? '⌘K' : 'Ctrl K';

export function createSpotlight({ openApp, openFile, getInstalled }) {
  let isOpen = false;
  let query = '';
  let results = [];
  let activeIndex = 0;
  let token = 0;
  let searchTimer = null;
  let loading = false;
  let error = null;
  // Quick-access cache (empty query) and file search results (non-empty query) are kept apart.
  let quickRecents = [];
  let quickLoaded = false;
  let fileResults = [];

  const overlay = h('div', { class: 'spotlight-backdrop', hidden: true });
  const panel = h('div', { class: 'spotlight-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Search files and apps' });
  const input = h('input', {
    class: 'spot-input', type: 'search', placeholder: 'Search files or jump to an app…', autocomplete: 'off',
    spellcheck: false, 'aria-label': 'Search files and apps', 'aria-controls': 'spot-results',
  });
  const resultsEl = h('div', { class: 'spot-results', id: 'spot-results', role: 'listbox', 'aria-label': 'Search results' });
  const footer = h('div', { class: 'spot-foot' },
    h('span', { class: 'spot-hint' }, h('kbd', {}, '↑'), h('kbd', {}, '↓'), ' navigate'),
    h('span', { class: 'spot-hint' }, h('kbd', {}, '↵'), ' open'),
    h('span', { class: 'spot-hint' }, h('kbd', {}, 'Esc'), ' close'),
    h('span', { class: 'spot-brand', html: `${iconEl('cloud', 14).outerHTML} Cirrus Spotlight` }),
  );
  panel.append(
    h('div', { class: 'spot-head' },
      h('span', { class: 'spot-head-ico', html: iconEl('search', 21).outerHTML }),
      input,
      h('kbd', { class: 'spot-esc' }, 'Esc'),
    ),
    resultsEl,
    footer,
  );
  overlay.append(panel);
  (document.getElementById('overlays') || document.body).append(overlay);

  function installedApps() {
    const installed = new Set(getInstalled());
    const order = new Map(DOCK_ORDER.map((id, index) => [id, index]));
    return VISIBLE_APPS
      .filter((app) => installed.has(app.id))
      .sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
  }

  function resultItem(result, index) {
    if (result.type === 'app') {
      const app = result.app;
      return h('button', {
        class: `spot-item${index === activeIndex ? ' active' : ''}`, type: 'button', role: 'option',
        'aria-selected': String(index === activeIndex), dataset: { index: String(index) },
        onClick: () => choose(index), onMousemove: () => setActive(index),
      },
        h('span', { class: `app-tile tone-${app.tone}`, html: iconEl(app.icon, 20).outerHTML }),
        h('span', { class: 'spot-copy' },
          h('span', { class: 'spot-name' }, app.name),
          h('span', { class: 'spot-sub' }, app.tagline),
        ),
        h('span', { class: 'spot-type' }, 'App'),
      );
    }
    const entry = result.entry;
    const folder = Boolean(result.folder);
    const kind = folder ? 'folder' : kindForEntry(entry);
    const visual = fileVisual({ ...entry, type: folder ? 'folder' : 'file', kind });
    const parent = dirname(entry.path);
    const where = parent === '/' ? 'All files' : parent;
    const sub = result.snippet ? `${where} · ${String(result.snippet).replace(/\s+/g, ' ').trim().slice(0, 110)}` : where;
    return h('button', {
      class: `spot-item${index === activeIndex ? ' active' : ''}`, type: 'button', role: 'option',
      'aria-selected': String(index === activeIndex), dataset: { index: String(index) },
      onClick: () => choose(index), onMousemove: () => setActive(index),
    },
      h('span', { class: `file-tile tone-${visual.tone}`, html: iconEl(visual.icon, 18).outerHTML }),
      h('span', { class: 'spot-copy' },
        h('span', { class: 'spot-name' }, entry.name),
        h('span', { class: 'spot-sub' }, sub),
      ),
      h('span', { class: 'spot-type' }, folder ? 'Folder' : 'File'),
    );
  }

  function stateMessage(iconName, title, text, spinner = false) {
    return h('div', { class: 'spot-state' },
      spinner ? h('span', { class: 'spinner' }) : h('span', { class: 'spot-state-ico', html: iconEl(iconName, 24).outerHTML }),
      h('span', { class: 'spot-state-title' }, title),
      text ? h('span', { class: 'spot-state-text' }, text) : null,
    );
  }

  function render() {
    clear(resultsEl);
    const q = query.toLowerCase();
    const apps = installedApps();

    if (!q) {
      const shownApps = apps.slice(0, 5);
      const shownRecents = quickRecents.slice(0, 6);
      results = [
        ...shownApps.map((app) => ({ type: 'app', app })),
        ...shownRecents.map((entry) => ({ type: 'file', entry, folder: entry.type === 'folder' })),
      ];
      if (activeIndex >= results.length) activeIndex = Math.max(0, results.length - 1);
      let index = 0;
      if (shownApps.length) {
        resultsEl.append(h('div', { class: 'spot-section-title' }, 'Jump to an app'));
        for (const app of shownApps) { resultsEl.append(resultItem({ type: 'app', app }, index)); index += 1; }
      }
      resultsEl.append(h('div', { class: 'spot-section-title' }, 'Recent files'));
      if (!quickLoaded) {
        resultsEl.append(h('div', { class: 'spot-inline-loading' }, h('span', { class: 'spinner spinner-sm' }), 'Gathering recent files…'));
      } else if (!shownRecents.length) {
        resultsEl.append(h('div', { class: 'spot-inline-empty' }, 'Nothing recent yet. Files you create or edit will show up here.'));
      } else {
        for (const entry of shownRecents) {
          resultsEl.append(resultItem({ type: 'file', entry, folder: entry.type === 'folder' }, index));
          index += 1;
        }
      }
      return;
    }

    if (loading) {
      results = [];
      resultsEl.append(stateMessage('', `Searching for “${query}”…`, '', true));
      return;
    }
    if (error) {
      results = [];
      resultsEl.append(h('div', { class: 'spot-state spot-error' },
        h('span', { class: 'spot-state-ico', html: iconEl('alert-circle', 24).outerHTML }),
        h('span', { class: 'spot-state-title' }, 'Search did not finish'),
        h('span', { class: 'spot-state-text' }, error),
      ));
      return;
    }

    const appMatches = apps.filter((app) => `${app.name} ${app.tagline} ${app.description}`.toLowerCase().includes(q));
    const shownFiles = fileResults.slice(0, 20);
    results = [
      ...appMatches.map((app) => ({ type: 'app', app })),
      ...shownFiles.map((entry) => ({ type: 'file', entry, folder: entry.type === 'folder' })),
    ];
    if (activeIndex >= results.length) activeIndex = Math.max(0, results.length - 1);

    if (!results.length) {
      resultsEl.append(stateMessage('search', `No matches for “${query}”`, 'Try a different word, a file extension like .md, or an app name.'));
      return;
    }
    let index = 0;
    if (appMatches.length) {
      resultsEl.append(h('div', { class: 'spot-section-title' }, 'Applications'));
      for (const app of appMatches) { resultsEl.append(resultItem({ type: 'app', app }, index)); index += 1; }
    }
    if (shownFiles.length) {
      resultsEl.append(h('div', { class: 'spot-section-title' }, 'Matching files'));
      for (const entry of shownFiles) { resultsEl.append(resultItem({ type: 'file', entry, folder: entry.type === 'folder' }, index)); index += 1; }
    }
  }

  function setActive(index) {
    if (index < 0 || index >= results.length) return;
    activeIndex = index;
    for (const item of resultsEl.querySelectorAll('.spot-item')) {
      const active = Number(item.dataset.index) === activeIndex;
      item.classList.toggle('active', active);
      item.setAttribute('aria-selected', String(active));
      if (active) item.scrollIntoView({ block: 'nearest' });
    }
  }

  function choose(index) {
    const result = results[index];
    if (!result) return;
    close();
    if (result.type === 'app') openApp(result.app.id);
    else if (result.folder) openApp('files', { path: result.entry.path });
    else openFile(result.entry.path, result.entry);
  }

  async function loadRecents() {
    const myToken = ++token;
    try {
      const data = await api.recent(8);
      if (myToken !== token) return;
      quickRecents = data.results || [];
      quickLoaded = true;
    } catch {
      if (myToken !== token) return;
      quickRecents = [];
      quickLoaded = true;
    }
    if (isOpen && !query) render();
  }

  async function runSearch(text) {
    const myToken = ++token;
    loading = true;
    error = null;
    fileResults = [];
    render();
    try {
      const data = await api.search(text, 24);
      if (myToken !== token || !isOpen) return;
      fileResults = data.results || [];
      loading = false;
      render();
      const active = resultsEl.querySelector('.spot-item.active');
      if (active) active.scrollIntoView({ block: 'nearest' });
    } catch (err) {
      if (myToken !== token || !isOpen) return;
      loading = false;
      error = err.message || 'Search failed.';
      render();
    }
  }

  function open(initialQuery = '') {
    window.dispatchEvent(new CustomEvent('cirrus:close-launcher'));
    if (isOpen) {
      if (initialQuery) { input.value = initialQuery; handleInput(); }
      input.focus();
      input.select();
      return;
    }
    isOpen = true;
    overlay.hidden = false;
    activeIndex = 0;
    query = initialQuery.trim();
    input.value = initialQuery;
    error = null;
    loading = false;
    fileResults = [];
    window.clearTimeout(searchTimer);
    if (query) {
      runSearch(query);
    } else {
      render();
      if (!quickLoaded) loadRecents(); else token += 1;
    }
    window.setTimeout(() => { if (isOpen) { input.focus({ preventScroll: true }); input.select(); } }, 30);
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    overlay.hidden = true;
    token += 1;
    window.clearTimeout(searchTimer);
    input.blur();
  }

  function handleInput() {
    query = input.value.trim();
    activeIndex = 0;
    error = null;
    window.clearTimeout(searchTimer);
    window.clearTimeout(searchTimer);
    token += 1;
    if (!query) {
      loading = false;
      render();
      if (!quickLoaded) loadRecents();
      return;
    }
    loading = true;
    render();
    const myToken = token;
    searchTimer = window.setTimeout(() => {
      if (myToken !== token || !isOpen) return;
      runSearch(query);
    }, 170);
  }

  input.addEventListener('input', handleInput);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(results.length ? (activeIndex + 1) % results.length : 0); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(results.length ? (activeIndex - 1 + results.length) % results.length : 0); }
    else if (event.key === 'Enter') { event.preventDefault(); choose(activeIndex); }
    else if (event.key === 'Escape') { event.preventDefault(); close(); }
    else if (event.key === 'Tab') { event.preventDefault(); }
  });
  overlay.addEventListener('mousedown', (event) => { if (event.target === overlay) close(); });
  document.addEventListener('keydown', (event) => {
    if (isOpen && event.key === 'Escape') { event.preventDefault(); close(); }
  });
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
      if (document.querySelector('.modal-backdrop')) return;
      const auth = document.getElementById('auth');
      if (auth && !auth.classList.contains('hidden')) return;
      event.preventDefault();
      if (isOpen) close(); else open();
    }
  });
  window.addEventListener('cirrus:close-spotlight', close);

  return { open, close, toggle: () => (isOpen ? close() : open()), isOpen: () => isOpen };
}
