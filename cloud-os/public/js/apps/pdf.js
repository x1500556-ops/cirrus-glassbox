import { contentUrl } from '../api.js';
import { h, mount, iconEl, downloadPath, errorState, basename, formatBytes } from '../ui.js';

export const videoApp = {
  name: 'Video',
  multi: true,
  hidden: true,

  async mount(ctx) {
    const path = ctx.args.path;
    const name = ctx.args.name || (path ? basename(path) : 'Video');
    if (!path) {
      mount(ctx.root, errorState('No video file was provided.'));
      return null;
    }
    ctx.setTitle(`${name} — Video`);
    const video = h('video', {
      class: 'video-player', controls: true, preload: 'metadata', playsinline: true, src: contentUrl(path, true),
      'aria-label': `Video player for ${name}`,
    });
    const shell = h('div', { class: 'app video-app' },
      h('div', { class: 'video-stage' }, video),
      h('div', { class: 'video-bar' },
        h('span', { class: 'video-bar-ico', html: iconEl('film', 18).outerHTML }),
        h('div', { class: 'video-bar-copy' }, h('span', { class: 'video-bar-name' }, name), h('span', { class: 'video-bar-path' }, path)),
        h('button', {
          class: 'btn btn-secondary btn-compact', type: 'button', title: 'Download video', onClick: () => downloadPath(path),
          html: `${iconEl('download', 16).outerHTML}<span class="btn-label">Download</span>`,
        }),
      ),
    );
    mount(ctx.root, shell);
    return {
      destroy() {
        try {
          video.pause();
          video.removeAttribute('src');
          video.load();
        } catch { /* noop */ }
      },
    };
  },
};

export const pdfApp = {
  name: 'PDF viewer',
  multi: true,
  hidden: true,

  async mount(ctx) {
    const path = ctx.args.path;
    const name = ctx.args.name || (path ? basename(path) : 'Document.pdf');
    if (!path) {
      mount(ctx.root, errorState('No PDF file was provided.'));
      return null;
    }
    ctx.setTitle(`${name} — PDF viewer`);
    const size = ctx.args.size ? ` · ${formatBytes(ctx.args.size)}` : '';
    const shell = h('div', { class: 'app pdf-app' },
      h('div', { class: 'pdf-bar' },
        h('span', { class: 'pdf-bar-ico', html: iconEl('pdf', 18).outerHTML }),
        h('div', { class: 'pdf-bar-copy' }, h('span', { class: 'pdf-bar-name' }, name), h('span', { class: 'pdf-bar-path' }, `${path}${size}`)),
        h('a', {
          class: 'btn btn-ghost btn-compact', href: contentUrl(path, true), target: '_blank', rel: 'noopener',
          html: `${iconEl('external-link', 16).outerHTML}<span class="btn-label">New tab</span>`,
        }),
        h('button', {
          class: 'btn btn-secondary btn-compact', type: 'button', title: 'Download PDF', onClick: () => downloadPath(path),
          html: `${iconEl('download', 16).outerHTML}<span class="btn-label">Download</span>`,
        }),
      ),
      h('iframe', { class: 'pdf-frame', src: contentUrl(path, true), title: `PDF document: ${name}` }),
    );
    mount(ctx.root, shell);
    return null;
  },
};

export default videoApp;
