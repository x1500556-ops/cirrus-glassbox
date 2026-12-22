import { api, contentUrl } from '../api.js';
import {
  h, mount, clear, iconEl, toast, formatBytes, formatDuration, dirname, kindForEntry,
  on, emptyState, loader, errorState, debounce,
} from '../ui.js';

const MAX_TRACKS = 400;

async function collectAudio(dir, depth, acc) {
  if (depth > 3 || acc.length >= MAX_TRACKS) return;
  let data;
  try { data = await api.list(dir); }
  catch { return; }
  const entries = [...(data.entries || [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  for (const entry of entries) {
    if (acc.length >= MAX_TRACKS) return;
    if (entry.type === 'folder') await collectAudio(entry.path, depth + 1, acc);
    else if (kindForEntry(entry) === 'audio') acc.push(entry);
  }
}

export const musicApp = {
  name: 'Music',
  multi: false,

  async mount(ctx) {
    const state = {
      tracks: [], index: -1, playing: false, loading: true, error: null,
      duration: 0, currentTime: 0, volume: 0.8, muted: false, destroyed: false,
      pendingPath: ctx.args.path || null, seeking: false,
    };

    const audio = new Audio();
    audio.preload = 'metadata';
    audio.volume = state.volume;
    const root = h('div', { class: 'app music-app' });
    mount(ctx.root, root);

    let listEl = null;
    let titleEl = null;
    let artistEl = null;
    let pathEl = null;
    let artEl = null;
    let playBtn = null;
    let prevBtn = null;
    let nextBtn = null;
    let curTimeEl = null;
    let durTimeEl = null;
    let seekEl = null;
    let volumeBtn = null;
    let volumeEl = null;

    const currentTrack = () => (state.index >= 0 ? state.tracks[state.index] : null);

    function emitTime() {
      if (curTimeEl) curTimeEl.textContent = formatDuration(state.currentTime);
      if (durTimeEl) durTimeEl.textContent = formatDuration(state.duration);
      if (seekEl && !state.seeking) {
        seekEl.max = String(state.duration || 0);
        seekEl.value = String(Math.min(state.currentTime, state.duration || 0));
      }
    }

    function updatePlayUI() {
      if (!playBtn) return;
      playBtn.innerHTML = iconEl(state.playing ? 'pause' : 'play', 26).outerHTML;
      playBtn.setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
      playBtn.title = state.playing ? 'Pause' : 'Play';
      if (artEl) artEl.classList.toggle('is-playing', state.playing);
    }

    function updateVolumeUI() {
      if (!volumeBtn) return;
      const silent = state.muted || state.volume === 0;
      volumeBtn.innerHTML = iconEl(silent ? 'volume-x' : 'volume-2', 18).outerHTML;
      volumeBtn.setAttribute('aria-label', silent ? 'Unmute' : 'Mute');
      if (volumeEl) volumeEl.value = String(state.muted ? 0 : state.volume);
    }

    function updateRowHighlights() {
      if (!listEl) return;
      for (const row of listEl.querySelectorAll('.music-row')) {
        const i = Number(row.dataset.index);
        row.classList.toggle('active', i === state.index);
        row.classList.toggle('playing', i === state.index && state.playing);
        if (i === state.index) row.setAttribute('aria-current', 'true');
        else row.removeAttribute('aria-current');
      }
    }

    function updateNow() {
      const track = currentTrack();
      if (!track) {
        if (titleEl) titleEl.textContent = 'Nothing playing';
        if (artistEl) artistEl.textContent = 'Choose a track from your library';
        if (pathEl) pathEl.textContent = '';
        ctx.setTitle('Music');
        updatePlayUI();
        updateRowHighlights();
        emitTime();
        return;
      }
      if (titleEl) titleEl.textContent = track.name.replace(/\.[^.]+$/, '');
      const folder = dirname(track.path);
      if (artistEl) artistEl.textContent = folder === '/' ? 'All files' : folder;
      if (pathEl) pathEl.textContent = track.path;
      if (artEl) artEl.dataset.tone = String(state.index % 4);
      ctx.setTitle(state.playing ? `♪ ${track.name.replace(/\.[^.]+$/, '')} — Music` : 'Music');
      updatePlayUI();
      updateRowHighlights();
    }

    function buildPlayer() {
      clear(root);
      const list = h('aside', { class: 'music-side', 'aria-label': 'Playlist' });
      list.append(h('div', { class: 'music-side-head' },
        h('div', null, h('h2', { class: 'music-heading' }, 'Music'), h('p', { class: 'music-count' }, `${state.tracks.length} track${state.tracks.length === 1 ? '' : 's'}`)),
      ));
      listEl = h('div', { class: 'music-list', role: 'list' });
      state.tracks.forEach((track, i) => {
        const row = h('button', {
          class: 'music-row', type: 'button', role: 'listitem', dataset: { index: String(i) }, title: track.path,
          onClick: () => playIndex(i, true),
        },
          h('span', { class: 'music-row-ico' },
            h('span', { class: 'music-row-glyph', html: iconEl('music', 15).outerHTML }),
            h('span', { class: 'eq', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
          ),
          h('span', { class: 'music-row-copy' },
            h('span', { class: 'music-row-name' }, track.name.replace(/\.[^.]+$/, '')),
            h('span', { class: 'music-row-meta' }, `${dirname(track.path) === '/' ? 'All files' : dirname(track.path)} · ${formatBytes(track.size)}`),
          ),
        );
        listEl.append(row);
      });
      list.append(listEl);

      artEl = h('div', { class: 'music-art', dataset: { tone: '0' } },
        h('div', { class: 'music-art-glow' }),
        h('div', { class: 'music-disc' }, h('div', { class: 'music-disc-label', html: iconEl('music', 30).outerHTML })),
        h('div', { class: 'music-bars', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'), h('i')),
      );
      titleEl = h('h3', { class: 'music-now-title' }, 'Nothing playing');
      artistEl = h('p', { class: 'music-now-artist' }, 'Choose a track from your library');
      pathEl = h('p', { class: 'music-now-path' }, '');

      prevBtn = h('button', {
        class: 'music-ctrl', type: 'button', 'aria-label': 'Previous track', title: 'Previous', html: iconEl('skip-back', 22).outerHTML,
        onClick: previous, disabled: state.tracks.length < 2,
      });
      playBtn = h('button', {
        class: 'music-play', type: 'button', 'aria-label': 'Play', title: 'Play', html: iconEl('play', 26).outerHTML,
        onClick: togglePlay,
      });
      nextBtn = h('button', {
        class: 'music-ctrl', type: 'button', 'aria-label': 'Next track', title: 'Next', html: iconEl('skip-forward', 22).outerHTML,
        onClick: () => nextTrack(1, true), disabled: state.tracks.length < 2,
      });

      curTimeEl = h('span', { class: 'music-time' }, '0:00');
      durTimeEl = h('span', { class: 'music-time' }, '0:00');
      seekEl = h('input', {
        class: 'range music-seek', type: 'range', min: '0', max: '0', step: '0.1', value: '0',
        'aria-label': 'Seek', disabled: true,
      });
      seekEl.addEventListener('input', () => {
        if (!audio.duration || !Number.isFinite(audio.duration)) return;
        state.currentTime = Number(seekEl.value);
        curTimeEl.textContent = formatDuration(state.currentTime);
        audio.currentTime = state.currentTime;
      });
      seekEl.addEventListener('pointerdown', () => { state.seeking = true; });
      seekEl.addEventListener('pointerup', () => { state.seeking = false; });
      seekEl.addEventListener('pointercancel', () => { state.seeking = false; });
      seekEl.addEventListener('change', () => { state.seeking = false; });

      const progress = h('div', { class: 'music-progress' }, curTimeEl, seekEl, durTimeEl);

      volumeBtn = h('button', {
        class: 'music-ctrl music-mute', type: 'button', 'aria-label': 'Mute', title: 'Mute', html: iconEl('volume-2', 18).outerHTML,
        onClick: () => {
          state.muted = !state.muted;
          audio.muted = state.muted;
          updateVolumeUI();
        },
      });
      volumeEl = h('input', {
        class: 'range music-volume', type: 'range', min: '0', max: '1', step: '0.01', value: String(state.volume),
        'aria-label': 'Volume',
      });
      volumeEl.addEventListener('input', () => {
        state.volume = Number(volumeEl.value);
        state.muted = state.volume === 0;
        audio.volume = state.volume;
        audio.muted = state.muted;
        updateVolumeUI();
      });
      const volumeRow = h('div', { class: 'music-volume-row' }, volumeBtn, volumeEl);

      const controls = h('div', { class: 'music-controls' }, prevBtn, playBtn, nextBtn);
      const now = h('section', { class: 'music-now', 'aria-label': 'Now playing' },
        artEl,
        h('div', { class: 'music-now-copy' }, titleEl, artistEl, pathEl),
        progress,
        controls,
        h('div', { class: 'music-now-foot' }, volumeRow, h('span', { class: 'music-source' }, 'Streaming from your drive')),
      );
      root.append(list, now);
      updateNow();
      updateVolumeUI();
      updatePlayUI();
      emitTime();
    }

    function renderEmpty() {
      ctx.setTitle('Music');
      mount(root, emptyState({
        iconName: 'music', title: 'No music yet',
        text: 'Add audio files to your Music folder. MP3, WAV, OGG, M4A, FLAC, AAC and Opus work in most browsers.',
        action: { label: 'Open Music folder', icon: 'folder-open', onClick: () => ctx.openApp('files', { path: '/Music' }) },
      }));
    }

    async function playIndex(index, autoplay = true) {
      if (!state.tracks.length) return;
      const next = ((index % state.tracks.length) + state.tracks.length) % state.tracks.length;
      state.index = next;
      const track = state.tracks[next];
      state.currentTime = 0;
      state.duration = 0;
      if (seekEl) { seekEl.max = '0'; seekEl.value = '0'; seekEl.disabled = true; }
      audio.src = contentUrl(track.path, true);
      audio.load();
      updateNow();
      emitTime();
      if (autoplay) {
        try {
          await audio.play();
        } catch (error) {
          if (error?.name === 'NotAllowedError') {
            toast('The browser blocked autoplay. Press play to start listening.', 'info');
          } else if (error?.name !== 'AbortError') {
            toast('This track could not be played. The format may not be supported by your browser.', 'error');
          }
        }
      }
    }

    function togglePlay() {
      if (!state.tracks.length) return;
      if (state.index < 0) { playIndex(0, true); return; }
      if (audio.paused) {
        audio.play().catch((error) => {
          if (error?.name === 'NotAllowedError') toast('The browser blocked playback. Press play again.', 'info');
          else if (error?.name !== 'AbortError') toast('This track could not be played.', 'error');
        });
      } else {
        audio.pause();
      }
    }

    function nextTrack(delta, autoplay) {
      if (!state.tracks.length) return;
      if (state.index < 0) { playIndex(0, autoplay); return; }
      if (state.tracks.length === 1) {
        if (autoplay) { audio.currentTime = 0; audio.play().catch(() => {}); }
        return;
      }
      playIndex(state.index + delta, autoplay);
    }

    function previous() {
      if (!state.tracks.length) return;
      if (state.index >= 0 && audio.currentTime > 3) {
        audio.currentTime = 0;
        state.currentTime = 0;
        emitTime();
        return;
      }
      playIndex(state.index - 1, true);
    }

    // ---- Audio events ----
    audio.addEventListener('loadedmetadata', () => {
      state.duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      if (seekEl) seekEl.disabled = !state.duration;
      emitTime();
    });
    audio.addEventListener('durationchange', () => {
      state.duration = Number.isFinite(audio.duration) ? audio.duration : 0;
      emitTime();
    });
    audio.addEventListener('timeupdate', () => {
      state.currentTime = audio.currentTime || 0;
      if (!state.seeking) emitTime();
    });
    audio.addEventListener('play', () => {
      state.playing = true;
      updatePlayUI();
      updateNow();
    });
    audio.addEventListener('pause', () => {
      state.playing = false;
      updatePlayUI();
      updateNow();
    });
    audio.addEventListener('ended', () => {
      if (state.tracks.length > 1) nextTrack(1, true);
      else {
        state.playing = false;
        state.currentTime = 0;
        audio.currentTime = 0;
        updatePlayUI();
        emitTime();
        updateNow();
      }
    });
    audio.addEventListener('error', () => {
      if (state.destroyed || !audio.getAttribute('src')) return;
      toast('This track could not be played. The format may not be supported by your browser.', 'error');
    });

    // ---- Library ----
    async function loadLibrary(showLoader = true) {
      if (showLoader && !state.tracks.length) mount(root, loader('Tuning your library…'));
      const currentPath = currentTrack()?.path || null;
      try {
        const tracks = [];
        await collectAudio('/Music', 0, tracks);
        if (state.pendingPath) {
          try {
            const info = await api.stat(state.pendingPath);
            if (kindForEntry(info) === 'audio' && !tracks.some((t) => t.path === info.path)) tracks.unshift(info);
          } catch { /* removed since opening */ }
        }
        if (state.destroyed) return;
        tracks.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
        const hadTracks = state.tracks.length > 0;
        state.tracks = tracks;
        state.error = null;
        if (!tracks.length) {
          if (!audio.paused) audio.pause();
          audio.removeAttribute('src');
          state.index = -1;
          renderEmpty();
          return;
        }
        if (currentPath) {
          const nextIndex = tracks.findIndex((t) => t.path === currentPath);
          if (nextIndex >= 0) {
            state.index = nextIndex;
            buildPlayer();
            return;
          }
          // The playing track was removed or moved.
          if (!audio.paused) audio.pause();
          audio.removeAttribute('src');
          state.index = -1;
          state.playing = false;
          state.currentTime = 0;
          state.duration = 0;
        }
        if (!hadTracks) {
          buildPlayer();
        } else {
          buildPlayer();
        }
      } catch (error) {
        if (state.destroyed) return;
        state.error = error.message || 'Your music library could not be loaded.';
        mount(root, errorState(state.error, () => loadLibrary(false)));
      }
    }

    function onArgs(args) {
      if (!args?.path) return;
      (async () => {
        try {
          const info = await api.stat(args.path);
          if (kindForEntry(info) !== 'audio') return;
          let index = state.tracks.findIndex((t) => t.path === info.path);
          if (index === -1) {
            state.tracks.push(info);
            state.tracks.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
            index = state.tracks.findIndex((t) => t.path === info.path);
            buildPlayer();
          }
          playIndex(index, true);
        } catch (error) {
          toast(error.message || 'This track could not be opened.', 'error');
        }
      })();
    }

    function onKeydown(event) {
      if (state.destroyed || !ctx.isActive()) return;
      if (event.code !== 'Space') return;
      if (document.querySelector('.modal-backdrop')) return;
      if (event.target.closest('input, textarea, select, button, a')) return;
      event.preventDefault();
      togglePlay();
    }

    const scheduleReload = debounce(() => { if (!state.destroyed) loadLibrary(false); }, 260);
    const offFs = on('fs:changed', () => scheduleReload());
    document.addEventListener('keydown', onKeydown);

    await loadLibrary(true);
    if (state.pendingPath && state.tracks.length && !state.destroyed) {
      const path = state.pendingPath;
      const index = state.tracks.findIndex((t) => t.path === path);
      if (index >= 0) playIndex(index, true);
    }
    state.pendingPath = null;

    return {
      onArgs,
      destroy() {
        state.destroyed = true;
        offFs();
        scheduleReload.cancel();
        document.removeEventListener('keydown', onKeydown);
        try {
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
        } catch { /* noop */ }
      },
    };
  },
};

export default musicApp;
