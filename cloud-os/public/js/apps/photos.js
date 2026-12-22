import { api, contentUrl } from '../api.js';
import {
  h, mount, clear, iconEl, toast, formatBytes, formatFileDate, basename, dirname, kindForEntry,
  downloadPath, on, emit, emptyState, loader, errorState, debounce,
} from '../ui.js';

const MAX_IMAGES = 300;

async function collectImages(dir, depth, acc) {
  if (depth > 2 || acc.length >= MAX_IMAGES) return;
  let data;
  try { data = await api.list(dir); }
  catch { return; }
  const entries = [...(data.entries || [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  for (const entry of entries) {
    if (acc.length >= MAX_IMAGES) return;
    if (entry.type === 'folder') await collectImages(entry.path, depth + 1, acc);
    else if (kindForEntry(entry) === 'image') acc.push(entry);
  }
}

export const photosApp = {
  name: 'Photos',
  multi: false,

  async mount(ctx) {
    const state = {
      images: [], loading: true, error: null, index: -1, zoom: 1, fit: true,
      dims: null, destroyed: false, pendingPath: ctx.args.path || null,
    };

    const root = h('div', { class: 'app photos-app' });
    mount(ctx.root, root);

    let viewerOpen = false;
    let viewerActions = null;
    const handle = { onArgs };

    function renderLoading(text = 'Gathering photos…') {
      mount(root, loader(text));
    }

    function renderGallery() {
      viewerOpen = false;
      viewerActions = null;
      state.index = -1;
      clear(root);
      const header = h('div', { class: 'photos-head' },
        h('div', { class: 'photos-head-copy' },
          h('h2', { class: 'photos-title' }, 'Photos'),
          h('p', { class: 'photos-sub' }, state.images.length
            ? `${state.images.length} image${state.images.length === 1 ? '' : 's'} · mainly from /Pictures`
            : 'Your pictures, framed on your own cloud.'),
        ),
        h('div', { class: 'photos-head-actions' },
          h('button', {
            class: 'btn btn-secondary btn-compact', type: 'button', title: 'Refresh photos', onClick: () => reload(false),
            html: `${iconEl('refresh', 16).outerHTML}<span class="btn-label">Refresh</span>`,
          }),
          h('button', {
            class: 'btn btn-ghost btn-compact', type: 'button', title: 'Open the Pictures folder', onClick: () => ctx.openApp('files', { path: '/Pictures' }),
            html: `${iconEl('folder-open', 16).outerHTML}<span class="btn-label">Pictures</span>`,
          }),
        ),
      );
      root.append(header);
      if (!state.images.length) {
        root.append(emptyState({
          iconName: 'photos', title: 'No photos yet',
          text: 'Drop images into Pictures from Files, or save a painting from Paint, and they will show up here.',
          action: { label: 'Open Pictures folder', icon: 'folder-open', onClick: () => ctx.openApp('files', { path: '/Pictures' }) },
        }));
        return;
      }
      const grid = h('div', { class: 'photos-grid' });
      state.images.forEach((entry, index) => {
        const img = h('img', { src: contentUrl(entry.path, true), alt: entry.name, loading: 'lazy', draggable: false });
        const art = h('div', { class: 'photo-art' },
          h('span', { class: 'photo-fallback', html: iconEl('image', 30).outerHTML }),
          img,
        );
        img.addEventListener('error', () => { img.remove(); art.classList.add('broken'); });
        const card = h('button', {
          class: 'photo-card', type: 'button', title: entry.name,
          onClick: () => openViewer(index),
        },
          art,
          h('span', { class: 'photo-caption' },
            h('span', { class: 'photo-name' }, entry.name),
            h('span', { class: 'photo-meta' }, `${dirname(entry.path)} · ${formatBytes(entry.size)}`),
          ),
        );
        grid.append(card);
      });
      root.append(grid);
    }

    function renderViewer() {
      const entry = state.images[state.index];
      if (!entry) { renderGallery(); return; }
      viewerOpen = true;
      clear(root);
      state.fit = true;
      state.zoom = 1;
      state.dims = null;
      ctx.setTitle(`${entry.name} — Photos`);

      const counter = h('span', { class: 'viewer-counter' }, `${state.index + 1} / ${state.images.length}`);
      const nameEl = h('span', { class: 'viewer-name' }, entry.name);
      const img = h('img', {
        class: 'viewer-img', src: contentUrl(entry.path, true), alt: entry.name, draggable: false,
      });
      const canvas = h('div', { class: 'viewer-canvas' }, img);
      const dimsEl = h('span', {}, '');
      const sizeEl = h('span', {}, formatBytes(entry.size));
      const dateEl = h('span', {}, formatFileDate(entry.mtime));
      const pathEl = h('span', { class: 'viewer-path' }, entry.path);
      const zoomLabel = h('span', { class: 'viewer-zoom-label' }, 'Fit');

      function applyZoom() {
        if (state.fit || !state.dims) {
          img.classList.remove('zoomed');
          img.style.width = '';
          img.style.height = '';
          zoomLabel.textContent = 'Fit';
        } else {
          img.classList.add('zoomed');
          img.style.width = `${Math.max(40, Math.round(state.dims.w * state.zoom))}px`;
          img.style.height = 'auto';
          zoomLabel.textContent = `${Math.round(state.zoom * 100)}%`;
        }
        zoomOutBtn.disabled = state.fit;
      }

      function fitToScreen() {
        state.fit = true;
        state.zoom = 1;
        applyZoom();
      }

      function zoomBy(factor) {
        if (!state.dims) return;
        if (state.fit) { state.fit = false; state.zoom = factor > 1 ? 1.25 : 0.8; }
        else state.zoom = Math.min(5, Math.max(0.2, state.zoom * factor));
        applyZoom();
      }

      img.addEventListener('load', () => {
        state.dims = { w: img.naturalWidth || 1, h: img.naturalHeight || 1 };
        dimsEl.textContent = `${state.dims.w} × ${state.dims.h}`;
        applyZoom();
      });
      img.addEventListener('error', () => {
        dimsEl.textContent = 'Preview unavailable';
        canvas.classList.add('broken');
        img.alt = 'This image could not be loaded';
      });

      viewerActions = { zoomBy, fitToScreen };
      const zoomOutBtn = h('button', {
        class: 'icon-btn viewer-zoom-btn', type: 'button', 'aria-label': 'Zoom out', title: 'Zoom out', disabled: true,
        html: iconEl('zoom-out', 17).outerHTML, onClick: () => zoomBy(0.8),
      });
      const zoomInBtn = h('button', {
        class: 'icon-btn viewer-zoom-btn', type: 'button', 'aria-label': 'Zoom in', title: 'Zoom in',
        html: iconEl('zoom-in', 17).outerHTML, onClick: () => zoomBy(1.25),
      });
      const fitBtn = h('button', {
        class: 'btn btn-ghost btn-compact viewer-fit', type: 'button', title: 'Fit to window', onClick: fitToScreen,
        html: `${iconEl('maximize', 15).outerHTML}<span>Fit</span>`,
      });
      const prevBtn = h('button', {
        class: 'viewer-nav viewer-prev', type: 'button', 'aria-label': 'Previous photo', title: 'Previous (←)',
        html: iconEl('chevron-left', 24).outerHTML, disabled: state.images.length < 2,
        onClick: () => step(-1),
      });
      const nextBtn = h('button', {
        class: 'viewer-nav viewer-next', type: 'button', 'aria-label': 'Next photo', title: 'Next (→)',
        html: iconEl('chevron-right', 24).outerHTML, disabled: state.images.length < 2,
        onClick: () => step(1),
      });

      const topbar = h('div', { class: 'viewer-top' },
        h('button', {
          class: 'btn btn-ghost btn-compact', type: 'button', onClick: () => { ctx.setTitle('Photos'); renderGallery(); },
          html: `${iconEl('chevron-left', 17).outerHTML}<span>Gallery</span>`,
        }),
        h('div', { class: 'viewer-heading' }, nameEl, counter),
        h('div', { class: 'viewer-top-actions' },
          h('button', {
            class: 'btn btn-secondary btn-compact', type: 'button', title: 'Download photo', onClick: () => downloadPath(entry.path),
            html: `${iconEl('download', 16).outerHTML}<span class="btn-label">Download</span>`,
          }),
        ),
      );
      const bottom = h('div', { class: 'viewer-bottom' },
        h('div', { class: 'viewer-info' }, dimsEl, h('span', { class: 'dot-sep' }, '·'), sizeEl, h('span', { class: 'dot-sep' }, '·'), dateEl, h('span', { class: 'dot-sep' }, '·'), pathEl),
        h('div', { class: 'viewer-zoom' }, zoomOutBtn, zoomLabel, zoomInBtn, fitBtn),
      );
      root.append(h('div', { class: 'photos-viewer' }, topbar,
        h('div', { class: 'viewer-stage' }, prevBtn, canvas, nextBtn), bottom));
      // Fit mode needs to be applied once the browser has laid the image out.
      window.requestAnimationFrame(() => applyZoom());
    }

    function step(delta) {
      if (state.images.length < 2) return;
      state.index = (state.index + delta + state.images.length) % state.images.length;
      renderViewer();
    }

    function openViewer(index) {
      if (index < 0 || index >= state.images.length) return;
      state.index = index;
      renderViewer();
    }

    function closeViewer() {
      if (!viewerOpen) return;
      ctx.setTitle('Photos');
      renderGallery();
    }

    async function reload(showLoader = true) {
      if (!state.images.length && showLoader) renderLoading();
      const currentPath = viewerOpen && state.images[state.index] ? state.images[state.index].path : null;
      try {
        const images = [];
        await collectImages('/Pictures', 0, images);
        if (state.pendingPath) {
          try {
            const info = await api.stat(state.pendingPath);
            if (kindForEntry(info) === 'image' && !images.some((img) => img.path === info.path)) images.unshift(info);
          } catch { /* the pending file may have been removed */ }
        }
        if (state.destroyed) return;
        images.sort((a, b) => new Date(b.mtime) - new Date(a.mtime));
        state.images = images;
        state.error = null;
        if (viewerOpen && currentPath) {
          const nextIndex = images.findIndex((img) => img.path === currentPath);
          if (nextIndex >= 0) { state.index = nextIndex; renderViewer(); return; }
          ctx.setTitle('Photos');
        }
        renderGallery();
      } catch (error) {
        if (state.destroyed) return;
        state.error = error.message || 'Photos could not be loaded.';
        if (viewerOpen) { ctx.setTitle('Photos'); viewerOpen = false; }
        mount(root, errorState(state.error, () => reload(false)));
      }
    }

    function onArgs(args) {
      if (!args?.path) return;
      (async () => {
        try {
          const info = await api.stat(args.path);
          if (kindForEntry(info) !== 'image') return;
          let index = state.images.findIndex((img) => img.path === info.path);
          if (index === -1) { state.images.unshift(info); index = 0; }
          openViewer(index);
        } catch (error) {
          toast(error.message || 'This image could not be opened.', 'error');
        }
      })();
    }

    function onKeydown(event) {
      if (state.destroyed || !viewerOpen || !ctx.isActive()) return;
      if (document.querySelector('.modal-backdrop')) return;
      if (event.target.closest('input, textarea, select')) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
      else if (event.key === 'ArrowRight') { event.preventDefault(); step(1); }
      else if (event.key === 'Escape') { event.preventDefault(); closeViewer(); }
      else if (event.key === '+' || event.key === '=') { event.preventDefault(); viewerActions?.zoomBy(1.25); }
      else if (event.key === '-') { event.preventDefault(); viewerActions?.zoomBy(0.8); }
      else if (event.key === '0') { event.preventDefault(); viewerActions?.fitToScreen(); }
    }

    const scheduleReload = debounce(() => { if (!state.destroyed) reload(false); }, 220);
    const offFs = on('fs:changed', () => scheduleReload());
    document.addEventListener('keydown', onKeydown);

    await reload(true);
    if (state.pendingPath && !viewerOpen && !state.destroyed) {
      const path = state.pendingPath;
      state.pendingPath = null;
      const index = state.images.findIndex((img) => img.path === path);
      if (index >= 0) openViewer(index);
    }
    state.pendingPath = null;

    return {
      ...handle,
      destroy() {
        state.destroyed = true;
        offFs();
        scheduleReload.cancel();
        document.removeEventListener('keydown', onKeydown);
      },
    };
  },
};

export default photosApp;
