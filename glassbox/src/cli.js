import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { investigate, listCases, getCase, getCasePaths } from './engine.js';
import { renderMarkdown } from './report.js';
import { VERSION, truncate } from './util.js';

const BIN_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function colorEnabled(stream) {
  return Boolean(stream.isTTY) && !process.env.NO_COLOR;
}
function makeColors(stream) {
  const on = colorEnabled(stream);
  return {
    bold: (s) => (on ? `\x1b[1m${s}\x1b[0m` : s),
    dim: (s) => (on ? `\x1b[2m${s}\x1b[0m` : s),
    cyan: (s) => (on ? `\x1b[36m${s}\x1b[0m` : s),
    green: (s) => (on ? `\x1b[32m${s}\x1b[0m` : s),
    yellow: (s) => (on ? `\x1b[33m${s}\x1b[0m` : s),
    red: (s) => (on ? `\x1b[31m${s}\x1b[0m` : s),
    magenta: (s) => (on ? `\x1b[35m${s}\x1b[0m` : s),
  };
}

const HELP = `Glassbox ${VERSION} — local app reverse-engineering workbench

Usage:
  glassbox investigate <target> "<question>" [options]
  glassbox probe <url> "<question>" [options]
  glassbox cases list [--json] [--limit N] [--target text] [--feature key]
  glassbox cases show <case-id> [--json | --markdown]
  glassbox cases open <case-id>
  glassbox setup [--yes] [--dry-run] [--no-browser] [--no-path] [--no-mcp]
  glassbox doctor [--json]
  glassbox mcp                 Start the MCP server on stdio (for AI agents)
  glassbox mcp-config          Print a copy-paste MCP client configuration
  glassbox --help | --version

Investigate options:
  --url <url>          Also probe a running web app or dev server in headless Chromium
  --depth <level>      quick | standard | deep (default: standard)
  --query <text>       Text typed into a detected search-like control during probing (default: test)
  --no-browser         Skip the runtime browser probe; static analysis only
  --launch             Best-effort launch of an unpacked Electron app (explicit opt-in)
  --json               Print the complete case JSON to stdout (progress is silent)

What gets inspected:
  Directories         JavaScript/TypeScript/HTML apps, Electron source, dist/build bundles
  .asar archives      Electron app payloads, read in place (never extracted to disk)
  Native binaries     ELF, Mach-O, and PE: strings, symbols, and disassembly anchors (static only)
  URLs                Live page behavior via a headless browser, with screenshots and network clues

Examples:
  glassbox investigate ./my-app "How does search work in this app?"
  glassbox investigate ./my-app "How does login work?" --url http://localhost:5173
  glassbox investigate ./resources/app.asar "How does file upload work?" --no-browser
  glassbox investigate ./bin/tool "How does search work?" --depth deep
  glassbox probe http://localhost:3000 "How does search work?" --query reports
  glassbox cases open 2026-12-22-142530-search-how-does-search-work-a1b2

Setup:
  glassbox setup       Guided, consent-based check and local setup (safe to rerun)
  glassbox doctor      Show detected tools, browser status, MCP config, and setup history

Cases are stored under ~/.glassbox/cases (override with GLASSBOX_HOME).
Glassbox runs locally. It sends no telemetry and never executes native binaries.
`;

function usageError(message, code = 1) {
  const err = new Error(message);
  err.isUsage = true;
  err.exitCode = code;
  return err;
}

function takeValue(args, i, flag) {
  if (i + 1 >= args.length) throw usageError(`${flag} needs a value.`);
  return args[i + 1];
}

function confColor(colors, level) {
  if (level === 'high') return colors.green(level.toUpperCase());
  if (level === 'medium') return colors.yellow(level.toUpperCase());
  return colors.red(level.toUpperCase());
}

function printInvestigation(c, colors) {
  const out = (s = '') => process.stdout.write(s + '\n');
  out('');
  out(`${colors.bold('Glassbox')} ${colors.dim('·')} ${colors.cyan('Case ' + c.id)}`);
  out(`${colors.dim('Target:')} ${c.target.name} (${c.target.type})  ${colors.dim('·')}  ${colors.dim('Confidence:')} ${confColor(colors, c.confidence.level)}`);
  out(`${colors.dim('Question:')} ${c.question}`);
  out('');
  out(colors.bold('Summary'));
  out(c.summary);
  out('');
  out(colors.bold('How it works'));
  for (const step of c.flow) {
    out(`  ${step.order}. ${colors.bold(step.title)}${step.evidenceIds?.length ? colors.dim(`  [${step.evidenceIds.join(', ')}]`) : ''}`);
    out(`     ${step.detail}`);
  }
  out('');
  out(colors.bold('Key evidence'));
  for (const e of c.evidence.slice(0, 6)) {
    out(`  ${colors.magenta(e.id.padEnd(3))} ${colors.cyan('[' + e.kind + ']')} ${e.title}`);
    out(`      ${colors.dim(e.source + (e.location ? ' — ' + e.location : ''))}`);
  }
  if (c.evidence.length > 6) out(colors.dim(`  … ${c.evidence.length - 6} more item(s) in the full report.`));
  out('');
  out(colors.bold('Runtime'));
  if (c.behavior.ran) {
    for (const o of c.behavior.observations) out(`  • ${o.detail}`);
    if (c.behavior.screenshots?.length) out(colors.dim(`  Screenshots: ${c.behavior.screenshots.map((s) => s.file).join(', ')}`));
  } else {
    out(`  ${colors.dim(c.behavior.reason || 'Not run.')}`);
  }
  if (c.confidence.reasons?.length) {
    out('');
    out(colors.bold(`Why ${c.confidence.level} confidence`));
    for (const r of c.confidence.reasons) out(`  • ${r}`);
  }
  if (c.limitations?.length) {
    out('');
    out(colors.bold('Limits'));
    for (const l of c.limitations.slice(0, 5)) out(`  • ${truncate(l, 240)}`);
    if (c.limitations.length > 5) out(colors.dim(`  … ${c.limitations.length - 5} more in the full report.`));
  }
  out('');
  out(colors.bold('Recreation guide'));
  out(`  ${c.recreation.title} — ${c.recreation.steps.length} steps, ${c.recreation.files.length} starter file(s).`);
  out('');
  out(colors.bold('Files written'));
  out(`  Report (Markdown)  ${c.reportPaths.markdown}`);
  out(`  Report (HTML)      ${c.reportPaths.html}`);
  out(`  Recreation guide   ${c.reportPaths.recreation}`);
  out(`  Case JSON          ${c.reportPaths.json}`);
  out('');
  out(colors.dim(`Open the report:  glassbox cases open ${c.id}`));
  if (!c.behavior.ran) out(colors.dim(`Inspect runtime:  glassbox investigate ${JSON.stringify(c.target.input)} ${JSON.stringify(c.question)} --url <app-url>`));
  out('');
}

async function runInvestigate(args, { probeMode = false } = {}) {
  const opts = {
    target: undefined, url: undefined, question: undefined, depth: 'standard', query: undefined,
    browser: true, launch: false, json: false,
  };
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--help' || a === '-h') { process.stdout.write(HELP); return 0; }
    if (a === '--json') { opts.json = true; continue; }
    if (a === '--no-browser') { opts.browser = false; continue; }
    if (a === '--launch') { opts.launch = true; continue; }
    if (a === '--url') { opts.url = takeValue(args, i, '--url'); i++; continue; }
    if (a === '--depth') { opts.depth = takeValue(args, i, '--depth'); i++; continue; }
    if (a === '--query') { opts.query = takeValue(args, i, '--query'); i++; continue; }
    if (a === '--target') { opts.target = takeValue(args, i, '--target'); i++; continue; }
    if (a === '--') { positional.push(...args.slice(i + 1)); break; }
    if (a.startsWith('-') && a !== '-') throw usageError(`Unknown option: ${a}. Run "glassbox --help" for usage.`);
    positional.push(a);
  }
  if (!['quick', 'standard', 'deep'].includes(opts.depth)) throw usageError(`Invalid --depth "${opts.depth}". Use quick, standard, or deep.`);

  if (probeMode) {
    if (positional.length < 2) throw usageError('Usage: glassbox probe <url> "<question>" [--query text] [--depth quick|standard|deep] [--json] [--no-browser]');
    opts.url = positional[0];
    opts.target = positional[0];
    opts.question = positional.slice(1).join(' ');
  } else {
    if (opts.url) {
      if (positional.length >= 2) { opts.target = opts.target || positional[0]; opts.question = positional.slice(1).join(' '); }
      else if (positional.length === 1) { opts.question = positional[0]; }
    } else if (positional.length >= 2) {
      opts.target = opts.target || positional[0];
      opts.question = positional.slice(1).join(' ');
    } else if (positional.length === 1 && opts.target) {
      opts.question = positional[0];
    } else if (positional.length === 1) {
      throw usageError('Missing a target or question. Usage: glassbox investigate <target> "<question>" — or use --url <url> "<question>".');
    }
    if (!opts.target && !opts.url) throw usageError('Usage: glassbox investigate <target> "<question>" [--url <url>] [options]');
    if (!opts.question) throw usageError('Missing the question. Put it in quotes, for example: "How does search work in this app?"');
  }

  const dimErr = colorEnabled(process.stderr) ? (s) => `\x1b[2m${s}\x1b[0m` : (s) => s;
  const progress = opts.json ? null : ({ stage, message }) => {
    if (!message) return;
    if (stage === 'done') return;
    process.stderr.write(dimErr(`  ${stage.padEnd(8)} ${message}`) + '\n');
  };
  const result = await investigate({
    target: opts.target, url: opts.url, question: opts.question, depth: opts.depth, query: opts.query,
    browser: opts.browser, launch: opts.launch, onProgress: progress || undefined,
  });
  if (opts.json) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    printInvestigation(result, makeColors(process.stdout));
    if (opts.browser === false) process.stderr.write('  note     Browser probe was skipped because --no-browser was used.\n');
  }
  return 0;
}

async function runCases(args) {
  const colors = makeColors(process.stdout);
  const sub = args[0];
  if (!sub || sub === '--help' || sub === '-h') {
    process.stdout.write('Usage:\n  glassbox cases list [--json] [--limit N] [--target text] [--feature key]\n  glassbox cases show <case-id> [--json | --markdown]\n  glassbox cases open <case-id>\n');
    return sub ? 0 : 1;
  }
  const rest = args.slice(1);
  if (sub === 'list') {
    let json = false; let limit = 20; let target; let feature;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a === '--json') json = true;
      else if (a === '--limit') { limit = Number(takeValue(rest, i, '--limit')); i++; }
      else if (a === '--target') { target = takeValue(rest, i, '--target'); i++; }
      else if (a === '--feature') { feature = takeValue(rest, i, '--feature'); i++; }
      else if (a === '--help' || a === '-h') { process.stdout.write('Usage: glassbox cases list [--json] [--limit N] [--target text] [--feature key]\n'); return 0; }
      else throw usageError(`Unknown option: ${a}`);
    }
    const items = listCases({ limit, target, feature });
    if (json) { process.stdout.write(JSON.stringify(items, null, 2) + '\n'); return 0; }
    if (items.length === 0) {
      process.stdout.write('No investigations saved yet.\nRun: glassbox investigate <target> "<question>"\n');
      return 0;
    }
    process.stdout.write(`${colors.bold('Saved investigations')} ${colors.dim('(' + items.length + ' shown)')}\n\n`);
    for (const s of items) {
      process.stdout.write(`${colors.cyan(s.id)}\n`);
      process.stdout.write(`  ${confColor(colors, s.confidence)}  ${colors.dim(s.featureLabel || s.feature)}  ${colors.dim('·')}  ${s.targetName} (${s.targetType})  ${colors.dim('·')}  ${s.evidenceCount} evidence\n`);
      process.stdout.write(`  ${colors.dim(s.question)}\n`);
      process.stdout.write(`  ${colors.dim(s.summary.length > 180 ? s.summary.slice(0, 179) + '…' : s.summary)}\n\n`);
    }
    process.stdout.write(colors.dim('Show one:  glassbox cases show <id> --markdown\nOpen HTML:  glassbox cases open <id>\n'));
    return 0;
  }
  if (sub === 'show') {
    let json = false; let markdown = false; let id;
    for (const a of rest) {
      if (a === '--json') json = true;
      else if (a === '--markdown') markdown = true;
      else if (a === '--help' || a === '-h') { process.stdout.write('Usage: glassbox cases show <case-id> [--json | --markdown]\n'); return 0; }
      else if (a.startsWith('-')) throw usageError(`Unknown option: ${a}`);
      else if (!id) id = a;
      else throw usageError(`Unexpected argument: ${a}`);
    }
    if (!id) throw usageError('Usage: glassbox cases show <case-id> [--json | --markdown]');
    const c = getCase(id);
    if (json) { process.stdout.write(JSON.stringify(c, null, 2) + '\n'); return 0; }
    if (markdown) {
      const paths = getCasePaths(c.id);
      const text = fs.existsSync(paths.markdown) ? fs.readFileSync(paths.markdown, 'utf8') : renderMarkdown(c);
      process.stdout.write(text.endsWith('\n') ? text : text + '\n');
      return 0;
    }
    const out = (s = '') => process.stdout.write(s + '\n');
    out(`${colors.bold(c.id)}`);
    out(`${colors.dim('Question:')} ${c.question}`);
    out(`${colors.dim('Target:')} ${c.target.name} (${c.target.type}) — ${c.target.input}`);
    out(`${colors.dim('Created:')} ${c.createdAt}  ${colors.dim('·')}  ${colors.dim('Confidence:')} ${confColor(colors, c.confidence.level)}`);
    out('');
    out(colors.bold('Summary')); out(c.summary); out('');
    out(colors.bold('Flow'));
    for (const s of c.flow) out(`  ${s.order}. ${s.title}${s.evidenceIds?.length ? colors.dim(' [' + s.evidenceIds.join(', ') + ']') : ''}\n     ${s.detail}`);
    out('');
    out(colors.bold('Evidence'));
    for (const e of c.evidence) out(`  ${colors.magenta(e.id.padEnd(3))} ${colors.cyan('[' + e.kind + ']')} ${e.title} ${colors.dim('— ' + e.source + (e.location ? ' — ' + e.location : ''))}`);
    out('');
    out(colors.bold('Paths'));
    const paths = getCasePaths(c.id);
    out(`  ${paths.markdown}`); out(`  ${paths.html}`); out(`  ${paths.recreation}`); out(`  ${paths.json}`);
    return 0;
  }
  if (sub === 'open') {
    const id = rest.find((a) => !a.startsWith('-'));
    if (!id) throw usageError('Usage: glassbox cases open <case-id>');
    const c = getCase(id);
    const paths = getCasePaths(c.id);
    if (!fs.existsSync(paths.html)) throw new Error(`No HTML report found at ${paths.html}`);
    process.stdout.write(`HTML report: ${paths.html}\n`);
    let cmd; let cmdArgs;
    if (process.platform === 'darwin') { cmd = 'open'; cmdArgs = [paths.html]; }
    else if (process.platform === 'win32') { cmd = 'cmd'; cmdArgs = ['/c', 'start', '', paths.html]; }
    else { cmd = 'xdg-open'; cmdArgs = [paths.html]; }
    try {
      const child = spawn(cmd, cmdArgs, { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {
        process.stderr.write('Could not start a browser automatically. Open the HTML file above manually.\n');
      });
      child.unref();
      process.stdout.write('Asked the system to open it in your default browser. If nothing opens, open the file manually.\n');
    } catch {
      process.stderr.write('Could not start a browser automatically. Open the HTML file above manually.\n');
    }
    return 0;
  }
  throw usageError(`Unknown cases command: ${sub}. Use list, show, or open.`);
}

async function importSibling(moduleName) {
  try {
    return await import(`./${moduleName}`);
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && String(err.message).includes(moduleName)) {
      throw new Error(`The "${moduleName.replace('.js', '')}" command module is not installed in this checkout (src/${moduleName} is missing).`);
    }
    throw err;
  }
}

async function runSetupCommand(args) {
  const opts = { yes: false, dryRun: false, noBrowser: false, noPath: false, noMcp: false };
  for (const a of args) {
    if (a === '--yes' || a === '-y') opts.yes = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--no-browser') opts.noBrowser = true;
    else if (a === '--no-path') opts.noPath = true;
    else if (a === '--no-mcp') opts.noMcp = true;
    else if (a === '--help' || a === '-h') {
      process.stdout.write('Usage: glassbox setup [--yes] [--dry-run] [--no-browser] [--no-path] [--no-mcp]\n\nChecks what is available, then asks before each change. Safe to rerun. --dry-run shows the plan without changing anything.\n');
      return 0;
    } else throw usageError(`Unknown setup option: ${a}`);
  }
  const mod = await importSibling('setup.js');
  if (typeof mod.runSetup !== 'function') throw new Error('src/setup.js does not export runSetup().');
  const result = await mod.runSetup(opts);
  if (result && typeof result === 'object' && Number.isInteger(result.exitCode) && result.exitCode !== 0) return result.exitCode;
  return 0;
}

async function runDoctorCommand(args) {
  let json = false;
  for (const a of args) {
    if (a === '--json') json = true;
    else if (a === '--help' || a === '-h') { process.stdout.write('Usage: glassbox doctor [--json]\n\nShows local capabilities, MCP registration state, and recent setup runs. Makes no changes.\n'); return 0; }
    else throw usageError(`Unknown doctor option: ${a}`);
  }
  const mod = await importSibling('setup.js');
  if (typeof mod.runDoctor !== 'function') throw new Error('src/setup.js does not export runDoctor().');
  // setup.js owns the doctor output format (human and --json); it makes no changes.
  await mod.runDoctor({ json });
  return 0;
}

async function runMcpConfig(args) {
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write('Usage: glassbox mcp-config\n\nPrints a copy-paste MCP client configuration for Glassbox.\n');
    return 0;
  }
  const mod = await importSibling('setup.js');
  if (typeof mod.getMcpConfigText === 'function') {
    const text = await mod.getMcpConfigText();
    process.stdout.write(typeof text === 'string' ? (text.endsWith('\n') ? text : text + '\n') : JSON.stringify(text, null, 2) + '\n');
    return 0;
  }
  if (typeof mod.getMcpConfig === 'function') {
    process.stdout.write(JSON.stringify(await mod.getMcpConfig(), null, 2) + '\n');
    return 0;
  }
  throw new Error('src/setup.js does not export getMcpConfigText() or getMcpConfig().');
}

/**
 * CLI entry point. Returns a process exit code; throws only for unexpected errors.
 * @param {string[]} argv
 */
export async function runCli(argv) {
  const args = [...argv];
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
    process.stdout.write(HELP);
    return 0;
  }
  if (args[0] === '--version' || args[0] === '-v' || args[0] === 'version') {
    process.stdout.write(VERSION + '\n');
    return 0;
  }
  const command = args[0];
  const rest = args.slice(1);
  switch (command) {
    case 'investigate':
      return runInvestigate(rest);
    case 'probe':
      return runInvestigate(rest, { probeMode: true });
    case 'cases':
      return runCases(rest);
    case 'setup':
      return runSetupCommand(rest);
    case 'doctor':
      return runDoctorCommand(rest);
    case 'mcp': {
      const mod = await importSibling('mcp.js');
      if (typeof mod.startMcpServer !== 'function') throw new Error('src/mcp.js does not export startMcpServer().');
      await mod.startMcpServer();
      return 0;
    }
    case 'mcp-config':
      return runMcpConfig(rest);
    default:
      throw usageError(`Unknown command: ${command}. Run "glassbox --help" for usage.`);
  }
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const code = await runCli(argv);
    process.exitCode = code ?? 0;
  } catch (err) {
    if (err?.isUsage) {
      process.stderr.write(`Error: ${err.message}\n`);
      process.exitCode = err.exitCode || 1;
      return;
    }
    process.stderr.write(`Error: ${err?.message || err}\n`);
    if (process.env.GLASSBOX_DEBUG) process.stderr.write(`${err?.stack || ''}\n`);
    process.exitCode = 1;
  }
}

export { HELP };
