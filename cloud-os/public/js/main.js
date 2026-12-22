import { api, setCsrfToken } from './api.js';
import { icon } from './icons.js';
import {
  h, mount, clear, iconEl, brandEl, toast, promptDialog, showContextMenu, formatBytes, formatClock,
  formatLongDate, joinPath, dirname, normalizePath, kindForEntry, fileVisual, downloadPath, on, emit,
  validateEntryName, debounce,
} from './ui.js';
import { CirrusWM } from './wm.js';
import { getAppModule } from './apps/index.js';
import {
  CORE_IDS, OPTIONAL_IDS, DOCK_ORDER, getAppMeta, OPTIONAL_APPS,
} from './apps/catalog.js';
import { createLauncher } from './launcher.js';
import { createSpotlight, MOD_KEY_LABEL } from './spotlight.js';

const DEFAULT_PREFS = { wallpaper: 'dawn', accent: 'amber', clock24: false, profileName: '' };
const WALLPAPERS = new Set(['dawn', 'fjord', 'ember', 'meadow', 'midnight']);
const ACCENTS = new Set(['amber', 'sky', 'rose', 'mint', 'gold']);

const bootEl = document.getElementById('boot');
const authEl = document.getElementById('auth');
const desktopEl = document.getElementById('desktop');
const desktopArea = document.getElementById('desktop-area');
const iconsEl = document.getElementById('desktop-icons');
const layerEl = document.getElementById('windows-layer');
const dockEl = document.getElementById('dock');
const topbarTitleEl = document.getElementById('topbar-title');
const clockTimeEl = document.getElementById('clock-time');
const clockDateEl = document.getElementById('clock-date');
const topSearchBtn = document.getElementById('open-search');
const brandBtn = document.getElementById('brand-btn');
const userBtn = document.getElementById('user-btn');
const avatarEl = document.getElementById('avatar-initial');
const userNameEl = document.getElementById('user-name');
const desktopUploadInput = document.getElementById('desktop-upload');

const state = {
  user: null,
  prefs: { ...DEFAULT_PREFS },
  installed: new Set(CORE_IDS),
  desktopEntries: [],
  desktopSelected: null,
  desktopError: null,
  authMode: 'login',
  desktopActive: false,
  bootDone: false,
  lastUsername: '',
};

let wm = null;
let launcher = null;
let spotlight = null;
let clockTimer = null;
let desktopSeq = 0;

// ---------------------------------------------------------------------------
// Preferences, clock and profile chrome
// ---------------------------------------------------------------------------
function sanitizePrefs(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    wallpaper: WALLPAPERS.has(source.wallpaper) ? source.wallpaper : DEFAULT_PREFS.wallpaper,
    accent: ACCENTS.has(source.accent) ? source.accent : DEFAULT_PREFS.accent,
    clock24: Boolean(source.clock24),
    profileName: typeof source.profileName === 'string' ? source.profileName.slice(0, 60) : '',
  };
}

function displayName() {
  return (state.prefs.profileName || state.user?.username || 'C').trim();
}

function applyPrefs() {
  desktopEl.dataset.wallpaper = state.prefs.wallpaper || 'dawn';
  desktopEl.dataset.accent = state.prefs.accent || 'amber';
  const name = displayName();
  if (avatarEl) avatarEl.textContent = (name.charAt(0) || 'C').toUpperCase();
  if (userNameEl) userNameEl.textContent = name;
  if (userBtn) userBtn.setAttribute('aria-label', `Account menu for ${name}`);
  updateClock();
}

function updateClock() {
  const now = new Date();
  if (clockTimeEl) clockTimeEl.textContent = formatClock(now, state.prefs.clock24);
  if (clockDateEl) clockDateEl.textContent = formatLongDate(now);
}

function startClock() {
  if (clockTimer) clearInterval(clockTimer);
  updateClock();
  clockTimer = window.setInterval(updateClock, 15000);
}

function stopClock() {
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
}

function updateSearchHint() {
  const kbd = document.getElementById('search-kbd');
  if (kbd) kbd.textContent = MOD_KEY_LABEL;
  if (topSearchBtn) {
    topSearchBtn.title = `Search files and apps (${MOD_KEY_LABEL})`;
    topSearchBtn.setAttribute('aria-label', `Search files and apps (${MOD_KEY_LABEL})`);
  }
}

async function updatePrefs(patch) {
  const previous = state.prefs;
  state.prefs = sanitizePrefs({ ...state.prefs, ...patch });
  applyPrefs();
  emit('prefs:changed');
  launcher?.refresh();
  try {
    const response = await api.prefs.update(patch);
    if (response && response.prefs) {
      state.prefs = sanitizePrefs({ ...DEFAULT_PREFS, ...response.prefs });
      applyPrefs();
      emit('prefs:changed');
      launcher?.refresh();
    }
    return state.prefs;
  } catch (error) {
    state.prefs = previous;
    applyPrefs();
    emit('prefs:changed');
    launcher?.refresh();
    toast(error.message || 'That setting could not be saved.', 'error');
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Apps, files and the window manager
// ---------------------------------------------------------------------------
function setupWindowManager() {
  if (wm) {
    try { wm.destroy(); } catch { /* noop */ }
    wm = null;
  }
  wm = new CirrusWM({
    layer: layerEl,
    getAppModule,
    getAppMeta,
    onChange: syncWMState,
    onActiveChange: syncWMState,
    contextFactory: (base) => ({
      ...base,
      openApp,
      openFile,
      getPrefs: () => state.prefs,
      setPrefs: updatePrefs,
      getUser: () => state.user,
      getInstalledApps: () => Array.from(state.installed),
      signOut,
    }),
  });
  syncWMState();
}

function syncWMState() {
  updateDockState();
  if (topbarTitleEl) {
    const active = wm ? wm.getActiveWindow() : null;
    topbarTitleEl.textContent = active ? active.title : 'Desktop';
  }
}

function openApp(appId, args = {}) {
  const meta = getAppMeta(appId);
  const module = getAppModule(appId);
  if (!meta || !module || meta.hidden || !wm) return null;
  if (OPTIONAL_IDS.includes(appId) && !state.installed.has(appId)) {
    toast(`Install ${meta.name} from App Center to open it.`, 'info');
    return null;
  }
  return wm.api.open(appId, { args: args || {} });
}

function openFile(path, entry = null) {
  if (!wm) return null;
  const name = entry?.name || path.slice(path.lastIndexOf('/') + 1);
  const type = entry?.type === 'folder' ? 'folder' : 'file';
  const kind = entry?.kind || kindForEntry({ name, type });
  if (type === 'folder') return openApp('files', { path });
  if (kind === 'text' || kind === 'code') {
    const existing = wm.api.windowsFor('editor').find((win) => win.args?.path === path);
    if (existing) { wm.api.focus(existing.id); return existing.id; }
    return openApp('editor', { path });
  }
  if (kind === 'image') return wm.api.open('photos', { args: { path } });
  if (kind === 'audio') return wm.api.open('music', { args: { path } });
  if (kind === 'video') return wm.api.open('video', { args: { path, name, size: entry?.size } });
  if (kind === 'pdf') return wm.api.open('pdf', { args: { path, name, size: entry?.size } });
  downloadPath(path);
  toast(`Downloading ${name}`, 'info');
  return null;
}

async function signOut() {
  try { await api.logout(); } catch { /* still leave the desktop */ }
  setCsrfToken('');
  sessionStorage.removeItem('cirrus:autoopened');
  sessionStorage.removeItem('cirrus:welcome');
  window.location.reload();
}

function handleDockApp(appId) {
  if (!state.installed.has(appId) || !wm) return;
  wm.api.handleDockClick(appId);
  updateDockState();
}

function buildDock() {
  if (!dockEl) return;
  clear(dockEl);
  const launcherBtn = h('button', {
    class: 'dock-app dock-launcher', id: 'dock-launcher', type: 'button', title: 'Apps and recent files', 'aria-label': 'Open app launcher',
    onClick: () => { launcher?.toggle(); },
  },
    h('span', { class: 'dock-launcher-ico', html: icon('grid', 22) }),
    h('span', { class: 'dock-tooltip' }, 'Apps'),
  );
  dockEl.append(launcherBtn, h('span', { class: 'dock-sep', 'aria-hidden': 'true' }));
  for (const id of DOCK_ORDER) {
    const meta = getAppMeta(id);
    if (!meta || meta.hidden || !state.installed.has(id)) continue;
    dockEl.append(h('button', {
      class: 'dock-app', type: 'button', dataset: { app: id }, 'aria-label': meta.name,
      onClick: () => handleDockApp(id),
    },
      h('span', { class: `app-tile dock-tile tone-${meta.tone}`, html: icon(meta.icon, 25) }),
      h('span', { class: 'dock-tooltip' }, meta.name),
      h('span', { class: 'dock-dot', 'aria-hidden': 'true' }),
    ));
  }
  dockEl.append(h('span', { class: 'dock-sep', 'aria-hidden': 'true' }));
  dockEl.append(h('button', {
    class: 'dock-app dock-showdesktop', type: 'button', title: 'Show desktop', 'aria-label': 'Show desktop',
    onClick: () => { if (wm) { wm.api.toggleShowDesktop(); updateDockState(); } },
  },
    h('span', { class: 'dock-showdesktop-ico', html: icon('monitor', 21) }),
    h('span', { class: 'dock-tooltip' }, 'Show desktop'),
  ));
  updateDockState();
}

function updateDockState() {
  if (!dockEl) return;
  const active = wm ? wm.getActiveWindow() : null;
  for (const btn of dockEl.querySelectorAll('.dock-app[data-app]')) {
    const id = btn.dataset.app;
    const windows = wm ? wm.api.windowsFor(id) : [];
    const isActive = Boolean(active && active.appId === id);
    btn.classList.toggle('running', windows.length > 0);
    btn.classList.toggle('active', isActive);
    if (windows.length) btn.setAttribute('aria-label', `${getAppMeta(id)?.name || id} — ${windows.length} open window${windows.length === 1 ? '' : 's'}`);
  }
}

// ---------------------------------------------------------------------------
// Desktop icons and desktop actions
// ---------------------------------------------------------------------------
function sortEntries(entries) {
  return [...entries].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

async function loadDesktopEntries() {
  const token = ++desktopSeq;
  try {
    const data = await api.list('/Desktop');
    if (token !== desktopSeq || !state.desktopActive) return;
    state.desktopEntries = sortEntries(data.entries || []);
    state.desktopError = null;
    if (state.desktopSelected && !state.desktopEntries.some((entry) => entry.path === state.desktopSelected)) state.desktopSelected = null;
    renderDesktopIcons();
  } catch (error) {
    if (token !== desktopSeq || !state.desktopActive) return;
    state.desktopEntries = [];
    state.desktopError = error.status === 404 ? 'The Desktop folder is missing. Open Files to create or upload something.' : (error.message || 'The Desktop folder could not be loaded.');
    renderDesktopIcons();
  }
}

function updateDesktopSelection() {
  for (const node of iconsEl.querySelectorAll('.desk-icon')) {
    const active = node.dataset.path === state.desktopSelected;
    node.classList.toggle('selected', active);
    node.setAttribute('aria-pressed', String(active));
  }
}

function selectDesktopIcon(path) {
  state.desktopSelected = path;
  updateDesktopSelection();
}

function clearDesktopSelection() {
  if (state.desktopSelected === null) return;
  state.desktopSelected = null;
  updateDesktopSelection();
}

function renderDesktopIcons() {
  if (!iconsEl) return;
  clear(iconsEl);
  if (state.desktopError) {
    iconsEl.append(h('div', { class: 'desktop-empty desktop-error' },
      h('span', { class: 'desktop-empty-ico', html: iconEl('alert-triangle', 22).outerHTML }),
      h('span', {}, state.desktopError),
    ));
    return;
  }
  if (!state.desktopEntries.length) {
    iconsEl.append(h('div', { class: 'desktop-empty' },
      h('span', { class: 'desktop-empty-ico', html: iconEl('sparkles', 22).outerHTML }),
      h('strong', {}, 'A clear desktop, a fresh start'),
      h('span', {}, 'Drop files here, or right-click anywhere to create a folder.'),
    ));
    return;
  }
  for (const entry of state.desktopEntries) {
    const kind = kindForEntry(entry);
    const visual = fileVisual(entry);
    let tile;
    if (kind === 'image') {
      const img = h('img', { class: 'desk-thumb', src: `/api/files/content?path=${encodeURIComponent(entry.path)}&inline=1`, alt: '', loading: 'lazy', draggable: false });
      img.addEventListener('error', () => img.remove());
      tile = h('span', { class: `desk-tile tone-${visual.tone}` },
        h('span', { class: 'desk-glyph', html: iconEl(visual.icon, 28).outerHTML }), img);
    } else {
      tile = h('span', { class: `desk-tile tone-${visual.tone}` },
        h('span', { class: 'desk-glyph', html: iconEl(visual.icon, 28).outerHTML }));
    }
    const btn = h('button', {
      class: `desk-icon${state.desktopSelected === entry.path ? ' selected' : ''}`, type: 'button', role: 'listitem',
      dataset: { path: entry.path }, 'aria-pressed': String(state.desktopSelected === entry.path),
      title: `${entry.name}\n${entry.type === 'folder' ? 'Folder' : formatBytes(entry.size)}`,
    },
      tile,
      h('span', { class: 'desk-name' }, entry.name),
      entry.starred ? h('span', { class: 'desk-star', html: iconEl('star_filled', 11).outerHTML }) : null,
    );
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      selectDesktopIcon(entry.path);
    });
    btn.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      openDesktopEntry(entry);
    });
    btn.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); openDesktopEntry(entry); }
      else if (event.key === 'Delete') { event.preventDefault(); desktopTrashEntry(entry); }
      else if (event.key === 'F2') { event.preventDefault(); desktopRenameEntry(entry); }
    });
    iconsEl.append(btn);
  }
}

function openDesktopEntry(entry) {
  if (entry.type === 'folder') { openApp('files', { path: entry.path }); return; }
  openFile(entry.path, entry);
}

async function desktopCreateFolder() {
  const name = await promptDialog({
    title: 'New folder', message: 'Create a folder on your Desktop.', label: 'Folder name', value: 'New folder',
    confirmText: 'Create folder', selectBase: true,
    validate: (value) => validateEntryName(value) || (state.desktopEntries.some((entry) => entry.name === value) ? 'An item with that name already exists on your Desktop.' : null),
  });
  if (name === null) return;
  try {
    await api.createFolder(joinPath('/Desktop', name));
    toast(`Created folder “${name}”.`, 'success');
    emit('fs:changed');
  } catch (error) {
    toast(error.message || 'The folder could not be created.', 'error');
  }
}

async function desktopCreateFile() {
  const name = await promptDialog({
    title: 'New document', message: 'Create a Markdown document on your Desktop.', label: 'File name', value: 'Note.md',
    confirmText: 'Create & edit', selectBase: true,
    validate: (value) => validateEntryName(value) || (state.desktopEntries.some((entry) => entry.name === value) ? 'An item with that name already exists on your Desktop.' : null),
  });
  if (name === null) return;
  const finalName = /\.(md|markdown|txt|js|json|css|html)$/i.test(name) ? name : `${name}.md`;
  const path = joinPath('/Desktop', finalName);
  const content = /\.(md|markdown)$/i.test(finalName) ? `# ${finalName.replace(/\.(md|markdown)$/i, '')}\n\n` : '';
  try {
    await api.writeContent(path, content);
    toast(`Created “${finalName}”.`, 'success');
    emit('fs:changed');
    openFile(path, { path, name: finalName, type: 'file', kind: kindForEntry({ name: finalName, type: 'file' }) });
  } catch (error) {
    toast(error.message || 'The document could not be created.', 'error');
  }
}

async function desktopRenameEntry(entry) {
  const name = await promptDialog({
    title: 'Rename', message: `Rename “${entry.name}”.`, label: 'New name', value: entry.name, confirmText: 'Rename', selectBase: true,
    validate: (value) => validateEntryName(value) || (value !== entry.name && state.desktopEntries.some((item) => item.path !== entry.path && item.name === value) ? 'An item with that name already exists on your Desktop.' : null),
  });
  if (name === null || name === entry.name) return;
  try {
    await api.move(entry.path, joinPath('/Desktop', name));
    toast(`Renamed to “${name}”.`, 'success');
    emit('fs:changed');
  } catch (error) {
    toast(error.message || 'This item could not be renamed.', 'error');
  }
}

async function desktopTrashEntry(entry) {
  try {
    await api.remove(entry.path);
    toast(`Moved “${entry.name}” to Trash.`, 'success');
    emit('fs:changed');
  } catch (error) {
    toast(error.message || 'This item could not be moved to Trash.', 'error');
  }
}

async function uploadToDesktop(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const progress = toast(`Uploading ${files.length} file${files.length === 1 ? '' : 's'} to your Desktop…`, 'info', { timeout: 0, title: 'Uploading' });
  let done = 0;
  let firstError = null;
  for (const file of files) {
    try { await api.upload('/Desktop', file, file.name); done += 1; }
    catch (error) { if (!firstError) firstError = error; }
  }
  progress.close();
  if (done === files.length) toast(`Uploaded ${done} file${done === 1 ? '' : 's'} to your Desktop.`, 'success');
  else if (done > 0) toast(`Uploaded ${done} of ${files.length} files. ${firstError?.message || 'Some files failed.'}`, 'warning');
  else toast(firstError?.message || 'The upload failed.', 'error');
  emit('fs:changed');
}

function desktopEntryMenu(entry) {
  const kind = kindForEntry(entry);
  const openLabel = entry.type === 'folder' ? 'Open folder' : ['text', 'code'].includes(kind) ? 'Open in Editor' : kind === 'image' ? 'Open in Photos' : kind === 'audio' ? 'Play in Music' : 'Open';
  return [
    { label: openLabel, icon: entry.type === 'folder' ? 'folder-open' : 'external-link', action: () => openDesktopEntry(entry) },
    entry.type === 'file' ? { label: 'Download', icon: 'download', action: () => downloadPath(entry.path) } : null,
    { separator: true },
    { label: 'Rename', icon: 'pencil', shortcut: 'F2', action: () => desktopRenameEntry(entry) },
    { label: 'Move to Trash', icon: 'trash', danger: true, shortcut: 'Del', action: () => desktopTrashEntry(entry) },
  ].filter(Boolean);
}

function desktopMenu() {
  return [
    { label: 'New folder', icon: 'folder-plus', action: desktopCreateFolder },
    { label: 'New document', icon: 'file-plus', action: desktopCreateFile },
    { label: 'Upload files', icon: 'upload', action: () => desktopUploadInput?.click() },
    { separator: true },
    { label: 'Open Terminal', icon: 'terminal', action: () => openApp('terminal') },
    { label: 'Open App Center', icon: 'app-center', action: () => openApp('app-center') },
    { label: 'Change wallpaper', icon: 'image', action: () => openApp('settings') },
    { separator: true },
    { label: 'Refresh desktop', icon: 'refresh', shortcut: 'F5', action: () => { loadDesktopEntries(); toast('Desktop refreshed.', 'info', { timeout: 1600 }); } },
  ];
}

// ---------------------------------------------------------------------------
// Auth screen
// ---------------------------------------------------------------------------
function showAuthError(el, message) {
  el.textContent = message;
  el.hidden = false;
}

function renderAuth(mode, notice = '') {
  const isSetup = mode === 'setup';
  document.title = isSetup ? 'Welcome to Cirrus' : 'Sign in — Cirrus';
  authEl.className = 'auth';

  const submitLabel = isSetup ? 'Create my cloud' : 'Sign in';
  const usernameInput = h('input', {
    class: 'auth-input', id: 'auth-username', name: 'username', type: 'text', autocomplete: 'username',
    autocapitalize: 'none', spellcheck: false, maxlength: 32, required: true, placeholder: isSetup ? 'Choose a username' : 'Your username',
    value: state.lastUsername || '',
  });
  const passwordInput = h('input', {
    class: 'auth-input', id: 'auth-password', name: 'password', type: 'password',
    autocomplete: isSetup ? 'new-password' : 'current-password', maxlength: 200, required: true,
    placeholder: isSetup ? 'At least 8 characters' : 'Your password',
  });
  let confirmInput = null;
  if (isSetup) {
    confirmInput = h('input', {
      class: 'auth-input', id: 'auth-confirm', name: 'confirm-password', type: 'password',
      autocomplete: 'new-password', maxlength: 200, required: true, placeholder: 'Type it once more',
    });
  }

  function makePasswordToggle(input) {
    const toggle = h('button', {
      class: 'auth-eye', type: 'button', 'aria-label': 'Show password', 'aria-pressed': 'false',
      html: iconEl('eye', 18).outerHTML,
    });
    toggle.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.innerHTML = iconEl(show ? 'eye-off' : 'eye', 18).outerHTML;
      toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      toggle.setAttribute('aria-pressed', String(show));
      input.focus({ preventScroll: true });
    });
    return toggle;
  }

  function textField({ id, label, input, fieldIcon }) {
    return h('div', { class: 'auth-field' },
      h('label', { class: 'auth-label', for: id }, label),
      h('div', { class: 'auth-input-wrap' },
        h('span', { class: 'auth-input-ico', html: iconEl(fieldIcon, 17).outerHTML }),
        input,
      ),
    );
  }

  function passwordField({ id, label, input, fieldIcon }) {
    return h('div', { class: 'auth-field' },
      h('label', { class: 'auth-label', for: id }, label),
      h('div', { class: 'auth-input-wrap' },
        h('span', { class: 'auth-input-ico', html: iconEl(fieldIcon, 17).outerHTML }),
        input,
        makePasswordToggle(input),
      ),
    );
  }

  const errorEl = h('div', { class: 'auth-error', role: 'alert', hidden: true });
  const submitBtn = h('button', { class: 'auth-submit', type: 'submit' },
    h('span', { class: 'auth-submit-label' }, submitLabel),
    h('span', { class: 'auth-submit-ico', html: iconEl('arrow-right', 18).outerHTML }),
  );

  const form = h('form', { class: 'auth-form', novalidate: true, autocomplete: 'on' },
    notice ? h('div', { class: 'auth-notice', role: 'status' },
      h('span', { class: 'auth-notice-ico', html: iconEl('info', 17).outerHTML }), h('span', {}, notice)) : null,
    errorEl,
    textField({ id: 'auth-username', label: 'Username', input: usernameInput, fieldIcon: 'user' }),
    passwordField({ id: 'auth-password', label: 'Password', input: passwordInput, fieldIcon: 'lock' }),
    isSetup ? passwordField({ id: 'auth-confirm', label: 'Confirm password', input: confirmInput, fieldIcon: 'shield' }) : null,
    isSetup ? h('p', { class: 'auth-hint' }, 'Use 8 or more characters; a short passphrase works well. This first account owns the cloud and can change the password later in Settings.') : null,
    submitBtn,
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorEl.hidden = true;
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    let problem = '';
    let focusTarget = null;

    if (isSetup) {
      if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
        problem = 'Choose a username with 3–32 letters, numbers, dots, dashes or underscores.';
        focusTarget = usernameInput;
      } else if (password.length < 8) {
        problem = 'Your password needs at least 8 characters.';
        focusTarget = passwordInput;
      } else if (password.length > 200) {
        problem = 'Keep your password under 200 characters.';
        focusTarget = passwordInput;
      } else if (password !== confirmInput.value) {
        problem = 'The two passwords do not match. Try typing them again.';
        focusTarget = confirmInput;
      }
    } else if (!username || !password) {
      problem = 'Enter your username and password to sign in.';
      focusTarget = !username ? usernameInput : passwordInput;
    }

    if (problem) {
      showAuthError(errorEl, problem);
      focusTarget?.focus();
      return;
    }

    const labelEl = submitBtn.querySelector('.auth-submit-label');
    submitBtn.disabled = true;
    submitBtn.classList.add('is-busy');
    labelEl.textContent = isSetup ? 'Creating your cloud…' : 'Signing in…';
    state.lastUsername = username;
    try {
      const response = isSetup ? await api.setup(username, password) : await api.login(username, password);
      setCsrfToken(response.csrfToken);
      state.user = response.user;
      await enterDesktop();
    } catch (error) {
      let message = error.message || 'Something went wrong. Please try again.';
      if (error.status === 401) message = 'That username and password do not match. Check them and try again.';
      else if (error.status === 409) message = 'This Cirrus server already has an owner account. Refresh the page to sign in.';
      else if (error.status === 429) {
        const seconds = Number(error.retryAfter);
        message = Number.isFinite(seconds) && seconds > 0 ? `Too many attempts. Try again in ${seconds} seconds.` : 'Too many attempts. Wait a few minutes and try again.';
      }
      showAuthError(errorEl, message);
      submitBtn.disabled = false;
      submitBtn.classList.remove('is-busy');
      labelEl.textContent = submitLabel;
      passwordInput.value = '';
      if (confirmInput) confirmInput.value = '';
      passwordInput.focus();
    }
  });

  const hero = h('section', { class: 'auth-hero' },
    h('div', { class: 'auth-brand' },
      h('span', { class: 'auth-brand-mark', html: brandEl(36).outerHTML }),
      h('span', { class: 'auth-brand-name' }, 'Cirrus'),
    ),
    h('div', { class: 'auth-hero-inner' },
      h('p', { class: 'eyebrow auth-eyebrow' }, 'YOUR PRIVATE CLOUD COMPUTER'),
      h('h1', { class: 'auth-headline' },
        'Everything you need,', h('br'), h('em', {}, 'under your own sky.'),
      ),
      h('p', { class: 'auth-lede' }, 'Files, notes, music and everyday tools in one calm desktop. You host it. You own it. Open it from any browser.'),
      h('div', { class: 'auth-points' },
        h('div', { class: 'auth-point' },
          h('span', { class: 'auth-point-ico', html: iconEl('shield', 18).outerHTML }),
          h('div', null, h('strong', {}, 'Private by design'), h('span', {}, 'Your files never leave your server.')),
        ),
        h('div', { class: 'auth-point' },
          h('span', { class: 'auth-point-ico', html: iconEl('cloud', 18).outerHTML }),
          h('div', null, h('strong', {}, 'Runs on your own machine'), h('span', {}, 'Self-hosted with a single container.')),
        ),
        h('div', { class: 'auth-point' },
          h('span', { class: 'auth-point-ico', html: iconEl('sparkles', 18).outerHTML }),
          h('div', null, h('strong', {}, 'Feels like a desktop'), h('span', {}, 'Windows, dock, apps and shortcuts.')),
        ),
      ),
    ),
    h('div', { class: 'auth-hero-foot' },
      h('span', { class: 'auth-foot-dot', 'aria-hidden': 'true' }),
      'Open source · No tracking · Built for your own server',
    ),
    h('div', { class: 'auth-orbit orbit-one', 'aria-hidden': 'true' }),
    h('div', { class: 'auth-orbit orbit-two', 'aria-hidden': 'true' }),
  );

  const card = h('section', { class: 'auth-panel', 'aria-label': isSetup ? 'Create your account' : 'Sign in' },
    h('div', { class: 'auth-card' },
      h('div', { class: 'auth-card-kicker' }, isSetup ? 'FIRST LIGHT' : 'WELCOME BACK'),
      h('h2', { class: 'auth-card-title' }, isSetup ? 'Create your private cloud' : 'Step back into your cloud'),
      h('p', { class: 'auth-card-sub' }, isSetup
        ? 'Pick the owner username and password for this server. It takes a moment, and everything stays on your machine.'
        : 'Sign in to open your desktop, files and apps from wherever you are.'),
      form,
      h('div', { class: 'auth-card-foot' },
        h('span', { class: 'auth-card-foot-ico', html: iconEl('lock', 14).outerHTML }),
        isSetup ? 'You can change your password any time in Settings.' : 'Sessions last up to 30 days. Lock & sign out on shared devices.',
      ),
    ),
  );

  mount(authEl, h('div', { class: 'auth-shell' }, hero, card));
  window.setTimeout(() => {
    if (authEl.classList.contains('hidden')) return;
    if (isSetup && !usernameInput.value) usernameInput.focus({ preventScroll: true });
    else if (!isSetup && usernameInput.value) passwordInput.focus({ preventScroll: true });
    else usernameInput.focus({ preventScroll: true });
  }, 80);
}

function showAuth(mode, notice = '') {
  state.authMode = mode;
  state.desktopActive = false;
  launcher?.close();
  spotlight?.close();
  stopClock();
  desktopEl.classList.add('hidden');
  bootEl.classList.add('hidden');
  authEl.classList.remove('hidden');
  renderAuth(mode, notice);
}

function handleUnauthorized() {
  if (!state.desktopActive) return;
  state.desktopActive = false;
  state.desktopSelected = null;
  state.desktopEntries = [];
  if (wm) {
    try { wm.destroy(); } catch { /* noop */ }
    wm = null;
  }
  showAuth('login', 'Your session ended. Sign in again to continue.');
  toast('Your session ended. Sign in again to continue.', 'info');
  if (authEl.scrollTop) authEl.scrollTop = 0;
}

async function enterDesktop() {
  const [appsResult, prefsResult] = await Promise.allSettled([api.apps.get(), api.prefs.get()]);
  if (appsResult.status === 'fulfilled' && appsResult.value) {
    state.installed = new Set([...CORE_IDS, ...(appsResult.value.installed || [])]);
  } else {
    state.installed = new Set(CORE_IDS);
  }
  if (prefsResult.status === 'fulfilled' && prefsResult.value) {
    state.prefs = sanitizePrefs(prefsResult.value.prefs || {});
  } else {
    state.prefs = sanitizePrefs({});
  }
  state.desktopEntries = [];
  state.desktopSelected = null;
  state.desktopError = null;
  state.desktopActive = true;
  state.bootDone = true;

  bootEl.classList.add('hidden');
  authEl.classList.add('hidden');
  desktopEl.classList.remove('hidden');
  document.title = 'Cirrus — your private cloud computer';

  applyPrefs();
  setupWindowManager();
  buildDock();
  updateSearchHint();
  startClock();
  clear(iconsEl);
  await loadDesktopEntries();

  if (wm && launcher) launcher.refresh();

  if (!sessionStorage.getItem('cirrus:autoopened')) {
    sessionStorage.setItem('cirrus:autoopened', '1');
    window.setTimeout(() => { if (state.desktopActive) openApp('files', { path: '/Desktop' }); }, 200);
  }
  if (!sessionStorage.getItem('cirrus:welcome')) {
    sessionStorage.setItem('cirrus:welcome', '1');
    window.setTimeout(() => {
      if (!state.desktopActive) return;
      toast(`Press ${MOD_KEY_LABEL} to search files and apps. Right-click the desktop to create or upload files.`, 'info', { title: `Welcome, ${displayName()}` });
    }, 1100);
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
function showBootError(error) {
  const retry = h('button', {
    class: 'btn btn-primary', type: 'button', html: `${iconEl('refresh', 16).outerHTML}<span>Try again</span>`,
    onClick: () => {
      mount(bootEl, h('span', { class: 'boot-mark', html: brandEl(46).outerHTML }), h('span', { class: 'boot-name' }, 'Cirrus'), h('span', { class: 'boot-status' }, h('span', { class: 'spinner' }), 'Waking your cloud…'));
      boot();
    },
  });
  bootEl.classList.remove('hidden');
  authEl.classList.add('hidden');
  desktopEl.classList.add('hidden');
  mount(bootEl, h('div', { class: 'boot-error' },
    h('span', { class: 'boot-mark', html: brandEl(46).outerHTML }),
    h('h1', {}, 'Cirrus could not wake up'),
    h('p', {}, error?.message || 'The server did not answer. Check that it is running and try again.'),
    retry,
  ));
}

async function boot() {
  bootEl.classList.remove('hidden');
  authEl.classList.add('hidden');
  desktopEl.classList.add('hidden');
  let status;
  try {
    status = await api.status();
  } catch (error) {
    showBootError(error);
    return;
  }
  if (status.needsSetup) { showAuth('setup'); return; }
  if (status.authenticated) {
    try {
      const me = await api.me();
      setCsrfToken(me.csrfToken);
      state.user = me.user;
      state.lastUsername = me.user?.username || '';
      await enterDesktop();
      return;
    } catch (error) {
      if (error.status !== 401) { showBootError(error); return; }
    }
  }
  showAuth('login');
}

// ---------------------------------------------------------------------------
// Static wiring
// ---------------------------------------------------------------------------
function wireStaticEvents() {
  window.addEventListener('cirrus:unauthorized', handleUnauthorized);

  if (brandBtn) brandBtn.addEventListener('click', () => launcher?.toggle());
  if (topSearchBtn) topSearchBtn.addEventListener('click', () => spotlight?.open());
  if (userBtn) {
    userBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      const rect = userBtn.getBoundingClientRect();
      showContextMenu(rect.right - 232, rect.bottom + 8, [
        { label: displayName(), icon: 'user', disabled: true },
        { separator: true },
        { label: 'Settings', icon: 'settings', action: () => openApp('settings') },
        { label: 'App Center', icon: 'app-center', action: () => openApp('app-center') },
        { label: 'Search files and apps', icon: 'search', shortcut: MOD_KEY_LABEL, action: () => spotlight?.open() },
        { separator: true },
        { label: 'Lock & sign out', icon: 'lock', danger: true, action: () => signOut() },
      ]);
    });
  }

  if (desktopArea) {
    desktopArea.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      if (event.target.closest('.desk-icon, .window, .desktop-empty, button, a, input')) return;
      clearDesktopSelection();
    });
    desktopArea.addEventListener('contextmenu', (event) => {
      if (event.target.closest('.window')) return;
      event.preventDefault();
      const iconNode = event.target.closest('.desk-icon');
      if (iconNode) {
        const entry = state.desktopEntries.find((item) => item.path === iconNode.dataset.path);
        if (entry) {
          selectDesktopIcon(entry.path);
          showContextMenu(event.clientX, event.clientY, desktopEntryMenu(entry));
          return;
        }
      }
      showContextMenu(event.clientX, event.clientY, desktopMenu());
    });
    desktopArea.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.types?.includes('Files')) return;
      if (event.target.closest('.window')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      desktopEl.classList.add('desktop-dropping');
    });
    desktopArea.addEventListener('dragleave', (event) => {
      if (!event.relatedTarget || !desktopArea.contains(event.relatedTarget)) desktopEl.classList.remove('desktop-dropping');
    });
    desktopArea.addEventListener('drop', (event) => {
      desktopEl.classList.remove('desktop-dropping');
      if (event.target.closest('.window')) return;
      if (!event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer.files || []);
      if (files.length) uploadToDesktop(files);
    });
    desktopArea.addEventListener('keydown', (event) => {
      if (event.key === 'F5') { event.preventDefault(); loadDesktopEntries(); toast('Desktop refreshed.', 'info', { timeout: 1600 }); }
    });
  }

  if (desktopUploadInput) {
    desktopUploadInput.addEventListener('change', async () => {
      const files = Array.from(desktopUploadInput.files || []);
      desktopUploadInput.value = '';
      await uploadToDesktop(files);
    });
  }

  on('fs:changed', () => {
    if (!state.desktopActive) return;
    scheduleDesktopRefresh();
  });

  on('apps:changed', async (detail) => {
    if (Array.isArray(detail?.installed)) {
      state.installed = new Set([...CORE_IDS, ...detail.installed]);
    } else {
      try { state.installed = new Set([...CORE_IDS, ...((await api.apps.get()).installed || [])]); } catch { /* keep current */ }
    }
    buildDock();
    launcher?.refresh();
    if (wm) {
      for (const app of OPTIONAL_APPS) {
        if (!state.installed.has(app.id)) await wm.closeForApp(app.id);
      }
    }
    syncWMState();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'F5' && state.desktopActive && !document.querySelector('.modal-backdrop')) {
      // Refresh only when the desktop itself has focus; apps keep their own F5 behavior.
      const active = document.activeElement;
      if (!active || active === document.body || active === desktopArea || active === iconsEl) {
        event.preventDefault();
        loadDesktopEntries();
      }
    }
  });
}

const scheduleDesktopRefresh = debounce(() => { if (state.desktopActive) loadDesktopEntries(); }, 200);

function initializeOverlays() {
  launcher = createLauncher({
    desktopEl,
    getUser: () => state.user,
    getPrefs: () => state.prefs,
    getInstalled: () => Array.from(state.installed),
    openApp,
    openFile,
    openAppCenter: () => openApp('app-center'),
    signOut,
    openSearch: (initialQuery) => spotlight?.open(initialQuery || ''),
  });
  spotlight = createSpotlight({
    openApp,
    openFile,
    getInstalled: () => Array.from(state.installed),
  });
}

wireStaticEvents();
initializeOverlays();
boot();
