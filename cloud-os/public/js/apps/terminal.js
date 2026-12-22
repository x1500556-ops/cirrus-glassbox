import { api } from '../api.js';
import {
  h, mount, clear, iconEl, formatBytes, formatFileDate, joinPath, dirname, basename,
  normalizePath, emit, debounce,
} from '../ui.js';

const HELP = [
  ['help', 'Show this list of commands'],
  ['ls [-l] [-a] [path]', 'List files and folders'],
  ['cd [path]', 'Change folder (~ or / goes to All files)'],
  ['pwd', 'Print the current folder'],
  ['cat <file>', 'Print a text file'],
  ['mkdir <folder…>', 'Create folders'],
  ['touch <file…>', 'Create an empty file if it is missing'],
  ['rm [-r] <path…>', 'Move files or folders to Trash'],
  ['cp [-r] <src> <dest>', 'Copy a file or folder'],
  ['mv <src> <dest>', 'Move or rename a file or folder'],
  ['echo <text> [> file | >> file]', 'Print text, or write / append it to a file'],
  ['open <path>', 'Open a file or folder in its app'],
  ['tree [path]', 'Show a folder tree (up to 3 levels)'],
  ['df', 'Show storage use'],
  ['date', 'Show the current date and time'],
  ['whoami', 'Show your username'],
  ['clear', 'Clear the terminal'],
];

function tokenize(line) {
  const tokens = [];
  let current = '';
  let quote = null;
  let has = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) { quote = null; }
      else if (ch === '\\' && quote === '"' && i + 1 < line.length) { current += line[i + 1]; i += 1; has = true; }
      else { current += ch; has = true; }
    } else if (ch === '"' || ch === "'") {
      quote = ch; has = true;
    } else if (ch === '\\' && i + 1 < line.length) {
      current += line[i + 1]; i += 1; has = true;
    } else if (/\s/.test(ch)) {
      if (has) { tokens.push(current); current = ''; has = false; }
    } else if (ch === '>') {
      if (has) { tokens.push(current); current = ''; has = false; }
      if (line[i + 1] === '>') { tokens.push('>>'); i += 1; } else { tokens.push('>'); }
    } else {
      current += ch; has = true;
    }
  }
  if (quote) throw new Error('Unclosed quote — add the matching quote.');
  if (has) tokens.push(current);
  return tokens;
}

function friendly(error) {
  if (!error) return 'Unknown error';
  if (error.status === 404) return 'No such file or directory';
  if (error.status === 403) return 'Permission denied';
  if (error.status === 409) return 'File exists';
  if (error.status === 400) return error.message || 'Invalid request';
  return error.message || 'Something went wrong';
}

function sortEntries(entries) {
  return [...entries].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

export const terminalApp = {
  name: 'Terminal',
  multi: false,

  async mount(ctx) {
    const state = { cwd: '/', history: [], histPos: 0, running: false, destroyed: false };

    const outputEl = h('div', { class: 'term-output', role: 'log', 'aria-live': 'polite', 'aria-label': 'Terminal output' });
    const promptLabel = h('span', { class: 'term-prompt-label' });
    const input = h('input', {
      class: 'term-input', type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: false,
      'aria-label': 'Terminal command', 'data-autofocus': '', placeholder: 'Type a command…',
    });
    const inputRow = h('div', { class: 'term-input-row' }, promptLabel, input);
    const root = h('div', { class: 'app terminal-app' },
      h('div', { class: 'term-top' },
        h('span', { class: 'term-top-title', html: `${iconEl('terminal', 15).outerHTML}<span>Cirrus Shell</span>` }),
        h('span', { class: 'term-top-hint' }, 'Virtual files only · your device stays untouched'),
      ),
      outputEl,
      inputRow,
    );
    mount(ctx.root, root);

    function scrollBottom() { outputEl.scrollTop = outputEl.scrollHeight; }
    function print(text = '', cls = '') {
      outputEl.append(h('div', { class: `term-line${cls ? ` ${cls}` : ''}` }, text));
      scrollBottom();
    }
    function printNodes(nodes, cls = '') {
      outputEl.append(h('div', { class: `term-line${cls ? ` ${cls}` : ''}` }, ...nodes));
      scrollBottom();
    }
    function errorLine(text) { print(text, 'term-error'); }

    function promptText() {
      return `~${state.cwd === '/' ? '' : state.cwd}`;
    }
    function updatePrompt() {
      promptLabel.textContent = `cirrus ${promptText()} $`;
    }
    function resolve(inputPath) {
      if (!inputPath || inputPath === '~') return '/';
      if (inputPath === '..') return dirname(state.cwd);
      if (inputPath === '.') return state.cwd;
      return normalizePath(inputPath, state.cwd);
    }
    function splitFlags(args) {
      const flags = new Set();
      const rest = [];
      for (const arg of args) {
        if (arg.startsWith('-') && arg.length > 1 && !/^-\d/.test(arg)) {
          for (const ch of arg.slice(1)) flags.add(ch);
        } else rest.push(arg);
      }
      return { flags, rest };
    }

    print('Cirrus Shell', 'term-welcome');
    print("Type 'help' to see what you can do. Commands act on your cloud files, never on your device.", 'term-muted');
    print('');

    // ---- Commands ----
    async function cmdHelp() {
      print('Available commands', 'term-section');
      printNodes(HELP.map(([cmd, desc]) => h('div', { class: 'term-help-row' },
        h('span', { class: 'term-help-cmd' }, cmd),
        h('span', { class: 'term-help-desc' }, desc),
      )));
    }

    async function cmdLs(args) {
      const { flags, rest } = splitFlags(args);
      const targetArg = rest[0];
      const target = resolve(targetArg);
      const data = await api.list(target);
      const showHidden = flags.has('a');
      const entries = sortEntries(data.entries || []).filter((entry) => showHidden || !entry.name.startsWith('.'));
      if (!entries.length) return;
      if (flags.has('l')) {
        for (const entry of entries) {
          const isDir = entry.type === 'folder';
          const mode = isDir ? 'drwxr-xr-x' : '-rw-r--r--';
          const size = isDir ? '-' : formatBytes(entry.size);
          const date = formatFileDate(entry.mtime);
          printNodes([
            h('span', { class: 'term-dim' }, `${mode}  ${size.padStart(9)}  ${date.padEnd(15)}  `),
            h('span', { class: isDir ? 'term-dir' : entry.kind === 'code' ? 'term-code' : 'term-file' }, `${entry.name}${isDir ? '/' : ''}`),
          ]);
        }
      } else {
        const nodes = [];
        entries.forEach((entry, index) => {
          const isDir = entry.type === 'folder';
          nodes.push(h('span', { class: isDir ? 'term-dir' : entry.kind === 'code' ? 'term-code' : 'term-file' }, `${entry.name}${isDir ? '/' : ''}`));
          if (index < entries.length - 1) nodes.push(h('span', { class: 'term-gap' }, '  '));
        });
        printNodes(nodes);
      }
    }

    async function cmdCd(args) {
      const targetArg = args[0] || '/';
      const target = resolve(targetArg);
      try {
        const data = await api.list(target);
        state.cwd = data.path || target;
        updatePrompt();
      } catch (error) {
        errorLine(`cd: ${targetArg}: ${error.status === 404 ? 'No such file or directory' : friendly(error)}`);
      }
    }

    async function cmdCat(args) {
      if (!args.length) { errorLine('cat: missing file operand'); return; }
      for (const arg of args) {
        try {
          const data = await api.readFile(resolve(arg));
          if (data.content.length) print(data.content.replace(/\n$/, ''), 'term-file-content');
        } catch (error) {
          errorLine(`cat: ${arg}: ${friendly(error)}`);
        }
      }
    }

    async function cmdMkdir(args) {
      const { rest } = splitFlags(args);
      if (!rest.length) { errorLine('mkdir: missing operand'); return; }
      for (const arg of rest) {
        try { await api.createFolder(resolve(arg)); }
        catch (error) { errorLine(`mkdir: cannot create directory '${arg}': ${friendly(error)}`); }
      }
    }

    async function cmdTouch(args) {
      if (!args.length) { errorLine('touch: missing file operand'); return; }
      for (const arg of args) {
        const target = resolve(arg);
        try {
          const info = await api.stat(target);
          if (info.type === 'folder') errorLine(`touch: '${arg}': Is a directory`);
        } catch (error) {
          if (error.status === 404) {
            try { await api.writeContent(target, ''); }
            catch (writeError) { errorLine(`touch: cannot touch '${arg}': ${friendly(writeError)}`); }
          } else errorLine(`touch: cannot touch '${arg}': ${friendly(error)}`);
        }
      }
    }

    async function cmdRm(args) {
      const { flags, rest } = splitFlags(args);
      const recursive = flags.has('r') || flags.has('R');
      if (!rest.length) { errorLine('rm: missing operand'); return; }
      for (const arg of rest) {
        const target = resolve(arg);
        if (target === '/') { errorLine(`rm: refusing to remove the root folder`); continue; }
        try {
          const info = await api.stat(target);
          if (info.type === 'folder' && !recursive) {
            errorLine(`rm: cannot remove '${arg}': Is a directory (use rm -r)`);
            continue;
          }
          await api.remove(target);
        } catch (error) {
          errorLine(`rm: cannot remove '${arg}': ${friendly(error)}`);
        }
      }
    }

    async function transfer(args, mode) {
      const { flags, rest } = splitFlags(args);
      const recursive = flags.has('r') || flags.has('R');
      if (rest.length !== 2) { errorLine(`${mode}: usage: ${mode} ${mode === 'cp' ? '[-r] ' : ''}<source> <destination>`); return; }
      const [srcArg, destArg] = rest;
      const src = resolve(srcArg);
      let dest = resolve(destArg);
      try {
        const info = await api.stat(src);
        if (info.type === 'folder' && !recursive && mode === 'cp') {
          errorLine(`cp: -r not specified; omitting directory '${srcArg}'`);
          return;
        }
        try {
          const destInfo = await api.stat(dest);
          if (destInfo.type === 'folder') dest = joinPath(dest, basename(src));
        } catch (error) {
          if (error.status !== 404) throw error;
        }
        if (mode === 'cp') await api.copy(src, dest);
        else await api.move(src, dest);
      } catch (error) {
        errorLine(`${mode}: cannot ${mode === 'cp' ? 'copy' : 'move'} '${srcArg}': ${friendly(error)}`);
      }
    }

    async function cmdEcho(args) {
      const redirectIndex = args.findIndex((token) => token === '>' || token === '>>');
      if (redirectIndex === -1) { print(args.join(' ')); return; }
      const append = args[redirectIndex] === '>>';
      const words = args.slice(0, redirectIndex);
      const targetArg = args[redirectIndex + 1];
      if (!targetArg) { errorLine('echo: missing file name after redirect'); return; }
      const target = resolve(targetArg);
      const text = `${words.join(' ')}\n`;
      try {
        let existing = '';
        if (append) {
          try { existing = (await api.readFile(target)).content; }
          catch (error) { if (error.status !== 404) throw error; }
        }
        await api.writeContent(target, append ? existing + text : text);
      } catch (error) {
        errorLine(`echo: ${targetArg}: ${friendly(error)}`);
      }
    }

    async function cmdOpen(args) {
      if (!args.length) { errorLine('open: missing file operand'); return; }
      const target = resolve(args[0]);
      try {
        const info = await api.stat(target);
        if (info.type === 'folder') ctx.openApp('files', { path: target });
        else ctx.openFile(target, info);
      } catch (error) {
        errorLine(`open: ${args[0]}: ${friendly(error)}`);
      }
    }

    async function cmdTree(args) {
      const target = resolve(args[0] || '.');
      let info;
      try { info = await api.stat(target); }
      catch (error) { errorLine(`tree: ${args[0] || target}: ${friendly(error)}`); return; }
      if (info.type !== 'folder') { print(target, 'term-dir'); return; }
      print(args[0] || target, 'term-dir');
      let count = 0;
      async function walk(dir, prefix, depth) {
        if (depth > 3 || count > 200) return;
        const data = await api.list(dir);
        const entries = sortEntries((data.entries || []).filter((entry) => !entry.name.startsWith('.')));
        for (let i = 0; i < entries.length; i += 1) {
          if (count > 200) { printNodes([h('span', { class: 'term-dim' }, `${prefix}└── …`)]); return; }
          const entry = entries[i];
          const last = i === entries.length - 1;
          count += 1;
          printNodes([
            h('span', { class: 'term-dim' }, `${prefix}${last ? '└── ' : '├── '}`),
            h('span', { class: entry.type === 'folder' ? 'term-dir' : entry.kind === 'code' ? 'term-code' : 'term-file' }, `${entry.name}${entry.type === 'folder' ? '/' : ''}`),
          ]);
          if (entry.type === 'folder' && depth < 3) await walk(entry.path, `${prefix}${last ? '    ' : '│   '}`, depth + 1);
        }
      }
      try { await walk(target, '', 1); }
      catch (error) { errorLine(`tree: ${friendly(error)}`); }
    }

    async function cmdDf() {
      const data = await api.storage();
      const capacity = (data.used || 0) + (data.available || 0);
      const usePct = capacity > 0 ? Math.round((data.used / capacity) * 100) : 0;
      print('Filesystem       Used   Available   Use%', 'term-section');
      printNodes([h('span', { class: 'term-file' }, `cirrus    ${formatBytes(data.used).padStart(10)}  ${formatBytes(data.available).padStart(10)}  ${String(usePct).padStart(4)}%`)]);
      print(`${data.fileCount ?? 0} files, ${data.folderCount ?? 0} folders`, 'term-muted');
    }

    const MUTATING = new Set(['mkdir', 'touch', 'rm', 'cp', 'mv', 'echo']);

    async function execute(line) {
      let args;
      try { args = tokenize(line); } catch (error) { errorLine(error.message); return; }
      if (!args.length) return;
      const [cmd, ...rest] = args;
      try {
        switch (cmd) {
          case 'help': case '?': await cmdHelp(); break;
          case 'ls': case 'll': await cmdLs(cmd === 'll' ? ['-l', ...rest] : rest); break;
          case 'cd': await cmdCd(rest); break;
          case 'pwd': print(state.cwd); break;
          case 'cat': await cmdCat(rest); break;
          case 'mkdir': await cmdMkdir(rest); break;
          case 'touch': await cmdTouch(rest); break;
          case 'rm': await cmdRm(rest); break;
          case 'cp': await transfer(rest, 'cp'); break;
          case 'mv': await transfer(rest, 'mv'); break;
          case 'echo': await cmdEcho(rest); break;
          case 'open': await cmdOpen(rest); break;
          case 'tree': await cmdTree(rest); break;
          case 'df': await cmdDf(); break;
          case 'date': print(new Date().toString()); break;
          case 'whoami': print(ctx.getUser().username); break;
          case 'clear': clear(outputEl); break;
          case 'exit': print('Close the window to leave Cirrus Shell.', 'term-muted'); break;
          default: errorLine(`${cmd}: command not found. Type 'help' for available commands.`);
        }
      } catch (error) {
        errorLine(`${cmd}: ${friendly(error)}`);
      }
      if (MUTATING.has(cmd)) emit('fs:changed');
    }

    async function submit() {
      if (state.running) return;
      const line = input.value;
      input.value = '';
      outputEl.append(h('div', { class: 'term-line term-echo' },
        h('span', { class: 'term-prompt-inline' }, `cirrus ${promptText()} $`), ' ', line,
      ));
      scrollBottom();
      const trimmed = line.trim();
      if (!trimmed) return;
      if (state.history[state.history.length - 1] !== trimmed) state.history.push(trimmed);
      state.histPos = state.history.length;
      state.running = true;
      input.disabled = true;
      try {
        await execute(line);
      } finally {
        state.running = false;
        if (!state.destroyed) {
          input.disabled = false;
          input.focus({ preventScroll: true });
        }
      }
    }

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (!state.history.length) return;
        state.histPos = Math.max(0, state.histPos - 1);
        input.value = state.history[state.histPos] || '';
        window.setTimeout(() => input.setSelectionRange(input.value.length, input.value.length), 0);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (state.histPos >= state.history.length - 1) {
          state.histPos = state.history.length;
          input.value = '';
        } else {
          state.histPos += 1;
          input.value = state.history[state.histPos] || '';
        }
      } else if (event.ctrlKey && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        clear(outputEl);
      } else if (event.ctrlKey && event.key.toLowerCase() === 'c') {
        event.preventDefault();
        outputEl.append(h('div', { class: 'term-line term-echo' },
          h('span', { class: 'term-prompt-inline' }, `cirrus ${promptText()} $`), ' ', `${input.value}^C`,
        ));
        input.value = '';
        scrollBottom();
      }
    });

    root.addEventListener('pointerdown', (event) => {
      if (event.target.closest('button, a, input')) return;
      if (window.getSelection()?.toString()) return;
      window.setTimeout(() => { if (!input.disabled) input.focus({ preventScroll: true }); }, 0);
    });

    updatePrompt();
    window.setTimeout(() => { if (!state.destroyed) input.focus({ preventScroll: true }); }, 100);

    return {
      destroy() {
        state.destroyed = true;
      },
    };
  },
};

export default terminalApp;
