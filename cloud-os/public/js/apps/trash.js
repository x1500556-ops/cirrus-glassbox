import { api } from '../api.js';
import {
  h, mount, clear, iconEl, toast, confirmDialog, formatBytes, formatDateTime, kindFromName,
  visualFor, on, emit, loader, errorState, emptyState, debounce, setBusy,
} from '../ui.js';

export const trashApp = {
  name: 'Trash',
  multi: false,

  async mount(ctx) {
    const state = { items: [], loading: true, error: null, busy: null, emptying: false, destroyed: false };
    const root = h('div', { class: 'app trash-app' });
    mount(ctx.root, root);

    let listEl = null;
    let countEl = null;
    let emptyBtn = null;

    function sortItems(items) {
      return [...items].sort((a, b) => new Date(b.deletedAt) - new Date(a.deletedAt));
    }

    function renderHead() {
      if (!listEl) return;
      if (countEl) countEl.textContent = state.items.length ? `${state.items.length} item${state.items.length === 1 ? '' : 's'} in Trash` : 'Trash is empty';
      if (emptyBtn) emptyBtn.disabled = !state.items.length || state.emptying;
    }

    function renderList() {
      if (!listEl) return;
      clear(listEl);
      if (!state.items.length) {
        listEl.append(emptyState({
          iconName: 'trash', title: 'Trash is empty',
          text: 'Items you move to Trash wait here until you restore them or delete them forever.',
          action: { label: 'Open Files', icon: 'folder-open', onClick: () => ctx.openApp('files', { path: '/Desktop' }) },
        }));
        return;
      }
      for (const item of state.items) {
        const kind = item.kind === 'folder' ? 'folder' : kindFromName(item.name, 'file');
        const visual = visualFor(kind);
        const busy = state.busy === item.id;
        const row = h('div', { class: 'trash-row', dataset: { id: item.id } },
          h('span', { class: `file-tile file-tile-lg tone-${visual.tone}`, html: iconEl(visual.icon, 21).outerHTML }),
          h('div', { class: 'trash-copy' },
            h('div', { class: 'trash-name' }, item.name),
            h('div', { class: 'trash-path' }, item.originalPath),
            h('div', { class: 'trash-meta' }, `${item.kind === 'folder' ? 'Folder' : formatBytes(item.size)} · Deleted ${formatDateTime(item.deletedAt)}`),
          ),
          h('div', { class: 'trash-actions' },
            h('button', {
              class: 'btn btn-secondary btn-compact', type: 'button', disabled: busy,
              html: `${iconEl('rotate-ccw', 15).outerHTML}<span>Restore</span>`,
              onClick: () => restoreItem(item),
            }),
            h('button', {
              class: 'icon-btn trash-delete', type: 'button', title: 'Delete forever', 'aria-label': `Delete ${item.name} forever`, disabled: busy,
              html: iconEl('trash', 17).outerHTML,
              onClick: () => deleteItem(item),
            }),
          ),
        );
        listEl.append(row);
      }
    }

    function build() {
      clear(root);
      countEl = h('p', { class: 'trash-sub' }, 'Items in Trash stay on your server until you delete them forever.');
      emptyBtn = h('button', {
        class: 'btn btn-danger-soft btn-compact', type: 'button',
        html: `${iconEl('trash', 16).outerHTML}<span>Empty Trash</span>`,
        onClick: emptyTrash,
      });
      const head = h('div', { class: 'trash-head' },
        h('div', null, h('h2', { class: 'trash-title' }, 'Trash'), countEl),
        emptyBtn,
      );
      listEl = h('div', { class: 'trash-list' });
      root.append(head, listEl);
      renderHead();
      renderList();
    }

    async function refresh(silent = true) {
      if (!silent && !listEl) mount(root, loader('Looking in Trash…'));
      try {
        const data = await api.trash.list();
        if (state.destroyed) return;
        state.items = sortItems(data.items || []);
        state.error = null;
        state.loading = false;
        if (!listEl) build(); else { renderHead(); renderList(); }
      } catch (error) {
        if (state.destroyed) return;
        state.loading = false;
        state.error = error.message || 'Trash could not be loaded.';
        if (!listEl) mount(root, errorState(state.error, () => refresh(false)));
        else toast(state.error, 'error');
      }
    }

    async function restoreItem(item) {
      if (state.busy) return;
      state.busy = item.id;
      renderList();
      try {
        const data = await api.trash.restore(item.id);
        toast(`Restored to ${data.path}`, 'success');
        emit('fs:changed');
        await refresh(true);
      } catch (error) {
        toast(error.message || `“${item.name}” could not be restored.`, 'error');
      } finally {
        state.busy = null;
        if (!state.destroyed) { renderHead(); renderList(); }
      }
    }

    async function deleteItem(item) {
      if (state.busy) return;
      const ok = await confirmDialog({
        title: 'Delete forever?', message: `“${item.name}” will be permanently removed from your Cirrus drive. This cannot be undone.`,
        confirmText: 'Delete forever', danger: true, iconName: 'trash',
      });
      if (!ok) return;
      state.busy = item.id;
      renderList();
      try {
        await api.trash.remove(item.id);
        toast(`Deleted “${item.name}” forever.`, 'success');
        await refresh(true);
      } catch (error) {
        toast(error.message || 'This item could not be deleted.', 'error');
      } finally {
        state.busy = null;
        if (!state.destroyed) { renderHead(); renderList(); }
      }
    }

    async function emptyTrash() {
      if (!state.items.length || state.emptying) return;
      const ok = await confirmDialog({
        title: 'Empty Trash?', message: `All ${state.items.length} item${state.items.length === 1 ? '' : 's'} in Trash will be permanently deleted. This cannot be undone.`,
        confirmText: 'Empty Trash', danger: true, iconName: 'trash',
      });
      if (!ok) return;
      state.emptying = true;
      renderHead();
      setBusy(emptyBtn, true, 'Emptying…');
      try {
        await api.trash.empty();
        toast('Trash is empty.', 'success');
        await refresh(true);
      } catch (error) {
        toast(error.message || 'Trash could not be emptied.', 'error');
      } finally {
        state.emptying = false;
        if (!state.destroyed) {
          setBusy(emptyBtn, false);
          renderHead();
        }
      }
    }

    const scheduleRefresh = debounce(() => { if (!state.destroyed) refresh(true); }, 220);
    const offFs = on('fs:changed', () => scheduleRefresh());

    await refresh(false);

    return {
      destroy() {
        state.destroyed = true;
        offFs();
        scheduleRefresh.cancel();
      },
    };
  },
};

export default trashApp;
