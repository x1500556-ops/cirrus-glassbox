// Glassbox MCP server (stdio).
// stdout is reserved for JSON-RPC frames: never console.log in this file.

import fs from 'node:fs';
import path from 'node:path';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  getDataDir,
  getCase,
  getCasePaths,
  investigate,
  listCases,
} from './engine.js';
import { getSetupStatus, getMcpConfigText } from './setup.js';

const SERVER_NAME = 'glassbox';
const SERVER_VERSION = '0.1.0';

// ---------- small formatting helpers ----------

function textResult(text, structuredContent) {
  const result = { content: [{ type: 'text', text: String(text) }] };
  if (structuredContent !== undefined) result.structuredContent = structuredContent;
  return result;
}

function errorResult(err) {
  const message = err && err.message ? err.message : String(err);
  return { isError: true, content: [{ type: 'text', text: `Glassbox error: ${message}` }] };
}

function truncate(value, max = 500) {
  const s = String(value ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function confidenceLevel(c) {
  if (!c) return 'unknown';
  if (typeof c === 'string') return c;
  return c.confidence?.level || c.level || 'unknown';
}

function featureLabel(c) {
  return c?.feature?.label || c?.feature?.key || c?.feature || 'feature';
}

function targetName(c) {
  return c?.target?.name || c?.target?.input || c?.target?.resolved || 'unknown target';
}

function targetType(c) {
  return c?.target?.type || 'unknown';
}

function summaryText(c) {
  return c?.summary || 'No summary was generated.';
}

function formatCaseMarkdown(c) {
  const lines = [];
  lines.push(`# Case ${c.id}`);
  lines.push('');
  lines.push(`**Question:** ${c.question}`);
  lines.push(`**Target:** \`${targetName(c)}\` (${targetType(c)})`);
  lines.push(`**Confidence:** ${confidenceLevel(c)}`);
  if (c.createdAt) lines.push(`**Created:** ${c.createdAt}`);
  lines.push('');
  lines.push('## Summary');
  lines.push('');
  lines.push(summaryText(c));
  lines.push('');

  if (Array.isArray(c.flow) && c.flow.length) {
    lines.push('## How it works');
    lines.push('');
    for (const step of c.flow) {
      const refs = Array.isArray(step.evidenceIds) && step.evidenceIds.length
        ? ` _(evidence: ${step.evidenceIds.join(', ')})_`
        : '';
      lines.push(`${step.order || lines.length}. **${step.title || 'Step'}** — ${step.detail || ''}${refs}`);
    }
    lines.push('');
  }

  const evidence = Array.isArray(c.evidence) ? c.evidence : [];
  lines.push(`## Evidence (${evidence.length})`);
  lines.push('');
  if (!evidence.length) {
    lines.push('_No evidence matched the feature keywords._');
    lines.push('');
  }
  for (const e of evidence) {
    lines.push(`### ${e.id} · ${e.title || e.kind || 'Evidence'}`);
    lines.push('');
    if (e.kind) lines.push(`- **Kind:** ${e.kind}`);
    if (e.source) lines.push(`- **Source:** \`${e.source}\`${e.location ? ` (${e.location})` : ''}`);
    if (e.explanation) lines.push(`- **Why it matters:** ${e.explanation}`);
    if (e.score !== undefined) lines.push(`- **Rank score:** ${e.score}`);
    lines.push('');
    if (e.snippet) {
      const fence = /```/.test(e.snippet) ? '~~~~' : '```';
      lines.push(`${fence}`);
      lines.push(truncate(e.snippet, 2500));
      lines.push(fence);
      lines.push('');
    }
  }

  if (c.behavior) {
    lines.push('## Runtime observations');
    lines.push('');
    if (c.behavior.ran) {
      lines.push(`Probed: ${c.behavior.url || 'running app'}`);
      for (const o of c.behavior.observations || []) {
        lines.push(`- **${o.step || 'Step'}:** ${o.detail || ''}`);
      }
      if (Array.isArray(c.behavior.network) && c.behavior.network.length) {
        lines.push('');
        lines.push('Network requests observed:');
        for (const n of c.behavior.network.slice(0, 12)) {
          lines.push(`- \`${n.method || 'GET'} ${truncate(n.url, 160)}\` → ${n.status ?? '?'}`);
        }
      }
    } else {
      lines.push(`Not run${c.behavior.reason ? `: ${c.behavior.reason}` : '.'}`);
    }
    lines.push('');
  }

  if (Array.isArray(c.limitations) && c.limitations.length) {
    lines.push('## Limitations');
    lines.push('');
    for (const l of c.limitations) lines.push(`- ${l}`);
    lines.push('');
  }
  if (Array.isArray(c.warnings) && c.warnings.length) {
    lines.push('## Warnings');
    lines.push('');
    for (const w of c.warnings) lines.push(`- ${w}`);
    lines.push('');
  }
  if (c.reportPaths) {
    lines.push('## Files');
    lines.push('');
    lines.push(`- Report (HTML): \`${c.reportPaths.html}\``);
    lines.push(`- Report (Markdown): \`${c.reportPaths.markdown}\``);
    lines.push(`- Recreation guide: \`${c.reportPaths.recreation}\``);
    lines.push(`- Full case data: \`${c.reportPaths.json}\``);
    lines.push('');
  }
  return lines.join('\n');
}

function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function getPathsSafe(caseId) {
  try {
    return { paths: getCasePaths(caseId, { dataDir: getDataDir() }), error: null };
  } catch (err) {
    return { paths: null, error: err };
  }
}

function caseResourceLinks(c) {
  return {
    reportHtml: c.reportPaths?.html || null,
    reportMarkdown: c.reportPaths?.markdown || null,
    recreation: c.reportPaths?.recreation || null,
    caseJson: c.reportPaths?.json || null,
  };
}

// ---------- server ----------

export function createMcpServer() {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });

  // 1. investigate_feature -------------------------------------------------
  server.registerTool(
    'investigate_feature',
    {
      title: 'Investigate how a feature works',
      description:
        'Reverse engineer how a feature works in an app and explain it in plain English with evidence. ' +
        'Give a `target` (a local folder with JavaScript/Electron source, an unpacked Electron app, an .asar archive, or a native executable) ' +
        'for static inspection, and/or a `url` of a running web app for a live browser probe with screenshots. ' +
        'Both can be combined (for example an Electron checkout plus its dev-server URL). ' +
        'Writes an organized case (case.json, report.md, report.html, recreation.md, evidence/) under the local Glassbox data folder and ' +
        'returns the case ID, a summary, the step-by-step flow, evidence references, screenshots, limits, and the recreation guide path. ' +
        'Call list_capabilities first if you are unsure whether the browser probe is available. ' +
        'Native binaries are inspected statically and never executed; a browser probe visits only the URL you pass. ' +
        'Typical question: "How does search work in this app?"',
      inputSchema: z.object({
        target: z.string().min(1).optional().describe('Local path to inspect: app/source folder, .asar archive, JS bundle, or native binary.'),
        url: z.string().min(1).optional().describe('URL of a running web app (e.g. http://localhost:3000) for a live behavior probe and screenshots.'),
        question: z.string().min(3).describe('Plain-English question, e.g. "How does search work in this app?"'),
        depth: z.enum(['quick', 'standard', 'deep']).optional().describe('Inspection depth. Default: standard. Use deep for large codebases.'),
        query: z.string().max(200).optional().describe('Safe test text to type into the discovered feature control during a browser probe. Default: "test".'),
        launch: z.boolean().optional().describe('Best-effort Electron launch via Playwright when a target app is supplied. Explicit opt-in; may need a display and Electron installed in the target.'),
      }),
      annotations: { title: 'Investigate feature', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ target, url, question, depth, query, launch }) => {
      try {
        if (!target && !url) {
          return errorResult('Provide a local `target` path, a `url` of a running app, or both.');
        }
        const options = { question };
        if (target) options.target = target;
        if (url) options.url = url;
        if (depth) options.depth = depth;
        if (query !== undefined) options.query = query;
        if (launch !== undefined) options.launch = launch;

        const c = await investigate(options);
        const evidence = Array.isArray(c.evidence) ? c.evidence : [];
        const screenshots = c.behavior?.screenshots || [];
        const lines = [];
        lines.push(`# Investigation complete`);
        lines.push('');
        lines.push(`**Case ID:** \`${c.id}\``);
        lines.push(`**Target:** ${targetName(c)} (${targetType(c)})`);
        lines.push(`**Confidence:** ${confidenceLevel(c)}`);
        lines.push(`**Evidence items:** ${evidence.length}`);
        lines.push('');
        lines.push('## Summary');
        lines.push('');
        lines.push(summaryText(c));
        lines.push('');
        if (Array.isArray(c.flow) && c.flow.length) {
          lines.push('## How it works');
          for (const step of c.flow) {
            const refs = Array.isArray(step.evidenceIds) && step.evidenceIds.length ? ` [${step.evidenceIds.join(', ')}]` : '';
            lines.push(`${step.order || ''}. **${step.title || 'Step'}**: ${step.detail || ''}${refs}`);
          }
          lines.push('');
        }
        lines.push('## Evidence');
        for (const e of evidence) {
          lines.push(`- **${e.id}** (${e.kind || 'evidence'}) ${e.title || ''} — ${e.source || 'n/a'}${e.location ? `, ${e.location}` : ''}`);
          if (e.explanation) lines.push(`  - ${truncate(e.explanation, 300)}`);
        }
        if (!evidence.length) lines.push('- No direct evidence matched. See limitations below and try a more specific question or deeper mode.');
        lines.push('');
        if (screenshots.length) {
          lines.push('## Screenshots');
          for (const s of screenshots) lines.push(`- ${s.caption || s.step || 'Screenshot'} — \`${s.file}\``);
          lines.push('');
        }
        if (c.behavior?.ran) {
          lines.push('## Runtime observations');
          for (const o of c.behavior.observations || []) lines.push(`- **${o.step || 'Step'}**: ${o.detail || ''}`);
          lines.push('');
        } else if (c.behavior?.reason) {
          lines.push(`Runtime probe not run: ${c.behavior.reason}`);
          lines.push('');
        }
        if (Array.isArray(c.limitations) && c.limitations.length) {
          lines.push('## Limits to keep in mind');
          for (const l of c.limitations.slice(0, 8)) lines.push(`- ${l}`);
          lines.push('');
        }
        lines.push('## Next');
        lines.push(`- Read the full report: get_investigation({ caseId: "${c.id}", format: "markdown" })`);
        lines.push(`- Get the clean-room build plan: get_recreation_guide({ caseId: "${c.id}" })`);
        if (evidence.length) lines.push(`- Inspect a source excerpt or screenshot: get_evidence({ caseId: "${c.id}", evidenceId: "${evidence[0].id}" })`);
        lines.push('- Open the HTML report on this machine: `glassbox cases open ' + c.id + '`');

        const structured = {
          caseId: c.id,
          target: { name: targetName(c), type: targetType(c) },
          feature: featureLabel(c),
          confidence: confidenceLevel(c),
          evidenceCount: evidence.length,
          screenshots: screenshots.map((s) => ({ file: s.file, caption: s.caption || s.step || '' })),
          behaviorRan: Boolean(c.behavior?.ran),
          summary: summaryText(c),
          reportPaths: caseResourceLinks(c),
          limitations: c.limitations || [],
        };
        return textResult(lines.join('\n'), structured);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 2. list_investigations ------------------------------------------------
  server.registerTool(
    'list_investigations',
    {
      title: 'List saved investigations',
      description:
        'List saved Glassbox cases, newest first. Use this to find earlier investigations before starting a new one. ' +
        'Optional filters: limit (default 20), target substring (matches target name or input), and feature substring (matches the feature label).',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(100).optional().describe('Maximum cases to return (default 20).'),
        target: z.string().optional().describe('Only cases whose target name or input contains this text (case-insensitive).'),
        feature: z.string().optional().describe('Only cases whose extracted feature label contains this text (case-insensitive).'),
      }),
      annotations: { title: 'List investigations', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ limit, target, feature }) => {
      try {
        const cases = listCases({ dataDir: getDataDir(), limit: limit || 20, target, feature });
        if (!cases.length) {
          return textResult('No saved investigations match. Run investigate_feature to create one.', { count: 0, cases: [] });
        }
        const rows = cases.map((c) => ({
          id: c.id,
          createdAt: c.createdAt,
          question: c.question,
          feature: typeof c.feature === 'string' ? c.feature : c.feature?.label || c.feature?.key || '',
          target: c.targetName || c.target?.name || '',
          targetType: c.targetType || c.target?.type || '',
          confidence: typeof c.confidence === 'string' ? c.confidence : c.confidence?.level || 'unknown',
          evidenceCount: c.evidenceCount ?? 0,
          summary: c.summary || '',
        }));
        const lines = [`# Saved investigations (${rows.length})`, ''];
        for (const r of rows) {
          lines.push(`- **${r.id}** — ${r.question || r.feature}`);
          lines.push(`  - Target: ${r.target || 'n/a'} (${r.targetType || 'unknown'}) · Confidence: ${r.confidence} · Evidence: ${r.evidenceCount} · ${r.createdAt || ''}`);
          if (r.summary) lines.push(`  - ${truncate(r.summary, 260)}`);
        }
        lines.push('');
        lines.push('Use get_investigation({ caseId }) to read a full report, or get_recreation_guide({ caseId }) for its build plan.');
        return textResult(lines.join('\n'), { count: rows.length, cases: rows });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 3. get_investigation --------------------------------------------------
  server.registerTool(
    'get_investigation',
    {
      title: 'Read a saved investigation',
      description:
        'Return a saved Glassbox investigation by case ID. Format "markdown" (default) returns the readable report with summary, flow, evidence, and limits. ' +
        'Format "json" returns the full case object (all evidence snippets, runtime observations, recreation data). ' +
        'Use list_investigations to discover IDs.',
      inputSchema: z.object({
        caseId: z.string().min(1).describe('Case ID from investigate_feature or list_investigations.'),
        format: z.enum(['markdown', 'json']).optional().describe('Report format. Default: markdown.'),
      }),
      annotations: { title: 'Get investigation', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ caseId, format }) => {
      try {
        const c = getCase(caseId, { dataDir: getDataDir() });
        if (format === 'json') {
          return textResult(JSON.stringify(c, null, 2), {
            caseId: c.id,
            format: 'json',
            reportPaths: caseResourceLinks(c),
          });
        }
        const { paths } = getPathsSafe(caseId);
        const markdown = (paths && readIfExists(paths.markdown)) || formatCaseMarkdown(c);
        return textResult(markdown, {
          caseId: c.id,
          format: 'markdown',
          question: c.question,
          target: { name: targetName(c), type: targetType(c) },
          confidence: confidenceLevel(c),
          evidenceCount: (c.evidence || []).length,
          screenshots: c.behavior?.screenshots || [],
          reportPaths: caseResourceLinks(c),
        });
      } catch (err) {
        return errorResult(`Could not read case "${caseId}". ${err.message || err}`);
      }
    },
  );

  // 4. get_recreation_guide ------------------------------------------------
  server.registerTool(
    'get_recreation_guide',
    {
      title: 'Get clean-room recreation guide',
      description:
        'Return the clean-room build plan for a saved investigation: architecture, step-by-step implementation, starter code in JavaScript, and a test checklist ' +
        'for building a similar feature in your own project. This is a fresh design based on the evidence, not copied source. ' +
        'Use get_investigation first to confirm the case and evidence.',
      inputSchema: z.object({
        caseId: z.string().min(1).describe('Case ID from investigate_feature or list_investigations.'),
      }),
      annotations: { title: 'Recreation guide', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ caseId }) => {
      try {
        const c = getCase(caseId, { dataDir: getDataDir() });
        const { paths } = getPathsSafe(caseId);
        let guide = paths ? readIfExists(paths.recreation) : null;
        if (!guide) {
          const r = c.recreation || {};
          guide = [
            `# Recreating: ${r.title || featureLabel(c)}`,
            '',
            r.overview || 'No recreation guide was generated. Start from the flow and evidence in the investigation report.',
            '',
            ...(r.steps || []).map((s, i) => `${i + 1}. **${s.title || 'Step'}** — ${s.detail || ''}${s.code ? `\n\n\`\`\`js\n${s.code}\n\`\`\`` : ''}`),
            '',
            ...(Array.isArray(r.checklist) && r.checklist.length ? ['## Checklist', ...r.checklist.map((x) => `- [ ] ${x}`)] : []),
          ].join('\n');
        }
        const structured = {
          caseId: c.id,
          feature: featureLabel(c),
          path: paths?.recreation || c.reportPaths?.recreation || null,
          markdown: guide,
        };
        return textResult(guide, structured);
      } catch (err) {
        return errorResult(`Could not build a recreation guide for "${caseId}". ${err.message || err}`);
      }
    },
  );

  // 5. get_evidence -------------------------------------------------------
  server.registerTool(
    'get_evidence',
    {
      title: 'Get one piece of evidence',
      description:
        'Return the full evidence item for a case: source file, line or offset, snippet, plain-English explanation, and structured metadata. ' +
        'For screenshot evidence, the PNG is returned as an image content block as well as its local path ' +
        '(set includeImage to false to skip the image bytes). Use evidence IDs shown in get_investigation (E1, E2, ...).',
      inputSchema: z.object({
        caseId: z.string().min(1).describe('Case ID.'),
        evidenceId: z.string().min(1).describe('Evidence ID inside the case, e.g. "E1".'),
        includeImage: z.boolean().optional().describe('For screenshot evidence, include the PNG image content. Default: true.'),
      }),
      annotations: { title: 'Get evidence item', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ caseId, evidenceId, includeImage }) => {
      try {
        const c = getCase(caseId, { dataDir: getDataDir() });
        const evidence = Array.isArray(c.evidence) ? c.evidence : [];
        const wanted = String(evidenceId).trim().toUpperCase();
        const item = evidence.find((e) => String(e.id).toUpperCase() === wanted);
        if (!item) {
          const ids = evidence.map((e) => e.id).join(', ') || '(none)';
          return errorResult(`Evidence "${evidenceId}" was not found in case "${caseId}". Available IDs: ${ids}.`);
        }
        const { paths } = getPathsSafe(caseId);
        const content = [];
        const lines = [];
        lines.push(`# ${item.id} · ${item.title || item.kind || 'Evidence'}`);
        lines.push('');
        lines.push(`- **Kind:** ${item.kind || 'unknown'}`);
        lines.push(`- **Source:** ${item.source || 'n/a'}${item.location ? ` (${item.location})` : ''}`);
        if (item.score !== undefined) lines.push(`- **Score:** ${item.score}`);
        lines.push(`- **Why it matters:** ${item.explanation || 'n/a'}`);
        lines.push('');
        if (item.snippet) {
          const fence = /```/.test(item.snippet) ? '~~~~' : '```';
          lines.push('## Snippet');
          lines.push(`${fence}`);
          lines.push(item.snippet);
          lines.push(fence);
          lines.push('');
        }
        if (item.meta && Object.keys(item.meta).length) {
          lines.push('## Metadata');
          lines.push('```json');
          lines.push(truncate(JSON.stringify(item.meta, null, 2), 4000));
          lines.push('```');
          lines.push('');
        }

        let filePath = null;
        let fileExists = false;
        let mimeType = null;
        let imageIncluded = false;
        if (item.file && paths) {
          const caseDir = paths.dir || path.dirname(paths.json);
          const resolved = path.resolve(caseDir, item.file);
          if (resolved === caseDir || resolved.startsWith(caseDir + path.sep)) {
            filePath = resolved;
            fileExists = fs.existsSync(resolved);
          } else {
            lines.push('_Evidence file path was outside the case folder and was not opened._');
          }
        }
        if (filePath && fileExists) {
          const ext = path.extname(filePath).toLowerCase();
          mimeType = ext === '.png' ? 'image/png'
            : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg'
              : ext === '.webp' ? 'image/webp'
                : ext === '.gif' ? 'image/gif'
                  : ext === '.json' ? 'application/json'
                    : ext === '.txt' || ext === '.md' ? 'text/plain'
                      : 'application/octet-stream';
          lines.push(`**Evidence file:** \`${filePath}\``);
          if (mimeType.startsWith('image/') && includeImage !== false) {
            try {
              const base64 = fs.readFileSync(filePath).toString('base64');
              content.push({ type: 'image', data: base64, mimeType });
              imageIncluded = true;
            } catch (err) {
              lines.push(`_Could not read the image: ${err.message}_`);
            }
          }
        } else if (item.file) {
          lines.push(`_Evidence file not found on disk: ${item.file}_`);
        }
        content.unshift({ type: 'text', text: lines.join('\n') });

        return {
          content,
          structuredContent: {
            caseId: c.id,
            evidence: {
              id: item.id,
              kind: item.kind || null,
              title: item.title || null,
              source: item.source || null,
              location: item.location || null,
              snippet: item.snippet || null,
              explanation: item.explanation || null,
              score: item.score ?? null,
              meta: item.meta || null,
            },
            filePath,
            fileExists,
            mimeType,
            imageIncluded,
          },
        };
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 6. list_capabilities --------------------------------------------------
  server.registerTool(
    'list_capabilities',
    {
      title: 'Check Glassbox capabilities and setup',
      description:
        'Describe what this local Glassbox install can do right now: static JavaScript/Electron/ASAR/native inspection, whether the Playwright Chromium behavior probe is ready, ' +
        'native helper tools found, MCP client registration, data folder, setup history, and saved case count. ' +
        'Read-only. Call this first when you are unsure which investigation inputs are usable.',
      inputSchema: z.object({}),
      annotations: { title: 'List capabilities', readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      try {
        const status = await getSetupStatus();
        const tools = status.tools || {};
        const browserReady = Boolean(status.browser?.packageInstalled && status.browser?.browserInstalled && status.browser?.launchOk !== false);
        const capabilities = {
          staticJavaScript: true,
          electron: true,
          asar: true,
          native: {
            strings: true,
            symbols: Boolean(tools.nm?.available),
            disassembly: Boolean(tools.objdump?.available || tools.otool?.available),
            executed: false,
          },
          behaviorProbe: browserReady,
          screenshots: browserReady,
          electronLaunch: 'best-effort with launch=true when Playwright and the target Electron install are available; requires a display',
          mcp: true,
        };
        const lines = [];
        lines.push('# Glassbox capabilities');
        lines.push('');
        lines.push(`- **Version:** ${status.version}`);
        lines.push(`- **Data folder:** \`${status.dataDir}\``);
        lines.push(`- **Saved investigations:** ${status.casesCount}`);
        lines.push(`- **Static JavaScript / TypeScript / Electron / ASAR inspection:** ready`);
        lines.push(`- **Native binary inspection:** static only, never executes the target (strings: built in; symbols via nm: ${tools.nm?.available ? 'available' : 'not found'}; disassembly: ${tools.objdump?.available || tools.otool?.available ? 'available' : 'not found'})`);
        lines.push(`- **Live behavior probe + screenshots:** ${browserReady ? `ready (Playwright Chromium ${status.browser?.version || ''})`.trim() : 'not ready'}`);
        if (!browserReady) {
          if (status.browser?.packageInstalled && status.browser?.browserInstalled && status.browser?.launchOk === false) {
            lines.push(`  - Chromium is downloaded but fails to start (${status.browser?.launchError || 'launch error'}). On Linux, missing system libraries are installed with \`npx playwright install-deps chromium\` (it uses sudo).`);
            lines.push('  - Static inspection and saved-case tools still work. A `url` probe will record a limitation instead of failing.');
          } else {
            lines.push(`  - ${status.browser?.packageInstalled ? 'Chromium is not downloaded. Run `glassbox setup` (or `npx playwright install chromium`).' : 'The "playwright" package is missing. Run `./setup.sh` or `npm ci --omit=dev` in the Glassbox folder.'}`);
            lines.push('  - Static inspection and saved-case tools still work. A `url` probe will record a limitation instead of failing.');
          }
        }
        lines.push('- **MCP tools:** investigate_feature, list_investigations, get_investigation, get_recreation_guide, get_evidence, list_capabilities');
        lines.push('');
        lines.push('## MCP clients');
        const clients = status.mcp?.clients || [];
        if (!clients.length) lines.push('- None detected.');
        for (const cl of clients) {
          if (!cl.detected) continue;
          lines.push(`- ${cl.id}: detected; ${cl.registered === true ? 'registered' : cl.registered === false ? 'not registered' : 'registration not checked'}`);
        }
        lines.push('');
        lines.push('## Setup history');
        lines.push(`- Recorded runs: ${status.setup?.totalRuns ?? 0}`);
        if (status.setup?.lastRun) {
          const r = status.setup.lastRun;
          lines.push(`- Last run: ${r.timestamp} (${r.ok ? 'ok' : 'failed'}), ${(r.actions || []).filter((a) => a.decision === 'applied').length} changes applied`);
        }
        lines.push('');
        lines.push('## How to use it');
        lines.push('- Static: investigate_feature({ target: "/path/to/app-or-binary", question: "How does search work?" })');
        lines.push('- Running web app: investigate_feature({ url: "http://localhost:3000", question: "How does search work?" })');
        lines.push('- Both: pass target and url together (for example an Electron project and its dev server).');
        lines.push('- Saved history: list_investigations → get_investigation → get_recreation_guide → get_evidence.');
        lines.push('');
        lines.push('## Client config');
        lines.push('```json');
        lines.push(getMcpConfigText().trim());
        lines.push('```');
        const structured = {
          server: SERVER_NAME,
          version: status.version,
          dataDir: status.dataDir,
          savedCases: status.casesCount,
          capabilities,
          toolsDetected: Object.fromEntries(Object.entries(tools).map(([k, v]) => [k, Boolean(v?.available)])),
          browser: status.browser,
          mcpClients: clients,
          setup: status.setup,
        };
        return textResult(lines.join('\n'), structured);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // ---------- resources (read-only views of saved cases) ----------

  const getCaseIdVar = (variables) => {
    const raw = variables?.id;
    const value = Array.isArray(raw) ? raw[0] : raw;
    let id = String(value || '');
    try {
      id = decodeURIComponent(id);
    } catch {
      /* keep raw */
    }
    return id;
  };

  server.registerResource(
    'glassbox-report',
    new ResourceTemplate('glassbox://cases/{id}/report', {
      list: async () => {
        try {
          const cases = listCases({ dataDir: getDataDir(), limit: 100 });
          return {
            resources: cases.map((c) => ({
              uri: `glassbox://cases/${encodeURIComponent(c.id)}/report`,
              name: `Glassbox report: ${c.id}`,
              description: c.question || 'Saved investigation report',
              mimeType: 'text/markdown',
            })),
          };
        } catch {
          return { resources: [] };
        }
      },
    }),
    {
      title: 'Investigation report',
      description: 'Markdown report for a saved Glassbox case.',
      mimeType: 'text/markdown',
    },
    async (uri, variables) => {
      const id = getCaseIdVar(variables);
      const c = getCase(id, { dataDir: getDataDir() });
      const { paths } = getPathsSafe(id);
      const text = (paths && readIfExists(paths.markdown)) || formatCaseMarkdown(c);
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text }] };
    },
  );

  server.registerResource(
    'glassbox-recreation',
    new ResourceTemplate('glassbox://cases/{id}/recreation', {
      list: async () => {
        try {
          const cases = listCases({ dataDir: getDataDir(), limit: 100 });
          return {
            resources: cases.map((c) => ({
              uri: `glassbox://cases/${encodeURIComponent(c.id)}/recreation`,
              name: `Glassbox recreation guide: ${c.id}`,
              description: 'Clean-room recreation plan for a saved investigation',
              mimeType: 'text/markdown',
            })),
          };
        } catch {
          return { resources: [] };
        }
      },
    }),
    {
      title: 'Recreation guide',
      description: 'Clean-room build plan for a saved Glassbox case.',
      mimeType: 'text/markdown',
    },
    async (uri, variables) => {
      const id = getCaseIdVar(variables);
      const { paths } = getPathsSafe(id);
      const text = paths && readIfExists(paths.recreation);
      if (!text) throw new Error(`No recreation guide for case "${id}".`);
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text }] };
    },
  );

  server.registerResource(
    'glassbox-evidence',
    new ResourceTemplate('glassbox://cases/{id}/evidence/{evidenceId}', { list: undefined }),
    {
      title: 'Evidence item',
      description: 'One evidence excerpt or screenshot for a saved Glassbox case. Images are returned as base64 blobs.',
      mimeType: 'application/octet-stream',
    },
    async (uri, variables) => {
      const id = getCaseIdVar(variables);
      const rawEvidence = Array.isArray(variables?.evidenceId) ? variables.evidenceId[0] : variables?.evidenceId;
      const evidenceId = decodeURIComponent(String(rawEvidence || '')).toUpperCase();
      const c = getCase(id, { dataDir: getDataDir() });
      const item = (c.evidence || []).find((e) => String(e.id).toUpperCase() === evidenceId);
      if (!item) throw new Error(`Evidence "${evidenceId}" not found in case "${id}".`);
      const { paths } = getPathsSafe(id);
      if (item.file && paths) {
        const caseDir = paths.dir || path.dirname(paths.json);
        const resolved = path.resolve(caseDir, item.file);
        if ((resolved === caseDir || resolved.startsWith(caseDir + path.sep)) && fs.existsSync(resolved)) {
          const ext = path.extname(resolved).toLowerCase();
          const mimeType = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'application/octet-stream';
          if (mimeType.startsWith('image/')) {
            return { contents: [{ uri: uri.href, mimeType, blob: fs.readFileSync(resolved).toString('base64') }] };
          }
        }
      }
      const text = [
        `${item.id} · ${item.title || item.kind || 'Evidence'}`,
        `Source: ${item.source || 'n/a'}${item.location ? ` (${item.location})` : ''}`,
        '',
        item.snippet || '',
        '',
        item.explanation || '',
      ].join('\n');
      return { contents: [{ uri: uri.href, mimeType: 'text/plain', text }] };
    },
  );

  return server;
}

export async function startMcpServer() {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Keep the process alive through the transport; nothing is written to stdout
  // except MCP JSON-RPC frames managed by the SDK.
  return server;
}
