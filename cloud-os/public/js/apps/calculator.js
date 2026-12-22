import { h, mount, iconEl } from '../ui.js';

const KEYS = [
  { label: 'AC', action: 'clear', cls: 'calc-fn', key: 'Escape' },
  { label: '±', action: 'negate', cls: 'calc-fn', key: 'n' },
  { label: '%', action: 'percent', cls: 'calc-fn', key: '%' },
  { label: '÷', action: 'operator', value: '÷', cls: 'calc-op', key: '/' },
  { label: '7', digit: '7', cls: 'calc-num' },
  { label: '8', digit: '8', cls: 'calc-num' },
  { label: '9', digit: '9', cls: 'calc-num' },
  { label: '×', action: 'operator', value: '×', cls: 'calc-op', key: '*' },
  { label: '4', digit: '4', cls: 'calc-num' },
  { label: '5', digit: '5', cls: 'calc-num' },
  { label: '6', digit: '6', cls: 'calc-num' },
  { label: '−', action: 'operator', value: '−', cls: 'calc-op', key: '-' },
  { label: '1', digit: '1', cls: 'calc-num' },
  { label: '2', digit: '2', cls: 'calc-num' },
  { label: '3', digit: '3', cls: 'calc-num' },
  { label: '+', action: 'operator', value: '+', cls: 'calc-op', key: '+' },
  { label: '0', digit: '0', cls: 'calc-num calc-zero' },
  { label: '.', action: 'dot', cls: 'calc-num', key: '.' },
  { label: '=', action: 'equals', cls: 'calc-eq', key: 'Enter' },
];

function compute(a, b, op) {
  switch (op) {
    case '+': return a + b;
    case '−': return a - b;
    case '×': return a * b;
    case '÷': return b === 0 ? null : a / b;
    default: return b;
  }
}

function cleanNumber(value) {
  if (!Number.isFinite(value)) return null;
  const rounded = Math.round((value + Number.EPSILON) * 1e10) / 1e10;
  const text = String(rounded);
  if (text.includes('e')) return rounded.toExponential(6).replace('e+', 'e');
  return text;
}

function formatDisplay(raw) {
  if (raw === 'Error') return raw;
  const negative = raw.startsWith('-');
  const body = negative ? raw.slice(1) : raw;
  const [intPart, fracPart] = body.split('.');
  const grouped = (intPart || '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '−' : ''}${grouped}${fracPart !== undefined ? `.${fracPart}` : raw.endsWith('.') ? '.' : ''}`;
}

export const calculatorApp = {
  name: 'Calculator',
  multi: false,

  async mount(ctx) {
    const state = {
      display: '0', previous: null, operator: null, overwrite: false, error: false,
      expression: '', history: [], destroyed: false,
    };

    const expressionEl = h('div', { class: 'calc-expression', 'aria-live': 'polite' });
    const resultEl = h('div', { class: 'calc-result', role: 'status', 'aria-live': 'polite' }, '0');
    const historyList = h('div', { class: 'calc-history-list' });
    const historyClear = h('button', {
      class: 'calc-history-clear', type: 'button', title: 'Clear history', 'aria-label': 'Clear history',
      html: iconEl('trash', 14).outerHTML, onClick: () => { state.history = []; renderHistory(); },
    });
    const historyPanel = h('aside', { class: 'calc-history', 'aria-label': 'Calculation history' },
      h('div', { class: 'calc-history-head' }, h('span', {}, 'History'), historyClear),
      historyList,
    );

    const pad = h('div', { class: 'calc-pad' });
    const buttons = new Map();
    for (const item of KEYS) {
      const btn = h('button', {
        class: `calc-key ${item.cls}${item.digit === '0' ? ' calc-zero' : ''}`, type: 'button',
        dataset: { key: item.key || item.digit || item.label },
        'aria-label': item.label === '±' ? 'Toggle sign' : item.label,
      }, item.label);
      btn.addEventListener('click', () => press(item));
      buttons.set(item.label, btn);
      pad.append(btn);
    }

    const card = h('div', { class: 'calc-card' },
      h('div', { class: 'calc-display' }, expressionEl, resultEl),
      h('div', { class: 'calc-body' }, pad, historyPanel),
    );
    const root = h('div', { class: 'app calculator-app' }, card);
    mount(ctx.root, root);

    function refresh() {
      const shown = formatDisplay(state.display);
      resultEl.textContent = shown;
      resultEl.classList.toggle('is-error', state.error);
      resultEl.classList.toggle('is-long', shown.length > 10);
      resultEl.classList.toggle('is-xlong', shown.length > 15);
      expressionEl.textContent = state.expression || '\u00a0';
      const clearBtn = buttons.get('AC');
      if (clearBtn) clearBtn.textContent = (state.display !== '0' || state.operator || state.previous !== null) && !state.error ? 'C' : 'AC';
    }

    function renderHistory() {
      historyList.replaceChildren();
      if (!state.history.length) {
        historyList.append(h('p', { class: 'calc-history-empty' }, 'Your calculations will appear here.'));
        return;
      }
      state.history.forEach((entry) => {
        historyList.append(h('button', {
          class: 'calc-history-item', type: 'button', title: 'Use this result',
          onClick: () => {
            state.display = entry.result;
            state.expression = entry.expression;
            state.operator = null;
            state.previous = null;
            state.overwrite = true;
            state.error = false;
            refresh();
          },
        },
          h('span', { class: 'calc-history-exp' }, entry.expression),
          h('span', { class: 'calc-history-res' }, `= ${formatDisplay(entry.result)}`),
        ));
      });
      historyList.scrollTop = historyList.scrollHeight;
    }

    function resetAll() {
      state.display = '0';
      state.previous = null;
      state.operator = null;
      state.overwrite = false;
      state.error = false;
      state.expression = '';
      refresh();
    }

    function fail(message) {
      state.display = 'Error';
      state.expression = message;
      state.error = true;
      state.previous = null;
      state.operator = null;
      state.overwrite = true;
      refresh();
    }

    function inputDigit(digit) {
      if (state.error) resetAll();
      if (state.overwrite) {
        state.display = digit;
        state.overwrite = false;
      } else {
        const digits = state.display.replace(/[-.]/g, '');
        if (digits.length >= 15 && state.display !== '0') return;
        state.display = state.display === '0' ? digit : state.display + digit;
      }
      refresh();
    }

    function inputDot() {
      if (state.error) resetAll();
      if (state.overwrite) {
        state.display = '0.';
        state.overwrite = false;
      } else if (!state.display.includes('.')) {
        state.display += '.';
      }
      refresh();
    }

    function chooseOperator(op) {
      if (state.error) return;
      const value = Number(state.display) || 0;
      if (state.operator !== null && state.previous !== null && !state.overwrite) {
        const result = compute(state.previous, value, state.operator);
        const text = result === null ? null : cleanNumber(result);
        if (text === null) { fail('Cannot divide by 0'); return; }
        state.previous = Number(text);
        state.display = text;
      } else if (state.previous === null || state.operator === null) {
        state.previous = value;
      } else if (state.overwrite && state.previous !== null) {
        // Chain onto the result already on screen, e.g. 6 × = + 2.
        state.previous = value;
      }
      state.operator = op;
      state.overwrite = true;
      state.expression = `${formatDisplay(cleanNumber(state.previous) ?? '0')} ${op}`;
      refresh();
    }

    function equals() {
      if (state.error) return;
      if (state.operator === null || state.previous === null) {
        state.expression = `${formatDisplay(state.display)} =`;
        state.overwrite = true;
        refresh();
        return;
      }
      const rightRaw = Number(state.display) || 0;
      const leftRaw = state.previous;
      const op = state.operator;
      const expression = `${formatDisplay(cleanNumber(leftRaw) ?? '0')} ${op} ${formatDisplay(cleanNumber(rightRaw) ?? '0')} =`;
      const result = compute(leftRaw, rightRaw, op);
      const text = result === null ? null : cleanNumber(result);
      if (text === null) { fail('Cannot divide by 0'); return; }
      state.display = text;
      state.previous = null;
      state.operator = null;
      state.overwrite = true;
      state.expression = expression;
      state.history.push({ expression, result: text });
      if (state.history.length > 30) state.history.shift();
      renderHistory();
      refresh();
    }

    function press(item) {
      if (item.digit !== undefined) { inputDigit(item.digit); return; }
      switch (item.action) {
        case 'clear': resetAll(); break;
        case 'dot': inputDot(); break;
        case 'operator': chooseOperator(item.value); break;
        case 'equals': equals(); break;
        case 'negate':
          if (state.error) break;
          if (state.display !== '0') state.display = state.display.startsWith('-') ? state.display.slice(1) : `-${state.display}`;
          refresh();
          break;
        case 'percent': {
          if (state.error) break;
          const value = (Number(state.display) || 0) / 100;
          state.display = cleanNumber(value) || '0';
          state.overwrite = true;
          refresh();
          break;
        }
        case 'backspace':
          if (state.error) { resetAll(); break; }
          if (state.overwrite) break;
          state.display = state.display.length > 1 ? state.display.slice(0, -1) : '0';
          if (state.display === '-') state.display = '0';
          refresh();
          break;
        default: break;
      }
    }

    function onKeydown(event) {
      if (state.destroyed || !ctx.isActive()) return;
      if (document.querySelector('.modal-backdrop')) return;
      const interactive = event.target.closest('button, input, textarea, select, a');
      if (interactive && (event.key === 'Enter' || event.key === ' ')) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (/^[0-9]$/.test(event.key)) { event.preventDefault(); inputDigit(event.key); return; }
      if (event.key === '.') { event.preventDefault(); inputDot(); return; }
      if (event.key === '+') { event.preventDefault(); chooseOperator('+'); return; }
      if (event.key === '-') { event.preventDefault(); chooseOperator('−'); return; }
      if (event.key === '*') { event.preventDefault(); chooseOperator('×'); return; }
      if (event.key === '/') { event.preventDefault(); chooseOperator('÷'); return; }
      if (event.key === 'Enter' || event.key === '=') { event.preventDefault(); equals(); return; }
      if (event.key === 'Escape') { event.preventDefault(); resetAll(); return; }
      if (event.key === 'Backspace') { event.preventDefault(); press({ action: 'backspace' }); return; }
      if (event.key === '%') { event.preventDefault(); press({ action: 'percent' }); return; }
    }

    document.addEventListener('keydown', onKeydown);
    refresh();
    renderHistory();

    return {
      destroy() {
        state.destroyed = true;
        document.removeEventListener('keydown', onKeydown);
      },
    };
  },
};

export default calculatorApp;
