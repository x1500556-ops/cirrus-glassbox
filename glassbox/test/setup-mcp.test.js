import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'glassbox.js');
const FIXTURE = path.join(ROOT, 'test', 'fixtures', 'setup-app');
const SAFE_PATH = [path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter);

function textOf(result) {
  return (result.content || [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
}

test('MCP server exposes tools, runs and saves an investigation, and serves its resources', { timeout: 120000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'glassbox-mcp-test-'));
  const gb = path.join(home, '.glassbox');
  const env = {
    ...process.env,
    HOME: home,
    GLASSBOX_HOME: gb,
    NO_COLOR: '1',
    PATH: SAFE_PATH,
  };
  delete env.FORCE_COLOR;

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, 'mcp'],
    env,
    cwd: ROOT,
    stderr: 'pipe',
  });
  let stderr = '';
  if (transport.stderr) transport.stderr.on('data', (chunk) => { stderr += chunk.toString(); });

  const client = new Client({ name: 'glassbox-setup-test', version: '1.0.0' });
  t.after(async () => {
    try { await client.close(); } catch { /* already closed */ }
    fs.rmSync(home, { recursive: true, force: true });
  });

  await client.connect(transport);

  // --- tool discovery ---
  const tools = await client.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, [
    'get_evidence',
    'get_investigation',
    'get_recreation_guide',
    'investigate_feature',
    'list_capabilities',
    'list_investigations',
  ]);
  for (const tool of tools.tools) {
    assert.ok(tool.description && tool.description.length > 40, `${tool.name} should have a helpful description`);
  }

  // --- capabilities ---
  const caps = await client.callTool({ name: 'list_capabilities', arguments: {} });
  assert.equal(caps.isError, undefined, textOf(caps));
  const capsText = textOf(caps);
  assert.match(capsText, /Glassbox capabilities/i);
  assert.equal(caps.structuredContent.server, 'glassbox');
  assert.equal(caps.structuredContent.capabilities.staticJavaScript, true);
  assert.equal(caps.structuredContent.capabilities.asar, true);
  assert.equal(caps.structuredContent.capabilities.native.executed, false);
  assert.equal(caps.structuredContent.dataDir, gb);

  // --- validation error must not kill the server ---
  const bad = await client.callTool({
    name: 'investigate_feature',
    arguments: { question: 'How does search work?' },
  });
  assert.equal(bad.isError, true, 'missing target and url should be an error result');
  assert.match(textOf(bad), /target|url/i);

  // --- static investigation ---
  const result = await client.callTool(
    {
      name: 'investigate_feature',
      arguments: {
        target: FIXTURE,
        question: 'How does search work in this app?',
        depth: 'quick',
      },
    },
    undefined,
    { timeout: 90000 },
  );
  assert.notEqual(result.isError, true, `investigation failed: ${textOf(result)}\nserver stderr:\n${stderr}`);
  const caseId = result.structuredContent.caseId;
  assert.ok(caseId, 'structuredContent.caseId is required');
  assert.ok(['javascript', 'web', 'unknown'].includes(result.structuredContent.target.type), `unexpected target type: ${result.structuredContent.target.type}`);
  assert.ok(result.structuredContent.evidenceCount >= 1, 'expected at least one evidence item');
  const text = textOf(result);
  assert.match(text, /Investigation complete/i);
  assert.ok(text.includes(caseId));

  const caseDir = path.join(gb, 'cases', caseId);
  for (const file of ['case.json', 'report.md', 'report.html', 'recreation.md']) {
    assert.equal(fs.existsSync(path.join(caseDir, file)), true, `${file} should be written`);
  }
  const saved = JSON.parse(fs.readFileSync(path.join(caseDir, 'case.json'), 'utf8'));
  assert.equal(saved.id, caseId);
  assert.ok(saved.evidence.length >= 1);
  assert.equal(typeof saved.summary, 'string');
  assert.equal(saved.recreation.overview.length > 0, true);

  // --- history tools ---
  const list = await client.callTool({ name: 'list_investigations', arguments: { limit: 5 } });
  assert.notEqual(list.isError, true, textOf(list));
  assert.equal(list.structuredContent.count, 1);
  assert.equal(list.structuredContent.cases[0].id, caseId);
  assert.match(textOf(list), new RegExp(caseId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  const report = await client.callTool({ name: 'get_investigation', arguments: { caseId } });
  assert.notEqual(report.isError, true, textOf(report));
  assert.match(textOf(report), /Summary/i);
  assert.match(textOf(report), /search/i);
  assert.equal(report.structuredContent.caseId, caseId);
  assert.deepEqual(report.structuredContent.screenshots, []);

  const guide = await client.callTool({ name: 'get_recreation_guide', arguments: { caseId } });
  assert.notEqual(guide.isError, true, textOf(guide));
  assert.ok(textOf(guide).length > 200, 'recreation guide should have real content');
  assert.equal(guide.structuredContent.caseId, caseId);

  const firstEvidenceId = saved.evidence[0].id;
  const evidence = await client.callTool({ name: 'get_evidence', arguments: { caseId, evidenceId: firstEvidenceId } });
  assert.notEqual(evidence.isError, true, textOf(evidence));
  assert.equal(evidence.structuredContent.evidence.id, firstEvidenceId);
  assert.ok(textOf(evidence).includes(firstEvidenceId));

  const missing = await client.callTool({ name: 'get_evidence', arguments: { caseId, evidenceId: 'E999' } });
  assert.equal(missing.isError, true);
  assert.match(textOf(missing), /not found/i);

  const missingCase = await client.callTool({
    name: 'investigate_feature',
    arguments: { target: path.join(home, 'does-not-exist'), question: 'How does search work?' },
  });
  assert.equal(missingCase.isError, true, 'a missing target should produce a clear error result');

  // --- server still alive after errors ---
  const capsAgain = await client.callTool({ name: 'list_capabilities', arguments: {} });
  assert.notEqual(capsAgain.isError, true, textOf(capsAgain));
  assert.equal(capsAgain.structuredContent.savedCases >= 1, true);

  // --- resource template ---
  const resource = await client.readResource({ uri: `glassbox://cases/${encodeURIComponent(caseId)}/report` });
  assert.ok(resource.contents.length >= 1);
  assert.equal(resource.contents[0].mimeType, 'text/markdown');
  assert.match(resource.contents[0].text, /Summary/i);
});
