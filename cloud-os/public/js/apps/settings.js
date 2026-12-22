import { api } from '../api.js';
import {
  h, mount, iconEl, brandEl, toast, formatBytes, on, debounce, setBusy,
} from '../ui.js';

const WALLPAPERS = [
  { id: 'dawn', name: 'Alpine Dawn' },
  { id: 'fjord', name: 'Deep Fjord' },
  { id: 'ember', name: 'Ember Ridge' },
  { id: 'meadow', name: 'Meadow Mist' },
  { id: 'midnight', name: 'Polar Night' },
];

const ACCENTS = [
  { id: 'amber', name: 'Amber' },
  { id: 'sky', name: 'Sky' },
  { id: 'rose', name: 'Rose' },
  { id: 'mint', name: 'Mint' },
  { id: 'gold', name: 'Gold' },
];

export const settingsApp = {
  name: 'Settings',
  multi: false,

  async mount(ctx) {
    const state = { destroyed: false, storage: null, savingName: false };

    const root = h('div', { class: 'app settings-app' });
    const inner = h('div', { class: 'settings-inner' });
    const scroll = h('div', { class: 'settings-scroll' }, inner);
    mount(ctx.root, root);
    root.append(scroll);

    // ---------- Header ----------
    inner.append(h('header', { class: 'settings-head' },
      h('span', { class: 'eyebrow' }, 'PREFERENCES'),
      h('h2', { class: 'settings-title' }, 'Settings'),
      h('p', { class: 'settings-lead' }, 'Shape your desktop, tidy your profile and keep your account secure.'),
    ));

    // ---------- Profile ----------
    const username = ctx.getUser().username;
    const avatarEl = h('span', { class: 'settings-avatar' }, 'C');
    const nameInput = h('input', {
      class: 'input', type: 'text', autocomplete: 'name', maxlength: 60, placeholder: username, 'aria-label': 'Display name',
    });
    const saveNameBtn = h('button', {
      class: 'btn btn-primary btn-compact', type: 'submit',
      html: `${iconEl('check', 16).outerHTML}<span>Save name</span>`,
    });
    const nameForm = h('form', { class: 'settings-form-inline', novalidate: true },
      h('label', { class: 'field' },
        h('span', { class: 'field-label' }, 'Display name'),
        nameInput,
        h('span', { class: 'field-hint' }, `Shown on the desktop and in the launcher. You sign in as @${username}.`),
      ),
      saveNameBtn,
    );
    nameForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const value = nameInput.value.trim();
      if (!value) { toast('Enter a display name first.', 'info'); nameInput.focus(); return; }
      if (state.savingName) return;
      state.savingName = true;
      try {
        await ctx.setPrefs({ profileName: value });
        nameInput.value = value;
        toast('Display name updated.', 'success');
      } catch { /* main shows the error */ } finally { state.savingName = false; }
    });

    inner.append(h('section', { class: 'settings-card', 'aria-labelledby': 'set-profile' },
      h('div', { class: 'settings-card-head' },
        h('span', { class: 'settings-card-ico', html: iconEl('user', 18).outerHTML }),
        h('div', null, h('h3', { class: 'settings-card-title', id: 'set-profile' }, 'Profile'), h('p', { class: 'settings-card-sub' }, 'How you appear across Cirrus.')),
      ),
      h('div', { class: 'settings-profile-row' }, avatarEl, nameForm),
    ));

    // ---------- Appearance ----------
    const wallBtns = new Map();
    const wallGrid = h('div', { class: 'settings-wall-grid', role: 'group', 'aria-label': 'Desktop wallpaper' });
    for (const wall of WALLPAPERS) {
      const btn = h('button', {
        class: 'settings-wall', type: 'button', 'aria-pressed': 'false', title: wall.name,
        onClick: () => applyPref({ wallpaper: wall.id }),
      },
        h('span', { class: 'wall-preview', dataset: { wall: wall.id }, 'aria-hidden': 'true' }),
        h('span', { class: 'settings-wall-name' }, wall.name),
      );
      wallBtns.set(wall.id, btn);
      wallGrid.append(btn);
    }

    const accentBtns = new Map();
    const accentRow = h('div', { class: 'settings-accents', role: 'group', 'aria-label': 'Accent color' });
    for (const accent of ACCENTS) {
      const btn = h('button', {
        class: 'accent-pick', type: 'button', 'aria-pressed': 'false', title: accent.name,
        dataset: { accentPick: accent.id }, onClick: () => applyPref({ accent: accent.id }),
      },
        h('span', { class: 'accent-dot', dataset: { accentDot: accent.id }, html: iconEl('check', 14).outerHTML }),
        h('span', { class: 'accent-name' }, accent.name),
      );
      accentBtns.set(accent.id, btn);
      accentRow.append(btn);
    }

    const clockToggle = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': 'false', 'aria-label': 'Use 24-hour clock' },
      h('span', { class: 'switch-knob' }),
    );
    clockToggle.addEventListener('click', () => {
      const prefs = ctx.getPrefs();
      applyPref({ clock24: !prefs.clock24 });
    });

    inner.append(h('section', { class: 'settings-card', 'aria-labelledby': 'set-appearance' },
      h('div', { class: 'settings-card-head' },
        h('span', { class: 'settings-card-ico', html: iconEl('sun', 18).outerHTML }),
        h('div', null, h('h3', { class: 'settings-card-title', id: 'set-appearance' }, 'Appearance'), h('p', { class: 'settings-card-sub' }, 'A desktop that feels like your view.')),
      ),
      h('div', { class: 'settings-block' },
        h('div', { class: 'settings-label' }, 'Wallpaper'),
        wallGrid,
      ),
      h('div', { class: 'settings-block' },
        h('div', { class: 'settings-label' }, 'Accent color'),
        accentRow,
      ),
      h('div', { class: 'settings-switch-row' },
        h('div', null,
          h('div', { class: 'settings-label' }, '24-hour clock'),
          h('p', { class: 'settings-card-sub' }, 'Show the top-bar clock as 14:05 instead of 2:05 PM.'),
        ),
        clockToggle,
      ),
    ));

    // ---------- Storage ----------
    const storageEl = h('div', { class: 'settings-storage' });
    const storageRefresh = h('button', {
      class: 'icon-btn', type: 'button', title: 'Refresh storage', 'aria-label': 'Refresh storage',
      html: iconEl('refresh', 17).outerHTML, onClick: () => refreshStorage(),
    });
    inner.append(h('section', { class: 'settings-card', 'aria-labelledby': 'set-storage' },
      h('div', { class: 'settings-card-head' },
        h('span', { class: 'settings-card-ico', html: iconEl('hard-drive', 18).outerHTML }),
        h('div', null, h('h3', { class: 'settings-card-title', id: 'set-storage' }, 'Cloud storage'), h('p', { class: 'settings-card-sub' }, 'Everything is stored on your own server.')),
        h('div', { class: 'settings-card-tools' }, storageRefresh),
      ),
      storageEl,
    ));

    function renderStorage() {
      const data = state.storage;
      if (!data) {
        storageEl.replaceChildren(h('p', { class: 'settings-muted' }, 'Calculating storage…'));
        return;
      }
      const capacity = (data.used || 0) + (data.available || 0);
      const pct = capacity > 0 ? Math.min(100, Math.max(0.5, (data.used / capacity) * 100)) : 0;
      storageEl.replaceChildren(
        h('div', { class: 'storage-summary' },
          h('div', null, h('span', { class: 'storage-summary-big' }, formatBytes(data.used)), h('span', { class: 'storage-summary-of' }, capacity ? ` of ${formatBytes(capacity)}` : ' used')),
          h('span', { class: 'storage-summary-note' }, data.available ? `${formatBytes(data.available)} available on the server disk` : 'Server disk information is not available'),
        ),
        h('div', { class: 'storage-bar storage-bar-lg', role: 'progressbar', 'aria-label': 'Storage used', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(pct)) },
          h('span', { class: 'storage-fill', style: `width:${pct}%` }),
        ),
        h('div', { class: 'storage-stats' },
          h('div', { class: 'storage-stat' }, h('span', { class: 'storage-stat-num' }, String(data.fileCount ?? 0)), h('span', { class: 'storage-stat-label' }, 'Files')),
          h('div', { class: 'storage-stat' }, h('span', { class: 'storage-stat-num' }, String(data.folderCount ?? 0)), h('span', { class: 'storage-stat-label' }, 'Folders')),
          h('div', { class: 'storage-stat' }, h('span', { class: 'storage-stat-num' }, formatBytes(data.used)), h('span', { class: 'storage-stat-label' }, 'Used')),
          h('div', { class: 'storage-stat' }, h('span', { class: 'storage-stat-num' }, formatBytes(data.available)), h('span', { class: 'storage-stat-label' }, 'Available')),
        ),
        h('p', { class: 'settings-fineprint', html: `${iconEl('shield', 14).outerHTML}<span>Private by default. Cirrus has no analytics and sends nothing to a third party.</span>` }),
      );
    }

    async function refreshStorage() {
      try {
        const data = await api.storage();
        if (state.destroyed) return;
        state.storage = data;
        renderStorage();
      } catch {
        if (!state.destroyed && !state.storage) storageEl.replaceChildren(h('p', { class: 'settings-muted' }, 'Storage information is not available right now.'));
      }
    }

    // ---------- Security ----------
    const currentPw = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', placeholder: 'Your current password', 'aria-label': 'Current password' });
    const newPw = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: 'At least 8 characters', 'aria-label': 'New password' });
    const confirmPw = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', placeholder: 'Repeat the new password', 'aria-label': 'Confirm new password' });
    const pwError = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const pwSubmit = h('button', {
      class: 'btn btn-primary btn-compact', type: 'submit',
      html: `${iconEl('lock', 16).outerHTML}<span>Update password</span>`,
    });
    const pwForm = h('form', { class: 'settings-form', novalidate: true },
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Current password'), currentPw),
      h('div', { class: 'field-row' },
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'New password'), newPw),
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Confirm new password'), confirmPw),
      ),
      pwError,
      h('div', { class: 'settings-form-foot' }, h('span', { class: 'field-hint' }, 'Changing your password signs out every other browser.'), pwSubmit),
    );
    pwForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      pwError.hidden = true;
      const showError = (message) => { pwError.textContent = message; pwError.hidden = false; };
      if (!currentPw.value) { showError('Enter your current password.'); currentPw.focus(); return; }
      if (newPw.value.length < 8) { showError('Your new password needs at least 8 characters.'); newPw.focus(); return; }
      if (newPw.value.length > 200) { showError('Keep your new password under 200 characters.'); newPw.focus(); return; }
      if (newPw.value !== confirmPw.value) { showError('The new passwords do not match.'); confirmPw.focus(); return; }
      if (newPw.value === currentPw.value) { showError('Choose a new password that is different from the current one.'); newPw.focus(); return; }
      setBusy(pwSubmit, true, 'Updating…');
      try {
        await api.changePassword(currentPw.value, newPw.value);
        if (state.destroyed) return;
        pwForm.reset();
        toast('Password updated. Other sessions were signed out.', 'success');
      } catch (error) {
        if (state.destroyed) return;
        const message = error.status === 400 ? 'Your current password is not correct.' : (error.message || 'The password could not be updated.');
        showError(message);
      } finally {
        if (!state.destroyed) setBusy(pwSubmit, false);
      }
    });

    inner.append(h('section', { class: 'settings-card', 'aria-labelledby': 'set-security' },
      h('div', { class: 'settings-card-head' },
        h('span', { class: 'settings-card-ico', html: iconEl('lock', 18).outerHTML }),
        h('div', null, h('h3', { class: 'settings-card-title', id: 'set-security' }, 'Password'), h('p', { class: 'settings-card-sub' }, 'One account guards your whole cloud.')),
      ),
      h('div', { class: 'settings-form-wrap' }, pwForm),
    ));

    // ---------- About ----------
    inner.append(h('section', { class: 'settings-about' },
      h('div', { class: 'settings-about-brand' },
        h('span', { class: 'settings-about-mark', html: brandEl(34).outerHTML }),
        h('div', null,
          h('div', { class: 'settings-about-name' }, 'Cirrus ', h('span', {}, '1.0')),
          h('p', { class: 'settings-about-text' }, 'Your private cloud computer. Self-hosted, open source and yours to keep.'),
        ),
      ),
      h('button', {
        class: 'btn btn-danger-soft btn-compact', type: 'button',
        html: `${iconEl('lock', 16).outerHTML}<span>Lock & sign out</span>`,
        onClick: () => ctx.signOut(),
      }),
    ));

    // ---------- Pref syncing ----------
    function syncPrefsUI() {
      const prefs = ctx.getPrefs();
      const wall = prefs.wallpaper || 'dawn';
      const accent = prefs.accent || 'amber';
      const clock24 = Boolean(prefs.clock24);
      for (const [id, btn] of wallBtns) {
        const active = id === wall;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      for (const [id, btn] of accentBtns) {
        const active = id === accent;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      clockToggle.classList.toggle('is-on', clock24);
      clockToggle.setAttribute('aria-checked', String(clock24));
      const displayName = (prefs.profileName || username || 'C').trim();
      avatarEl.textContent = (displayName.charAt(0) || 'C').toUpperCase();
      if (document.activeElement !== nameInput) nameInput.value = prefs.profileName || '';
      nameInput.placeholder = username;
    }

    async function applyPref(patch) {
      try { await ctx.setPrefs(patch); } catch { /* main reports the failure and reverts */ }
      if (!state.destroyed) syncPrefsUI();
    }

    const offPrefs = on('prefs:changed', () => { if (!state.destroyed) syncPrefsUI(); });
    const scheduleStorage = debounce(() => { if (!state.destroyed) refreshStorage(); }, 250);
    const offFs = on('fs:changed', () => scheduleStorage());

    syncPrefsUI();
    await refreshStorage();

    return {
      destroy() {
        state.destroyed = true;
        offPrefs();
        offFs();
        scheduleStorage.cancel();
      },
    };
  },
};

export default settingsApp;
