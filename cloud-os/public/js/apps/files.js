import { api, contentUrl } from '../api.js';
import {
  h, mount, clear, iconEl, toast, promptDialog, confirmDialog, showContextMenu, openMenuForButton,
  formatBytes, formatFileDate, joinPath, dirname, normalizePath, basename, fileVisual, kindForEntry,
  downloadPath, on, emit, emptyState, loader, errorState, debounce, validateEntryName,
} from '../ui.js';

const PLACES = [
  { label: 'All files', path: '/', icon: 'home' },
  { label: 'Desktop', path: '/Desktop', icon: 'desktop' },
  { label: 'Documents', path: '/Documents', icon: 'document' },
  { label: 'Pictures', path: '/Pictures', icon: 'image' },
  { label: 'Music', path: '/Music', icon: 'music' },
  { label: 'Projects', path: '/Projects', icon: 'code' },
  { label: 'Downloads', path: '/Downloads', icon: 'download' },
];

function sortEntries(entries) {
  return [...entries].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

function openHint(entry) {
  const kind = kindForEntry(entry);
  if (kind === 'image') return { icon: 'photos', label: 'Open in Photos' };
  if (kind === 'audio') return { icon: 'music', label: 'Play in Music' };
  if (kind === 'video') return { icon: 'film', label: 'Play video' };
  if (kind === 'pdf') return { icon: 'pdf', label: 'Open PDF' };
  if (kind === 'text' || kind === 'code') return { icon: 'editor', label: 'Open in Editor' };
  return { icon: 'download', label: 'Download' };
}

export const filesApp = {
  name: 'Files',
  multi: false,

  async mount(ctx) {
    const state = {
      path: '/',
      history: [],
      index: -1,
      entries: [],
      selected: new Set(),
      anchorIndex: null,
      view: 'list',
      loading: true,
      error: null,
      query: '',
      searchResults: null,
      searching: false,
      storage: null,
      seq: 0,
      uploads: 0,
    };
    let destroyed = false;

    const root = h('div', { class: 'app files-app' });
    const sidebar = h('aside', { class: 'files-side', 'aria-label': 'Places' });
    const mainEl = h('section', { class: 'files-main' });

    // ---- Toolbar ----
    const backBtn = h('button', {
      class: 'icon-btn', type: 'button', title: 'Back', 'aria-label': 'Back',
      html: iconEl('chevron-left', 18).outerHTML, onClick: () => goHistory(-1),
    });
    const fwdBtn = h('button', {
      class: 'icon-btn', type: 'button', title: 'Forward', 'aria-label': 'Forward',
      html: iconEl('chevron-right', 18).outerHTML, onClick: () => goHistory(1),
    });
    const upBtn = h('button', {
      class: 'icon-btn', type: 'button', title: 'Up one folder', 'aria-label': 'Up one folder',
      html: iconEl('corner-up-left', 18).outerHTML, onClick: () => { if (state.path !== '/') navigate(dirname(state.path)); },
    });
    const crumbsEl = h('nav', { class: 'breadcrumbs', 'aria-label': 'Current folder' });
    const searchInput = h('input', {
      class: 'files-search-input', type: 'search', placeholder: 'Search your files…', 'aria-label': 'Search files',
      autocomplete: 'off', spellcheck: false,
    });
    const searchClear = h('button', {
      class: 'search-clear', type: 'button', 'aria-label': 'Clear search', hidden: true,
      html: iconEl('x', 14).outerHTML, onClick: () => { searchInput.value = ''; searchInput.dispatchEvent(new Event('input')); searchInput.focus(); },
    });
    const searchBox = h('div', { class: 'files-search' },
      h('span', { class: 'files-search-ico', html: iconEl('search', 16).outerHTML }),
      searchInput, searchClear,
    );

    const toolbar = h('div', { class: 'files-toolbar' },
      h('div', { class: 'files-nav' }, backBtn, fwdBtn, upBtn),
      crumbsEl,
      searchBox,
    );

    // ---- Action bar ----
    const newFolderBtn = h('button', {
      class: 'btn btn-secondary btn-compact', type: 'button', title: 'New folder', onClick: createFolder,
      html: `${iconEl('folder-plus', 16).outerHTML}<span class="btn-label">New folder</span>`,
    });
    const newFileBtn = h('button', {
      class: 'btn btn-secondary btn-compact', type: 'button', title: 'New text file', onClick: createTextFile,
      html: `${iconEl('file-plus', 16).outerHTML}<span class="btn-label">New file</span>`,
    });
    const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onChange: () => handlePickedFiles(fileInput.files) });
    const folderInput = h('input', { type: 'file', multiple: true, hidden: true, webkitdirectory: true, onChange: () => handlePickedFiles(folderInput.files) });
    const uploadMain = h('button', {
      class: 'btn btn-primary btn-compact split-main', type: 'button', title: 'Upload files', onClick: () => fileInput.click(),
      html: `${iconEl('upload', 16).outerHTML}<span class="btn-label">Upload</span>`,
    });
    const uploadCaret = h('button', {
      class: 'btn btn-primary btn-compact split-caret', type: 'button', title: 'More upload options', 'aria-label': 'More upload options',
      'aria-haspopup': 'menu', html: iconEl('chevron-down', 14).outerHTML,
      onClick: () => openMenuForButton(uploadCaret, [
        { label: 'Upload files', icon: 'upload', action: () => fileInput.click() },
        { label: 'Upload folder', icon: 'folder-open', action: () => folderInput.click() },
      ]),
    });
    const refreshBtn = h('button', {
      class: 'icon-btn', type: 'button', title: 'Refresh', 'aria-label': 'Refresh folder',
      html: iconEl('refresh', 17).outerHTML, onClick: () => refresh(false),
    });
    const viewListBtn = h('button', {
      class: 'icon-btn view-btn active', type: 'button', title: 'List view', 'aria-label': 'List view', 'aria-pressed': 'true',
      html: iconEl('list', 18).outerHTML, onClick: () => setView('list'),
    });
    const viewGridBtn = h('button', {
      class: 'icon-btn view-btn', type: 'button', title: 'Grid view', 'aria-label': 'Grid view', 'aria-pressed': 'false',
      html: iconEl('grid', 18).outerHTML, onClick: () => setView('grid'),
    });
    const selectionEl = h('div', { class: 'files-count', 'aria-live': 'polite' });
    const actionBar = h('div', { class: 'files-actions' },
      selectionEl,
      h('div', { class: 'files-action-group' }, newFolderBtn, newFileBtn,
        h('div', { class: 'split-btn' }, uploadMain, uploadCaret),
        refreshBtn,
        h('div', { class: 'view-switch', role: 'group', 'aria-label': 'View' }, viewListBtn, viewGridBtn),
      ),
    );

    const contentEl = h('div', { class: 'files-content' });
    mainEl.append(toolbar, actionBar, contentEl);
    const dropOverlay = h('div', { class: 'drop-overlay', 'aria-hidden': 'true' },
      h('div', { class: 'drop-card' },
        h('span', { class: 'drop-ico', html: iconEl('upload', 26).outerHTML }),
        h('strong', {}, 'Drop to upload'),
        h('span', {}, `Files land in ${state.path}`),
      ),
    );
    root.append(sidebar, mainEl, fileInput, folderInput, dropOverlay);
    mount(ctx.root, root);

    // ---- Sidebar ----
    let sideButtons = new Map();
    let storageEl = null;
    function buildSidebar() {
      clear(sidebar);
      sidebar.append(h('div', { class: 'side-eyebrow' }, 'Places'));
      const list = h('div', { class: 'side-list' });
      sideButtons = new Map();
      for (const place of PLACES) {
        const btn = h('button', {
          class: 'side-item', type: 'button', dataset: { path: place.path }, onClick: () => navigate(place.path),
        },
          h('span', { class: 'side-item-ico', html: iconEl(place.icon, 17).outerHTML }),
          h('span', { class: 'side-item-label' }, place.label),
        );
        sideButtons.set(place.path, btn);
        list.append(btn);
      }
      const trashBtn = h('button', {
        class: 'side-item', type: 'button', onClick: () => ctx.openApp('trash'),
      },
        h('span', { class: 'side-item-ico', html: iconEl('trash', 17).outerHTML }),
        h('span', { class: 'side-item-label' }, 'Trash'),
      );
      storageEl = h('div', { class: 'side-storage' });
      sidebar.append(
        list,
        h('div', { class: 'side-eyebrow side-eyebrow-2' }, 'Library'),
        h('div', { class: 'side-list' }, trashBtn),
        h('div', { class: 'side-spacer' }),
        storageEl,
      );
      renderStorage();
    }

    function renderStorage() {
      if (!storageEl) return;
      const data = state.storage;
      let barWidth = 0;
      let detail = 'Calculating storage…';
      let big = '—';
      if (data) {
        const capacity = (data.used || 0) + (data.available || 0);
        barWidth = capacity > 0 ? Math.min(100, Math.max(0.5, (data.used / capacity) * 100)) : 0;
        big = formatBytes(data.used);
        detail = data.available ? `${formatBytes(data.available)} free on your server` : 'Stored on your server';
      }
      clear(storageEl);
      storageEl.append(
        h('div', { class: 'storage-head' },
          h('span', { class: 'storage-ico', html: iconEl('hard-drive', 15).outerHTML }),
          h('span', { class: 'storage-label' }, 'Cloud storage'),
        ),
        h('div', { class: 'storage-big' }, big, h('span', { class: 'storage-of' }, data ? ' used' : '')),
        h('div', { class: 'storage-bar', role: 'progressbar', 'aria-label': 'Storage used', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(barWidth)) },
          h('span', { class: 'storage-fill', style: `width:${barWidth}%` }),
        ),
        h('div', { class: 'storage-detail' }, detail),
      );
    }

    // ---- Navigation ----
    async function loadPath(path, { push = true } = {}) {
      const target = normalizePath(path);
      const token = ++state.seq;
      state.path = target;
      state.loading = true;
      state.error = null;
      state.selected = new Set();
      state.anchorIndex = null;
      state.query = '';
      state.searchResults = null;
      state.searching = false;
      searchInput.value = '';
      searchClear.hidden = true;
      renderChrome();
      renderContent();
      try {
        const data = await api.list(target);
        if (destroyed || token !== state.seq) return;
        state.entries = sortEntries(data.entries || []);
        state.loading = false;
        if (push) {
          state.history = state.history.slice(0, state.index + 1);
          state.history.push(target);
          state.index = state.history.length - 1;
        }
        renderChrome();
        renderContent();
        refreshStorage();
      } catch (error) {
        if (destroyed || token !== state.seq) return;
        state.loading = false;
        state.error = error.message || 'This folder could not be opened.';
        state.entries = [];
        renderChrome();
        renderContent();
      }
    }

    function navigate(path, options) {
      return loadPath(path, options);
    }

    function goHistory(delta) {
      const nextIndex = state.index + delta;
      if (nextIndex < 0 || nextIndex >= state.history.length) return;
      state.index = nextIndex;
      loadPath(state.history[nextIndex], { push: false });
    }

    async function refreshStorage() {
      try {
        const data = await api.storage();
        if (destroyed) return;
        state.storage = data;
        renderStorage();
      } catch { /* storage is informative only */ }
    }

    async function refresh(silent = true) {
      if (state.query) {
        await runSearch(state.query);
        refreshStorage();
        return;
      }
      const keepSelection = new Set(state.selected);
      const token = ++state.seq;
      if (!silent) { state.loading = true; renderContent(); }
      try {
        const data = await api.list(state.path);
        if (destroyed || token !== state.seq) return;
        state.entries = sortEntries(data.entries || []);
        state.error = null;
        state.loading = false;
        const existing = new Set(state.entries.map((e) => e.path));
        state.selected = new Set([...keepSelection].filter((p) => existing.has(p)));
        renderChrome();
        renderContent();
        refreshStorage();
      } catch (error) {
        if (destroyed || token !== state.seq) return;
        state.loading = false;
        state.error = error.message || 'This folder could not be opened.';
        renderChrome();
        renderContent();
      }
    }

    // ---- Search ----
    const runSearchDebounced = debounce((q) => runSearch(q), 180);
    async function runSearch(rawQuery) {
      const q = String(rawQuery || '').trim();
      state.query = q;
      searchClear.hidden = !q;
      if (!q) {
        runSearchDebounced.cancel();
        state.seq += 1;
        state.searchResults = null;
        state.searching = false;
        state.selected = new Set();
        state.anchorIndex = null;
        renderChrome();
        renderContent();
        return;
      }
      const token = ++state.seq;
      state.searching = true;
      state.selected = new Set();
      state.anchorIndex = null;
      state.searchResults = null;
      renderChrome();
      renderContent();
      try {
        const data = await api.search(q, 60);
        if (destroyed || token !== state.seq) return;
        state.searchResults = sortEntries(data.results || []);
        state.searching = false;
        renderChrome();
        renderContent();
      } catch (error) {
        if (destroyed || token !== state.seq) return;
        state.searching = false;
        state.searchResults = [];
        state.error = null;
        renderChrome();
        renderContent();
        toast(error.message || 'Search failed.', 'error');
      }
    }

    searchInput.addEventListener('input', () => {
      const q = searchInput.value;
      searchClear.hidden = !q;
      state.query = q.trim();
      runSearchDebounced(q);
    });
    searchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (searchInput.value) {
          searchInput.value = '';
          searchClear.hidden = true;
          runSearchDebounced.cancel();
          runSearch('');
        } else {
          searchInput.blur();
        }
      }
    });

    function setView(view) {
      state.view = view;
      renderChrome();
      renderContent();
    }

    // ---- Chrome ----
    function currentEntries() {
      return state.searchResults !== null ? state.searchResults : state.entries;
    }

    function selectedEntries() {
      return currentEntries().filter((entry) => state.selected.has(entry.path));
    }

    function renderBreadcrumbs() {
      clear(crumbsEl);
      const parts = state.path.split('/').filter(Boolean);
      const crumbs = [{ label: 'All files', path: '/', root: true }];
      parts.forEach((part, index) => crumbs.push({ label: part, path: `/${parts.slice(0, index + 1).join('/')}` }));
      crumbs.forEach((crumb, index) => {
        if (index > 0) crumbsEl.append(h('span', { class: 'crumb-sep', html: iconEl('chevron-right', 13).outerHTML }));
        crumbsEl.append(h('button', {
          class: `crumb${index === crumbs.length - 1 ? ' current' : ''}`, type: 'button',
          'aria-current': index === crumbs.length - 1 ? 'page' : null,
          title: crumb.path,
          onClick: () => navigate(crumb.path),
        }, crumb.label));
      });
    }

    function renderChrome() {
      backBtn.disabled = state.index <= 0;
      fwdBtn.disabled = state.index >= state.history.length - 1;
      upBtn.disabled = state.path === '/';
      for (const [placePath, btn] of sideButtons) {
        const active = !state.query && state.path === placePath;
        btn.classList.toggle('active', active);
        if (active) btn.setAttribute('aria-current', 'page'); else btn.removeAttribute('aria-current');
      }
      viewListBtn.classList.toggle('active', state.view === 'list');
      viewGridBtn.classList.toggle('active', state.view === 'grid');
      viewListBtn.setAttribute('aria-pressed', String(state.view === 'list'));
      viewGridBtn.setAttribute('aria-pressed', String(state.view === 'grid'));
      renderBreadcrumbs();

      const entries = currentEntries();
      const count = entries.length;
      const selected = state.selected.size;
      if (state.searching) selectionEl.textContent = `Searching for “${state.query}”…`;
      else if (state.searchResults !== null) {
        selectionEl.textContent = selected
          ? `${selected} of ${count} selected`
          : `${count} result${count === 1 ? '' : 's'} for “${state.query}”`;
      } else if (state.loading) selectionEl.textContent = 'Opening folder…';
      else if (selected) selectionEl.textContent = `${selected} of ${count} selected`;
      else selectionEl.textContent = `${count} item${count === 1 ? '' : 's'}`;
    }

    function updateSelection() {
      for (const node of contentEl.querySelectorAll('[data-entry-path]')) {
        const active = state.selected.has(node.dataset.entryPath);
        node.classList.toggle('selected', active);
        node.setAttribute('aria-selected', String(active));
      }
      renderChrome();
    }

    function selectEntry(entry, index, event) {
      const entries = currentEntries();
      const multi = event.metaKey || event.ctrlKey;
      if (event.shiftKey && state.anchorIndex !== null && state.anchorIndex < entries.length) {
        const start = Math.min(state.anchorIndex, index);
        const end = Math.max(state.anchorIndex, index);
        if (!multi) state.selected = new Set();
        for (let i = start; i <= end; i += 1) state.selected.add(entries[i].path);
      } else if (multi) {
        if (state.selected.has(entry.path)) state.selected.delete(entry.path);
        else state.selected.add(entry.path);
        state.anchorIndex = index;
      } else {
        state.selected = new Set([entry.path]);
        state.anchorIndex = index;
      }
      updateSelection();
    }

    function clearSelection() {
      if (!state.selected.size) return;
      state.selected = new Set();
      state.anchorIndex = null;
      updateSelection();
    }

    // ---- Rendering content ----
    function renderContent() {
      clear(contentEl);
      if (state.loading) {
        contentEl.append(loader('Opening folder…'));
        return;
      }
      if (state.error) {
        contentEl.append(errorState(state.error, () => refresh(false)));
        return;
      }
      if (state.searching) {
        contentEl.append(loader(`Searching for “${state.query}”…`));
        return;
      }
      const searching = state.searchResults !== null;
      const entries = currentEntries();
      if (!entries.length) {
        if (searching) {
          contentEl.append(emptyState({
            iconName: 'search', title: 'No matches',
            text: `Nothing matched “${state.query}”. Try a file name, a folder, or a word inside a document.`,
          }));
        } else {
          contentEl.append(emptyState({
            iconName: 'folder-open', title: 'This folder is quiet',
            text: 'Drop files here, or create a folder to get started.',
            action: { label: 'Upload files', icon: 'upload', onClick: () => fileInput.click() },
          }));
        }
        return;
      }
      if (state.view === 'grid') renderGrid(entries, searching);
      else renderList(entries, searching);
    }

    function searchSubline(entry) {
      const parent = dirname(entry.path);
      const where = parent === '/' ? 'All files' : parent;
      if (entry.snippet) return `${where} · ${String(entry.snippet).replace(/\s+/g, ' ').trim().slice(0, 180)}`;
      return where;
    }

    function rowMenuButton(entry) {
      return h('button', {
        class: 'row-more', type: 'button', 'aria-label': `Actions for ${entry.name}`, title: 'More actions',
        html: iconEl('more-horizontal', 17).outerHTML,
        onClick: (event) => {
          event.stopPropagation();
          if (!state.selected.has(entry.path)) {
            state.selected = new Set([entry.path]);
            state.anchorIndex = currentEntries().findIndex((e) => e.path === entry.path);
            updateSelection();
          }
          const rect = event.currentTarget.getBoundingClientRect();
          showContextMenu(rect.left - 150, rect.bottom + 4, buildEntryMenu(entry));
        },
      });
    }

    function bindEntryEvents(node, entry, index) {
      node.dataset.entryPath = entry.path;
      node.addEventListener('click', (event) => {
        event.stopPropagation();
        selectEntry(entry, index, event);
      });
      node.addEventListener('dblclick', (event) => {
        event.stopPropagation();
        openEntry(entry);
      });
      node.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!state.selected.has(entry.path)) {
          state.selected = new Set([entry.path]);
          state.anchorIndex = index;
          updateSelection();
        }
        showContextMenu(event.clientX, event.clientY, buildEntryMenu(entry));
      });
    }

    function renderList(entries, searching) {
      const list = h('div', { class: 'files-list', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': searching ? 'Search results' : 'Files' });
      const head = h('div', { class: 'files-row files-head', 'aria-hidden': 'true' },
        h('span', { class: 'col-name' }, 'Name'), h('span', { class: 'col-size' }, 'Size'),
        h('span', { class: 'col-date' }, 'Modified'), h('span', { class: 'col-more' }),
      );
      list.append(head);

      entries.forEach((entry, index) => {
        const kind = kindForEntry(entry);
        const visual = fileVisual(entry);
        const selected = state.selected.has(entry.path);
        const row = h('div', {
          class: `files-row${selected ? ' selected' : ''}`, role: 'option', tabindex: '0',
          'aria-selected': String(selected), title: entry.path,
        },
          h('span', { class: 'col-name' },
            h('span', { class: `file-tile tone-${visual.tone}`, html: iconEl(visual.icon, 19).outerHTML }),
            h('span', { class: 'file-name-wrap' },
              h('span', { class: 'file-name' }, entry.name),
              entry.starred ? h('span', { class: 'file-star', title: 'Favorite', html: iconEl('star_filled', 12).outerHTML }) : null,
              searching ? h('span', { class: 'file-sub' }, searchSubline(entry)) : null,
            ),
          ),
          h('span', { class: 'col-size' }, entry.type === 'folder' ? 'Folder' : formatBytes(entry.size)),
          h('span', { class: 'col-date' }, formatFileDate(entry.mtime)),
          h('span', { class: 'col-more' }, rowMenuButton(entry)),
        );
        bindEntryEvents(row, entry, index);
        list.append(row);
      });
      contentEl.append(list);
    }

    function renderGrid(entries, searching) {
      const grid = h('div', { class: 'files-grid', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': searching ? 'Search results' : 'Files' });
      entries.forEach((entry, index) => {
        const kind = kindForEntry(entry);
        const visual = fileVisual(entry);
        const selected = state.selected.has(entry.path);
        let visualEl;
        if (kind === 'image') {
          const img = h('img', {
            class: 'card-img', src: contentUrl(entry.path, true), alt: '', loading: 'lazy', draggable: false,
          });
          img.addEventListener('error', () => img.remove());
          visualEl = h('div', { class: `card-thumb has-image tone-${visual.tone}` },
            h('span', { class: 'card-fallback', html: iconEl(visual.icon, 30).outerHTML }), img);
        } else {
          visualEl = h('div', { class: `card-thumb tone-${visual.tone}` },
            h('span', { class: 'card-glyph', html: iconEl(visual.icon, 34).outerHTML }));
        }
        const card = h('div', {
          class: `files-card${selected ? ' selected' : ''}`, role: 'option', tabindex: '0',
          'aria-selected': String(selected), title: entry.path,
        },
          visualEl,
          entry.starred ? h('span', { class: 'card-star', title: 'Favorite', html: iconEl('star_filled', 12).outerHTML }) : null,
          h('div', { class: 'card-info' },
            h('span', { class: 'card-name' }, entry.name),
            h('span', { class: 'card-meta' }, searching ? searchSubline(entry) : entry.type === 'folder' ? 'Folder' : formatBytes(entry.size)),
          ),
          h('div', { class: 'card-more' }, rowMenuButton(entry)),
        );
        bindEntryEvents(card, entry, index);
        grid.append(card);
      });
      contentEl.append(grid);
    }

    contentEl.addEventListener('click', (event) => {
      if (event.target.closest('[data-entry-path], button, a, input')) return;
      clearSelection();
    });

    contentEl.addEventListener('keydown', (event) => {
      if (event.target.closest('input, textarea, select')) return;
      if (event.key === 'Enter') {
        const selected = selectedEntries();
        if (selected.length === 1) { event.preventDefault(); openEntry(selected[0]); }
      } else if (event.key === 'F2' || event.key === 'Delete' || event.key === 'Backspace') {
        const selected = selectedEntries();
        if (!selected.length) return;
        event.preventDefault();
        if (event.key === 'F2') { if (selected.length === 1) renameSelected(); }
        else trashSelected();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        state.selected = new Set(currentEntries().map((e) => e.path));
        updateSelection();
      } else if (event.key === 'Escape') {
        clearSelection();
      }
    });

    // ---- Entry actions ----
    function openEntry(entry) {
      if (entry.type === 'folder') { navigate(entry.path); return; }
      const kind = kindForEntry(entry);
      if (['text', 'code', 'image', 'audio', 'video', 'pdf'].includes(kind)) {
        ctx.openFile(entry.path, entry);
      } else {
        downloadPath(entry.path);
        toast(`Downloading ${entry.name}`, 'info');
      }
    }

    function buildEntryMenu(entry) {
      const selected = selectedEntries();
      const one = selected.length === 1;
      const hint = openHint(entry);
      return [
        { label: entry.type === 'folder' ? 'Open folder' : hint.label, icon: entry.type === 'folder' ? 'folder-open' : hint.icon, action: () => openEntry(entry) },
        entry.type === 'file' ? { label: 'Download', icon: 'download', action: () => downloadPath(entry.path) } : null,
        { separator: true },
        { label: entry.starred ? 'Remove from favorites' : 'Add to favorites', icon: 'star', action: () => toggleStar(entry) },
        { label: 'Rename', icon: 'pencil', disabled: !one, action: renameSelected },
        { separator: true },
        { label: `Move to Trash${one ? '' : ` (${selected.length})`}`, icon: 'trash', danger: true, action: trashSelected },
      ].filter(Boolean);
    }

    async function toggleStar(entry) {
      try {
        await api.star(entry.path, !entry.starred);
        emit('fs:changed');
      } catch (error) {
        toast(error.message || 'Could not update favorites.', 'error');
      }
    }

    async function createFolder() {
      const name = await promptDialog({
        title: 'New folder', message: `Create a folder in ${state.path}.`, label: 'Folder name',
        value: 'New folder', placeholder: 'Folder name', confirmText: 'Create folder', selectBase: true,
        validate: (value) => validateEntryName(value) || (state.entries.some((e) => e.name === value) ? 'A folder or file with that name already exists here.' : null),
      });
      if (name === null) return;
      try {
        await api.createFolder(joinPath(state.path, name));
        toast(`Created folder “${name}”.`, 'success');
        emit('fs:changed');
      } catch (error) {
        toast(error.message || 'Could not create the folder.', 'error');
      }
    }

    async function createTextFile() {
      const name = await promptDialog({
        title: 'New text file', message: `Create a file in ${state.path}.`, label: 'File name',
        value: 'Untitled.md', placeholder: 'notes.md', confirmText: 'Create & edit', selectBase: true,
        hint: 'Use .md for Markdown, .txt for plain text, or .js for code.',
        validate: (value) => validateEntryName(value) || (state.entries.some((e) => e.name === value) ? 'A folder or file with that name already exists here.' : null),
      });
      if (name === null) return;
      const path = joinPath(state.path, name);
      const content = /\.(md|markdown)$/i.test(name) ? `# ${name.replace(/\.(md|markdown)$/i, '')}\n\n` : '';
      try {
        await api.writeContent(path, content);
        toast(`Created “${name}”.`, 'success');
        emit('fs:changed');
        ctx.openFile(path, { path, name, type: 'file', kind: kindForEntry({ name, type: 'file' }) });
      } catch (error) {
        toast(error.message || 'Could not create the file.', 'error');
      }
    }

    async function renameSelected() {
      const selected = selectedEntries();
      if (selected.length !== 1) return;
      const entry = selected[0];
      const name = await promptDialog({
        title: 'Rename', message: `Rename “${entry.name}”.`, label: 'New name', value: entry.name,
        confirmText: 'Rename', selectBase: true,
        validate: (value) => {
          const bad = validateEntryName(value);
          if (bad) return bad;
          if (value === entry.name) return null;
          return currentEntries().some((e) => e.path !== entry.path && e.name === value) ? 'An item with that name already exists here.' : null;
        },
      });
      if (name === null || name === entry.name) return;
      try {
        await api.move(entry.path, joinPath(dirname(entry.path), name));
        toast(`Renamed to “${name}”.`, 'success');
        emit('fs:changed');
      } catch (error) {
        toast(error.message || 'Could not rename this item.', 'error');
      }
    }

    async function trashSelected() {
      const selected = selectedEntries();
      if (!selected.length) return;
      if (selected.length > 1) {
        const ok = await confirmDialog({
          title: `Move ${selected.length} items to Trash?`, message: 'You can restore them later from the Trash.',
          confirmText: 'Move to Trash', danger: true, iconName: 'trash',
        });
        if (!ok) return;
      }
      let moved = 0;
      let lastError = null;
      for (const entry of selected) {
        try { await api.remove(entry.path); moved += 1; } catch (error) { lastError = error; }
      }
      if (moved) toast(`Moved ${moved} item${moved === 1 ? '' : 's'} to Trash.`, 'success');
      if (lastError) toast(lastError.message || 'Some items could not be moved to Trash.', 'error');
      state.selected = new Set();
      state.anchorIndex = null;
      emit('fs:changed');
    }

    async function handlePickedFiles(fileList) {
      const files = Array.from(fileList || []);
      fileInput.value = '';
      folderInput.value = '';
      if (!files.length) return;
      await uploadBatch(files);
    }

    async function uploadBatch(files) {
      state.uploads += 1;
      dropOverlay.querySelector('strong').textContent = `Uploading ${files.length} file${files.length === 1 ? '' : 's'}…`;
      dropOverlay.querySelector('.drop-card span:last-child').textContent = `Sending to ${state.path}`;
      root.classList.add('dropping');
      let done = 0;
      let firstError = null;
      for (const file of files) {
        const relative = file.webkitRelativePath || file.name;
        try {
          await api.upload(state.path, file, relative);
          done += 1;
        } catch (error) {
          if (!firstError) firstError = error;
        }
      }
      state.uploads = Math.max(0, state.uploads - 1);
      root.classList.remove('dropping');
      dropOverlay.querySelector('strong').textContent = 'Drop to upload';
      dropOverlay.querySelector('.drop-card span:last-child').textContent = `Files land in ${state.path}`;
      if (done === files.length) toast(`Uploaded ${done} file${done === 1 ? '' : 's'} to ${state.path}.`, 'success');
      else if (done > 0) toast(`Uploaded ${done} of ${files.length} files. ${firstError?.message || 'Some files failed.'}`, 'warning');
      else toast(firstError?.message || 'Upload failed.', 'error');
      emit('fs:changed');
    }

    // ---- Drag and drop ----
    let dragDepth = 0;
    root.addEventListener('dragenter', (event) => {
      if (!event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      dragDepth += 1;
      if (!state.uploads) root.classList.add('dropping');
    });
    root.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });
    root.addEventListener('dragleave', (event) => {
      if (!event.dataTransfer?.types?.includes('Files')) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0 && !state.uploads) root.classList.remove('dropping');
    });
    root.addEventListener('drop', (event) => {
      if (!event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      dragDepth = 0;
      if (!state.uploads) root.classList.remove('dropping');
      const files = Array.from(event.dataTransfer.files || []);
      if (files.length) uploadBatch(files);
    });

    // ---- Events from other apps ----
    const scheduleRefresh = debounce(() => { if (!destroyed) refresh(true); }, 180);
    const offFs = on('fs:changed', () => scheduleRefresh());

    buildSidebar();
    await loadPath(ctx.args.path || '/Desktop');
    renderChrome();

    return {
      onArgs(args) {
        if (args?.path) navigate(args.path);
      },
      destroy() {
        destroyed = true;
        offFs();
        scheduleRefresh.cancel();
        runSearchDebounced.cancel();
      },
    };
  },
};

export default filesApp;
