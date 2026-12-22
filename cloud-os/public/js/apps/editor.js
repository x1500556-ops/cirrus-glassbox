import { api } from '../api.js';
import {
  h, mount, clear, iconEl, toast, promptDialog, confirmDialog, showModal, setBusy,
  formatBytes, basename, normalizePath, kindForEntry, fileVisual, emit, loader, errorState,
  emptyState, renderMarkdown, isTextEntry,
} from '../ui.js';

const DEFAULT_NEW_PATH = '/Documents/Untitled.md';

function displayNameFor(path) {
  return path ? basename(path) : 'Untitled';
}

function normalizeSavePath(raw) {
  let value = String(raw || '').trim();
  if (!value) return '';
  if (!value.startsWith('/')) value = value.includes('/') ? `/${value}` : `/Documents/${value}`;
  return normalizePath(value);
}

export const editorApp = {
  name: 'Editor',
  multi: true,

  async mount(ctx) {
    const state = {
      path: ctx.args.path || null,
      content: '',
      savedContent: '',
      preview: false,
      saving: false,
      loading: true,
      destroyed: false,
      uiBuilt: false,
    };

    const root = h('div', { class: 'app editor-app' });
    mount(ctx.root, root);

    let textarea = null;
    let gutter = null;
    let stage = null;
    let previewPane = null;
    let pathEl = null;
    let pathIconEl = null;
    let saveBtn = null;
    let previewBtn = null;
    let statusLeft = null;
    let statusRight = null;
    let lastGutterLines = 0;

    const isDirty = () => state.content !== state.savedContent;
    const isMarkdown = () => Boolean(state.path && /\.(md|markdown)$/i.test(state.path));

    function ensureUI() {
      if (state.uiBuilt) return;
      state.uiBuilt = true;

      pathIconEl = h('span', { class: 'editor-file-ico', html: iconEl('file-code', 17).outerHTML });
      pathEl = h('span', { class: 'editor-path' }, 'Untitled');
      const openBtn = h('button', {
        class: 'btn btn-ghost btn-compact', type: 'button', title: 'Open a recent document', onClick: openRecentDialog,
        html: `${iconEl('folder-open', 16).outerHTML}<span class="btn-label">Open</span>`,
      });
      const newBtn = h('button', {
        class: 'btn btn-ghost btn-compact', type: 'button', title: 'New document', onClick: newDocument,
        html: `${iconEl('file-plus', 16).outerHTML}<span class="btn-label">New</span>`,
      });
      previewBtn = h('button', {
        class: 'btn btn-secondary btn-compact', type: 'button', title: 'Toggle Markdown preview', 'aria-pressed': 'false', hidden: true,
        html: `${iconEl('eye', 16).outerHTML}<span class="btn-label">Preview</span>`, onClick: togglePreview,
      });
      saveBtn = h('button', {
        class: 'btn btn-primary btn-compact', type: 'button', title: 'Save (Ctrl/Cmd+S)', onClick: save,
        html: `${iconEl('save', 16).outerHTML}<span class="btn-label">Save</span>`,
      });

      const toolbar = h('div', { class: 'editor-toolbar' },
        h('div', { class: 'editor-file' }, pathIconEl, pathEl),
        h('div', { class: 'editor-actions' }, openBtn, newBtn, previewBtn, saveBtn),
      );

      gutter = h('div', { class: 'editor-gutter', 'aria-hidden': 'true' });
      textarea = h('textarea', {
        class: 'editor-input', spellcheck: false, autocomplete: 'off', autocapitalize: 'off', wrap: 'off',
        'aria-label': 'Document text', placeholder: 'Start writing…',
      });
      stage = h('div', { class: 'editor-stage' }, gutter, textarea);
      previewPane = h('div', { class: 'editor-preview markdown-body', hidden: true });
      const mainEl = h('div', { class: 'editor-main' }, stage, previewPane);
      statusLeft = h('span', { class: 'editor-status-left' }, 'New document');
      statusRight = h('span', { class: 'editor-status-right' });
      const statusBar = h('div', { class: 'editor-status' }, statusLeft, statusRight);

      mount(root, toolbar, mainEl, statusBar);

      textarea.addEventListener('input', () => {
        state.content = textarea.value;
        refreshGutter();
        refreshMeta();
      });
      textarea.addEventListener('scroll', () => { if (gutter) gutter.scrollTop = textarea.scrollTop; });
      textarea.addEventListener('keydown', (event) => {
        if (event.key === 'Tab' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault();
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          textarea.setRangeText('  ', start, end, 'end');
          state.content = textarea.value;
          refreshGutter();
          refreshMeta();
        }
      });

      document.addEventListener('keydown', onGlobalKeydown);
      ctx.setCloseGuard(async () => {
        if (!isDirty()) return true;
        return confirmDialog({
          title: 'Discard unsaved changes?',
          message: `“${displayNameFor(state.path)}” has changes that are not saved. Close it anyway?`,
          confirmText: 'Discard changes', danger: true, iconName: 'alert-triangle',
        });
      });
    }

    function onGlobalKeydown(event) {
      if (state.destroyed || !ctx.isActive()) return;
      if (document.querySelector('.modal-backdrop')) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        save();
      }
    }

    function refreshGutter() {
      if (!gutter || !textarea) return;
      const lines = state.content.split('\n').length;
      if (lines !== lastGutterLines) {
        lastGutterLines = lines;
        let text = '';
        for (let i = 1; i <= lines; i += 1) text += `${i}\n`;
        gutter.textContent = text;
      }
      gutter.scrollTop = textarea.scrollTop;
    }

    function refreshMeta() {
      if (!textarea) return;
      const dirty = isDirty();
      const name = displayNameFor(state.path);
      ctx.setTitle(`${dirty ? '● ' : ''}${name} — Editor`);
      if (pathEl) pathEl.textContent = state.path || 'Untitled';
      if (pathEl) pathEl.title = state.path || 'Not saved yet';
      if (pathIconEl) pathIconEl.innerHTML = iconEl(isMarkdown() ? 'file-text' : 'file-code', 17).outerHTML;
      if (saveBtn) saveBtn.disabled = state.saving || (!dirty && Boolean(state.path));
      if (statusLeft) {
        statusLeft.textContent = state.saving ? 'Saving…' : dirty ? 'Unsaved changes' : 'All changes saved';
        statusLeft.classList.toggle('is-dirty', dirty && !state.saving);
      }
      if (statusRight) {
        const lines = state.content.split('\n').length;
        const words = (state.content.trim().match(/\S+/g) || []).length;
        const chars = state.content.length;
        statusRight.textContent = `${lines} line${lines === 1 ? '' : 's'} · ${words} word${words === 1 ? '' : 's'} · ${chars} char${chars === 1 ? '' : 's'} · UTF-8`;
      }
      if (previewBtn) previewBtn.hidden = !isMarkdown();
    }

    function applyDocument(path, content) {
      ensureUI();
      state.path = path;
      state.content = content;
      state.savedContent = content;
      state.preview = false;
      lastGutterLines = 0;
      textarea.value = content;
      stage.hidden = false;
      previewPane.hidden = true;
      previewPane.innerHTML = '';
      previewBtn.setAttribute('aria-pressed', 'false');
      previewBtn.innerHTML = `${iconEl('eye', 16).outerHTML}<span class="btn-label">Preview</span>`;
      refreshGutter();
      refreshMeta();
      textarea.scrollTop = 0;
      gutter.scrollTop = 0;
      window.setTimeout(() => { if (!state.destroyed) textarea.focus({ preventScroll: true }); }, 40);
    }

    function togglePreview() {
      if (!isMarkdown()) return;
      state.preview = !state.preview;
      if (state.preview) {
        previewPane.innerHTML = renderMarkdown(state.content);
        if (!state.content.trim()) {
          previewPane.innerHTML = '<div class="preview-empty"><p>Nothing to preview yet. Switch back to editing and start writing.</p></div>';
        }
        stage.hidden = true;
        previewPane.hidden = false;
        previewBtn.setAttribute('aria-pressed', 'true');
        previewBtn.innerHTML = `${iconEl('editor', 16).outerHTML}<span class="btn-label">Edit</span>`;
      } else {
        stage.hidden = false;
        previewPane.hidden = true;
        previewBtn.setAttribute('aria-pressed', 'false');
        previewBtn.innerHTML = `${iconEl('eye', 16).outerHTML}<span class="btn-label">Preview</span>`;
        textarea.focus({ preventScroll: true });
      }
    }

    async function save() {
      if (state.saving) return;
      let target = state.path;
      if (!target) {
        const raw = await promptDialog({
          title: 'Save document', message: 'Choose where to keep this file on your Cirrus drive.',
          label: 'Full path', value: DEFAULT_NEW_PATH, placeholder: '/Documents/notes.md',
          confirmText: 'Save file', validate: (value) => {
            if (!value.trim()) return 'Enter a file path.';
            if (value.includes('\\')) return 'Use forward slashes ( / ) in paths.';
            const normalized = normalizeSavePath(value);
            if (normalized === '/') return 'Enter a file name.';
            return null;
          },
          hint: 'Example: /Documents/notes.md or /Projects/todo.txt',
        });
        if (raw === null) return;
        target = normalizeSavePath(raw);
      }
      state.saving = true;
      if (saveBtn) setBusy(saveBtn, true, 'Saving…');
      try {
        await api.writeContent(target, state.content);
        state.path = target;
        state.savedContent = state.content;
        if (state.destroyed) return;
        refreshMeta();
        if (state.preview) {
          previewPane.innerHTML = renderMarkdown(state.content);
        }
        emit('fs:changed');
        toast(`Saved ${basename(target)}`, 'success');
      } catch (error) {
        toast(error.message || 'The document could not be saved.', 'error');
      } finally {
        state.saving = false;
        if (!state.destroyed) {
          if (saveBtn) setBusy(saveBtn, false);
          refreshMeta();
        }
      }
    }

    async function discardIfNeeded() {
      if (!isDirty()) return true;
      return confirmDialog({
        title: 'Discard unsaved changes?',
        message: `“${displayNameFor(state.path)}” has changes that are not saved.`,
        confirmText: 'Discard changes', danger: true, iconName: 'alert-triangle',
      });
    }

    async function newDocument() {
      if (!(await discardIfNeeded())) return;
      applyDocument(null, '');
    }

    async function openPath(nextPath) {
      if (!(await discardIfNeeded())) return;
      try {
        const data = await api.readFile(nextPath);
        if (state.destroyed) return;
        applyDocument(data.path, data.content);
      } catch (error) {
        toast(error.message || 'This file could not be opened as text.', 'error');
      }
    }

    async function openRecentDialog() {
      let results = [];
      try {
        const data = await api.recent(50);
        const seen = new Set();
        results = (data.results || []).filter((entry) => {
          if (!isTextEntry(entry) || seen.has(entry.path)) return false;
          seen.add(entry.path);
          return true;
        }).slice(0, 16);
      } catch (error) {
        toast(error.message || 'Recent files could not be loaded.', 'error');
        return;
      }
      let modal = null;
      const list = h('div', { class: 'picker-list' });
      if (!results.length) {
        list.append(h('div', { class: 'picker-empty' }, 'No text documents yet. Create one with New, or upload a file in Files.'));
      }
      for (const entry of results) {
        const visual = fileVisual(entry);
        const btn = h('button', {
          class: 'picker-item', type: 'button',
          onClick: () => { modal.close(); openPath(entry.path); },
        },
          h('span', { class: `file-tile tone-${visual.tone}`, html: iconEl(visual.icon, 17).outerHTML }),
          h('span', { class: 'picker-copy' },
            h('span', { class: 'picker-name' }, entry.name),
            h('span', { class: 'picker-meta' }, `${entry.path} · ${formatBytes(entry.size)}`),
          ),
        );
        list.append(btn);
      }
      modal = showModal({
        title: 'Open a document', iconName: 'folder-open', content: list, size: 'sm',
      });
    }

    async function init() {
      if (!state.path) {
        applyDocument(null, '');
        return;
      }
      try {
        const data = await api.readFile(state.path);
        if (state.destroyed) return;
        applyDocument(data.path, data.content);
      } catch (error) {
        if (state.destroyed) return;
        ctx.setTitle('Editor');
        mount(root, errorState(error.message || 'This file could not be opened.', () => {
          state.loading = true;
          mount(root, loader('Opening file…'));
          init();
        }));
      }
    }

    await init();

    return {
      destroy() {
        state.destroyed = true;
        document.removeEventListener('keydown', onGlobalKeydown);
      },
    };
  },
};

export default editorApp;
