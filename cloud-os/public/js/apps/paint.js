import { api } from '../api.js';
import {
  h, mount, iconEl, toast, confirmDialog, emit, setBusy,
} from '../ui.js';

const WIDTH = 960;
const HEIGHT = 640;
const PAPER = '#fffdf8';
const MAX_HISTORY = 20;

const COLORS = [
  { name: 'Ink', value: '#182231' },
  { name: 'Coral', value: '#ff7a59' },
  { name: 'Amber', value: '#ffb44a' },
  { name: 'Mint', value: '#39c5a3' },
  { name: 'Sky', value: '#38bdf8' },
  { name: 'Cobalt', value: '#4f6ef7' },
  { name: 'Berry', value: '#e2558f' },
  { name: 'Snow', value: '#ffffff' },
];

function saveName(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `Painting-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.png`;
}

export const paintApp = {
  name: 'Paint',
  multi: false,

  async mount(ctx) {
    const state = {
      tool: 'brush', color: COLORS[0].value, size: 10, drawing: false, last: null,
      undo: [], redo: [], saving: false, destroyed: false, pointerId: null,
    };

    const canvas = h('canvas', {
      class: 'paint-canvas', width: WIDTH, height: HEIGHT, 'aria-label': 'Drawing canvas',
      'data-autofocus': '', tabindex: '0',
    });
    const drawing = canvas.getContext('2d', { willReadFrequently: true });
    drawing.fillStyle = PAPER;
    drawing.fillRect(0, 0, WIDTH, HEIGHT);

    const toolButtons = new Map();
    function makeToolButton(tool, label, iconName) {
      const btn = h('button', {
        class: 'paint-tool', type: 'button', dataset: { tool }, 'aria-pressed': String(tool === state.tool), title: label,
        html: `${iconEl(iconName, 17).outerHTML}<span>${label}</span>`,
        onClick: () => setTool(tool),
      });
      toolButtons.set(tool, btn);
      return btn;
    }

    const palette = h('div', { class: 'paint-palette', role: 'group', 'aria-label': 'Brush colors' });
    const swatchButtons = new Map();
    COLORS.forEach((color) => {
      const btn = h('button', {
        class: `paint-swatch${color.value === state.color ? ' active' : ''}`, type: 'button',
        style: `background:${color.value}`, 'aria-label': `${color.name} color`, title: color.name,
        'aria-pressed': String(color.value === state.color),
        onClick: () => setColor(color.value),
      });
      swatchButtons.set(color.value, btn);
      palette.append(btn);
    });

    const customColor = h('input', {
      class: 'paint-color-input', type: 'color', value: state.color, 'aria-label': 'Custom color', title: 'Custom color',
    });
    customColor.addEventListener('input', () => setColor(customColor.value));
    palette.append(h('label', { class: 'paint-custom', title: 'Custom color' }, customColor, h('span', { html: iconEl('plus', 13).outerHTML })));

    const sizeLabel = h('span', { class: 'paint-size-label' }, `${state.size}px`);
    const sizeInput = h('input', {
      class: 'range paint-size', type: 'range', min: '1', max: '48', step: '1', value: String(state.size),
      'aria-label': 'Brush size',
    });
    sizeInput.addEventListener('input', () => {
      state.size = Number(sizeInput.value);
      sizeLabel.textContent = `${state.size}px`;
    });

    const undoBtn = h('button', {
      class: 'icon-btn', type: 'button', title: 'Undo (Ctrl/Cmd+Z)', 'aria-label': 'Undo', disabled: true,
      html: iconEl('undo', 18).outerHTML, onClick: undo,
    });
    const redoBtn = h('button', {
      class: 'icon-btn', type: 'button', title: 'Redo (Ctrl/Cmd+Shift+Z)', 'aria-label': 'Redo', disabled: true,
      html: iconEl('redo', 18).outerHTML, onClick: redo,
    });
    const clearBtn = h('button', {
      class: 'btn btn-ghost btn-compact', type: 'button', title: 'Clear canvas', onClick: clearCanvas,
      html: `${iconEl('trash', 16).outerHTML}<span class="btn-label">Clear</span>`,
    });
    const saveBtn = h('button', {
      class: 'btn btn-primary btn-compact', type: 'button', title: 'Save as PNG to /Pictures', onClick: savePng,
      html: `${iconEl('save', 16).outerHTML}<span>Save PNG</span>`,
    });

    const toolbar = h('div', { class: 'paint-toolbar' },
      h('div', { class: 'paint-group' }, makeToolButton('brush', 'Brush', 'paint'), makeToolButton('eraser', 'Eraser', 'eraser')),
      h('div', { class: 'paint-group paint-colors' }, palette),
      h('label', { class: 'paint-size-wrap' }, h('span', { class: 'paint-size-caption' }, 'Size'), sizeInput, sizeLabel),
      h('div', { class: 'paint-spacer' }),
      h('div', { class: 'paint-group' }, undoBtn, redoBtn, clearBtn, saveBtn),
    );

    const stage = h('div', { class: 'paint-stage' },
      h('div', { class: 'paint-canvas-wrap' }, canvas),
    );
    const root = h('div', { class: 'app paint-app' }, toolbar, stage);
    mount(ctx.root, root);

    // ---- State helpers ----
    function refreshHistoryButtons() {
      undoBtn.disabled = state.undo.length === 0;
      redoBtn.disabled = state.redo.length === 0;
    }

    function pushUndo() {
      try {
        state.undo.push(drawing.getImageData(0, 0, WIDTH, HEIGHT));
        if (state.undo.length > MAX_HISTORY) state.undo.shift();
        state.redo = [];
        refreshHistoryButtons();
      } catch { /* snapshots are best-effort */ }
    }

    function undo() {
      if (!state.undo.length) return;
      try {
        state.redo.push(drawing.getImageData(0, 0, WIDTH, HEIGHT));
        if (state.redo.length > MAX_HISTORY) state.redo.shift();
        drawing.putImageData(state.undo.pop(), 0, 0);
      } catch { /* noop */ }
      refreshHistoryButtons();
    }

    function redo() {
      if (!state.redo.length) return;
      try {
        state.undo.push(drawing.getImageData(0, 0, WIDTH, HEIGHT));
        if (state.undo.length > MAX_HISTORY) state.undo.shift();
        drawing.putImageData(state.redo.pop(), 0, 0);
      } catch { /* noop */ }
      refreshHistoryButtons();
    }

    function setTool(tool) {
      state.tool = tool;
      for (const [name, btn] of toolButtons) {
        btn.classList.toggle('active', name === tool);
        btn.setAttribute('aria-pressed', String(name === tool));
      }
      canvas.style.cursor = tool === 'eraser' ? 'cell' : 'crosshair';
    }

    function setColor(color) {
      state.color = color;
      customColor.value = /^#[0-9a-f]{6}$/i.test(color) ? color : '#000000';
      for (const [value, btn] of swatchButtons) {
        const active = value.toLowerCase() === color.toLowerCase();
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
      if (state.tool === 'eraser') setTool('brush');
    }

    // ---- Drawing ----
    function pointFromEvent(event) {
      const rect = canvas.getBoundingClientRect();
      return {
        x: (event.clientX - rect.left) * (WIDTH / rect.width),
        y: (event.clientY - rect.top) * (HEIGHT / rect.height),
      };
    }

    function strokeStyle() {
      return state.tool === 'eraser' ? PAPER : state.color;
    }

    function dot(point) {
      drawing.save();
      drawing.fillStyle = strokeStyle();
      drawing.beginPath();
      drawing.arc(point.x, point.y, state.size / 2, 0, Math.PI * 2);
      drawing.fill();
      drawing.restore();
    }

    function line(from, to) {
      drawing.save();
      drawing.strokeStyle = strokeStyle();
      drawing.lineWidth = state.size;
      drawing.lineCap = 'round';
      drawing.lineJoin = 'round';
      drawing.beginPath();
      drawing.moveTo(from.x, from.y);
      drawing.lineTo(to.x, to.y);
      drawing.stroke();
      drawing.restore();
    }

    canvas.addEventListener('pointerdown', (event) => {
      if (event.button !== undefined && event.button !== 0 && event.pointerType === 'mouse') return;
      event.preventDefault();
      canvas.focus({ preventScroll: true });
      try { canvas.setPointerCapture(event.pointerId); } catch { /* noop */ }
      pushUndo();
      state.drawing = true;
      state.pointerId = event.pointerId;
      state.last = pointFromEvent(event);
      dot(state.last);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!state.drawing || (state.pointerId !== null && event.pointerId !== state.pointerId)) return;
      event.preventDefault();
      const point = pointFromEvent(event);
      line(state.last, point);
      state.last = point;
    });
    function finishStroke(event) {
      if (!state.drawing) return;
      if (event && state.pointerId !== null && event.pointerId !== undefined && event.pointerId !== state.pointerId) return;
      state.drawing = false;
      state.last = null;
      if (event && state.pointerId !== null) {
        try { canvas.releasePointerCapture(state.pointerId); } catch { /* noop */ }
      }
      state.pointerId = null;
    }
    canvas.addEventListener('pointerup', finishStroke);
    canvas.addEventListener('pointercancel', finishStroke);
    canvas.addEventListener('lostpointercapture', () => { state.drawing = false; state.last = null; state.pointerId = null; });

    async function clearCanvas() {
      if (!state.undo.length && !hasMarks()) {
        drawing.fillStyle = PAPER;
        drawing.fillRect(0, 0, WIDTH, HEIGHT);
        return;
      }
      const ok = await confirmDialog({
        title: 'Clear the canvas?', message: 'This replaces your drawing with a blank page. You can undo it once.',
        confirmText: 'Clear canvas', danger: true, iconName: 'eraser',
      });
      if (!ok) return;
      pushUndo();
      drawing.fillStyle = PAPER;
      drawing.fillRect(0, 0, WIDTH, HEIGHT);
    }

    function hasMarks() {
      // The canvas starts blank; checking the undo stack is the cheap path, so
      // treat any stroke as marks. This helper exists to keep clearCanvas clear.
      return false;
    }

    async function savePng() {
      if (state.saving) return;
      state.saving = true;
      setBusy(saveBtn, true, 'Saving…');
      try {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('The canvas could not be exported as PNG.');
        const name = saveName();
        await api.upload('/Pictures', blob, name);
        if (state.destroyed) return;
        toast(`Saved to /Pictures/${name}`, 'success');
        emit('fs:changed');
      } catch (error) {
        toast(error.message || 'The painting could not be saved.', 'error');
      } finally {
        state.saving = false;
        if (!state.destroyed) setBusy(saveBtn, false);
      }
    }

    function onKeydown(event) {
      if (state.destroyed || !ctx.isActive()) return;
      if (document.querySelector('.modal-backdrop')) return;
      if (event.target.closest('input, textarea, select')) return;
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
      } else if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
      } else if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault();
        savePng();
      }
    }

    document.addEventListener('keydown', onKeydown);
    setTool('brush');
    refreshHistoryButtons();

    return {
      destroy() {
        state.destroyed = true;
        document.removeEventListener('keydown', onKeydown);
      },
    };
  },
};

export default paintApp;
