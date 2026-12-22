import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { truncate, compactWhitespace, keywordPattern, escapeRegExp } from './util.js';

const VIEWPORT = { width: 1360, height: 860 };

function sanitizeQuery(query) {
  return String(query ?? 'test').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 100) || 'test';
}

function sanitizeError(err) {
  const raw = String(err?.message || err || 'unknown error');
  const first = raw.split('\n').map((l) => l.trim()).find(Boolean) || 'unknown error';
  return truncate(first, 260);
}

function missingLibHint() {
  if (process.platform !== 'linux') return '';
  return ' If this is Linux, system libraries for Chromium may be missing. Run "npx playwright install-deps chromium" (needs administrator rights) and try again.';
}

function isLocalUrl(urlString) {
  try {
    const u = new URL(urlString);
    if (u.protocol === 'file:') return true;
    return ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(u.hostname) || u.hostname.endsWith('.localhost');
  } catch {
    return false;
  }
}

async function locateElectronExecutable(appDir) {
  if (!appDir) return null;
  const candidates = [];
  const base = path.join(appDir, 'node_modules', 'electron', 'dist');
  if (process.platform === 'darwin') candidates.push(path.join(base, 'Electron.app', 'Contents', 'MacOS', 'Electron'));
  else if (process.platform === 'win32') candidates.push(path.join(base, 'electron.exe'));
  else candidates.push(path.join(base, 'electron'));
  for (const c of candidates) {
    try { await fsp.access(c, fs.constants.X_OK); return c; } catch { /* try next */ }
  }
  return null;
}

/** Evaluate the page to find safe, likely search-like controls. Runs inside Chromium. */
function findControlsInPage({ keywords, primary }) {
  const cleanKeywords = [...new Set([...primary, ...keywords].map((k) => String(k).toLowerCase()).filter((k) => k.length >= 3))];
  const primarySet = new Set(primary.map((k) => String(k).toLowerCase()));
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const keywordHits = (text) => {
    const lower = String(text || '').toLowerCase();
    let score = 0;
    for (const kw of cleanKeywords) {
      const re = kw.length <= 4 ? new RegExp(`(?<![a-z0-9])${escape(kw)}(?:s|es)?(?![a-z0-9])`) : new RegExp(`(?<![a-z])${escape(kw)}`);
      if (re.test(lower)) score = Math.max(score, primarySet.has(kw) ? 4 : 2);
    }
    return score;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0;
  };
  const destructive = /log\s*in|sign\s*in|log\s*out|sign\s*out|delete|remove|buy|pay\b|checkout|purchase|order\b|subscribe|unsubscribe|upgrade|cancel|reset|clear|drop\b|destroy|install|uninstall|\ballow\b|\baccept\b|continue with|connect\b|disconnect|close\b/i;
  const skipInputTypes = new Set(['password', 'hidden', 'submit', 'button', 'file', 'checkbox', 'radio', 'image', 'reset', 'color', 'range', 'date', 'datetime-local', 'month', 'week', 'time']);
  const controls = [];
  let ci = 0;
  // Only real editable controls are candidates; landmarks such as <form role="search"> are containers, not inputs.
  const all = [...document.querySelectorAll('input, textarea, [role="searchbox"], [contenteditable="true"]')];
  for (const el of all) {
    if (!visible(el)) continue;
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : tag === 'textarea' ? 'textarea' : (el.getAttribute('role') || 'contenteditable');
    if (tag === 'input' && skipInputTypes.has(type)) continue;
    if (el.disabled || el.readOnly) continue;
    if (el.getAttribute('aria-hidden') === 'true') continue;
    const labels = [...(el.labels || [])].map((l) => l.innerText || l.textContent || '').join(' ');
    const hay = [el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('name'), el.id, el.getAttribute('title'), el.getAttribute('data-testid'), el.getAttribute('class'), labels].filter(Boolean).join(' ');
    let score = 0;
    if (tag === 'input' && type === 'search') score += 5;
    if (el.getAttribute('role') === 'searchbox') score += 4;
    const kwScore = keywordHits(hay);
    score += kwScore;
    if (kwScore > 0) {
      const place = (el.getAttribute('placeholder') || '') + ' ' + (el.getAttribute('aria-label') || '');
      const m = keywordHits(place);
      if (m > 0) score += 2;
      else if (el.getAttribute('name') || el.id) score += 0.5;
    }
    const form = el.closest('form');
    if (form) {
      if ((form.getAttribute('role') || '').toLowerCase() === 'search') score += 2;
      const formText = [form.getAttribute('action'), form.getAttribute('class'), form.getAttribute('id'), ...[...form.querySelectorAll('button, input[type="submit"]')].map((b) => b.innerText || b.value || b.getAttribute('aria-label') || '')].join(' ');
      if (keywordHits(formText) > 0) score += 2;
    }
    if (tag === 'textarea' || tag === 'input') score += 0.5;
    if (score < 4.5) continue;
    const marker = `c${++ci}`;
    el.setAttribute('data-glassbox-probe', marker);
    controls.push({
      score, tag, type, name: el.getAttribute('name') || '', placeholder: el.getAttribute('placeholder') || '',
      label: (el.getAttribute('aria-label') || labels || el.getAttribute('title') || '').trim().slice(0, 120),
      selector: `[data-glassbox-probe="${marker}"]`, form: Boolean(form), el, _index: ci,
    });
  }
  controls.sort((a, b) => b.score - a.score);
  let chosen = controls[0] || null;
  let submit = null;
  if (chosen) {
    const el = chosen.el;
    const form = el.closest('form');
    const scope = form || document;
    const buttons = [...scope.querySelectorAll('button, input[type="submit"], input[type="button"], [role="button"]')].filter(visible);
    let best = null;
    for (let i = 0; i < buttons.length && i < 80; i++) {
      const b = buttons[i];
      const text = [b.innerText, b.value, b.getAttribute('aria-label'), b.getAttribute('title'), b.getAttribute('type')].filter(Boolean).join(' ').trim();
      if (destructive.test(text)) continue;
      let bScore = 0;
      if ((b.getAttribute('type') || '').toLowerCase() === 'submit' && form) bScore += 3;
      bScore += keywordHits(text) * 1.5;
      if (bScore < 1.5) continue;
      // Without a form, stay near the chosen input if possible.
      if (!form) {
        const anchor = el.parentElement;
        if (anchor && !anchor.contains(b) && !(anchor.parentElement && anchor.parentElement.contains(b))) bScore -= 2.2;
      }
      if (!best || bScore > best.bScore) best = { b, bScore, text };
    }
    if (best && best.bScore > 0) {
      best.b.setAttribute('data-glassbox-probe', 's1');
      submit = {
        tag: best.b.tagName.toLowerCase(), type: best.b.getAttribute('type') || '', name: best.b.getAttribute('name') || '',
        label: (best.b.innerText || best.b.value || best.b.getAttribute('aria-label') || '').trim().slice(0, 100),
        selector: '[data-glassbox-probe="s1"]',
      };
    }
  }
  const pick = (c) => ({ tag: c.tag, type: c.type, name: c.name, placeholder: c.placeholder, label: c.label, selector: c.selector, score: c.score, form: c.form });
  return { controls: controls.slice(0, 3).map(pick), chosen: chosen ? pick(chosen) : null, submit };
}

async function readVisibleText(page, limit = 900) {
  try {
    const raw = await page.evaluate(() => {
      const main = document.querySelector('main, [role="main"], #app, #root') || document.body;
      return (main?.innerText || document.body?.innerText || '').replace(/\u00a0/g, ' ');
    });
    return compactWhitespace(raw).slice(0, limit);
  } catch {
    return '';
  }
}

function normalizeUrlForCompare(u) {
  return String(u).replace(/([?&](?:q|query|search|term|s)=)[^&]*/gi, '$1…');
}

/**
 * Run a safe, local browser behavior probe against a web URL or a launched Electron app.
 * Failures never throw to the caller; they return ran:false with an honest reason.
 */
export async function probeBehavior({
  url = null, appDir = null, launch = false, feature, query, caseDir, evidenceDir, timeoutMs = 25000,
}) {
  const base = {
    ran: false, url: url || null, reason: null,
    observations: [], controls: [], network: [], screenshots: [],
    title: null, finalUrl: null, initialTextChanged: null, launchMode: url ? 'url' : 'electron',
    consoleErrors: [], evidence: [], limitations: [], warnings: [],
  };
  if (!url && !(launch && appDir)) {
    base.reason = launch ? 'Electron launch was requested, but no local Electron application directory was available.' : 'No URL was supplied for a runtime probe.';
    return base;
  }

  let chromium;
  let electronApi = null;
  try {
    const pw = await import('playwright');
    chromium = pw.chromium;
    electronApi = pw._electron;
  } catch (err) {
    base.reason = `Playwright is not installed or could not be loaded (${sanitizeError(err)}). Static analysis still ran.`;
    base.limitations.push(base.reason);
    return base;
  }

  const hasBrowser = (() => {
    try { return Boolean(chromium.executablePath()) && fs.existsSync(chromium.executablePath()); } catch { return false; }
  })();

  let browser = null;
  let electronApp = null;
  let page = null;
  const network = [];
  const consoleErrors = [];
  const requestRecords = new WeakMap();
  const submitQuery = sanitizeQuery(query);
  let currentPhase = 'initial';

  const attach = (targetPage) => {
    targetPage.on('request', (req) => {
      try {
        const type = req.resourceType();
        const method = req.method();
        if (network.length >= 80) return;
        const rec = { method, url: truncate(req.url(), 500), status: null, resourceType: type, phase: currentPhase };
        if (!['document', 'xhr', 'fetch', 'eventsource', 'websocket', 'other'].includes(type) && method === 'GET') return;
        network.push(rec);
        requestRecords.set(req, rec);
      } catch { /* ignore */ }
    });
    targetPage.on('response', (res) => {
      try {
        const rec = requestRecords.get(res.request());
        if (rec) rec.status = res.status();
      } catch { /* ignore */ }
    });
    targetPage.on('requestfailed', (req) => {
      try {
        const rec = requestRecords.get(req);
        if (rec) { rec.status = 'failed'; rec.failure = req.failure()?.errorText || 'request failed'; }
      } catch { /* ignore */ }
    });
    targetPage.on('console', (msg) => {
      try {
        if (msg.type() === 'error' && consoleErrors.length < 12) consoleErrors.push(truncate(msg.text(), 240));
      } catch { /* ignore */ }
    });
    targetPage.on('pageerror', (err) => {
      try { if (consoleErrors.length < 12) consoleErrors.push(truncate(`Page error: ${err.message || err}`, 240)); } catch { /* ignore */ }
    });
  };

  const notes = [];
  const observations = [];
  const screenshots = [];
  const evidence = [];
  const warnings = [];
  const limitations = [];

  const finish = async () => {
    try { if (electronApp) await electronApp.close(); } catch { /* ignore */ }
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    base.evidence = evidence;
    base.warnings = warnings;
    base.limitations = limitations;
  };

  try {
    if (!url) {
      // Electron launch: only when the user explicitly asked for it.
      if (!electronApi) {
        base.reason = 'Playwright in this installation does not include the Electron launcher. Static analysis still ran; use --url for the renderer dev server.';
        base.limitations.push(base.reason);
        return base;
      }
      const exe = await locateElectronExecutable(appDir);
      if (!exe) {
        base.reason = 'Could not launch Electron: no local Electron executable was found under the app\'s node_modules. Install the app\'s dependencies (npm install) or pass --url for its dev server. Static analysis still ran.';
        base.limitations.push(base.reason);
        return base;
      }
      notes.push(`Launching Electron app from ${appDir} (explicit --launch).`);
      electronApp = await electronApi.launch({
        executablePath: exe, args: [appDir], env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' }, timeout: 30000,
      });
      page = await electronApp.firstWindow({ timeout: Math.min(timeoutMs, 25000) });
      attach(page);
      await page.waitForLoadState('domcontentloaded', { timeout: 12000 }).catch(() => {});
      await page.waitForTimeout(1200);
      base.url = page.url();
    } else {
      if (!hasBrowser) {
        base.reason = 'Chromium is not installed for Playwright. Run "npx playwright install chromium" (or rerun "glassbox setup") to enable runtime probes. Static analysis still ran.';
        base.limitations.push(base.reason);
        return base;
      }
      notes.push('Launched headless Chromium with a 1360×860 viewport.');
      browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
      const context = await browser.newContext({ viewport: VIEWPORT, ignoreHTTPSErrors: true });
      page = await context.newPage();
      attach(page);
      notes.push(`Navigating to ${normalizeUrlForCompare(url)}.`);
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      await page.waitForLoadState('networkidle', { timeout: 3500 }).catch(() => {});
      await page.waitForTimeout(250);
      if (!isLocalUrl(url)) {
        warnings.push('The probe URL is not localhost/file. The browser fetched that page directly, just as a normal browser would. Glassbox did not send any data anywhere else.');
      }
      base.httpStatus = response ? response.status() : null;
    }

    base.ran = true;
    base.url = page.url();
    base.title = await page.title().catch(() => '');
    await fsp.mkdir(evidenceDir, { recursive: true });

    const initialText = await readVisibleText(page, 2000);
    const initialShotRel = 'evidence/behavior-initial.png';
    await page.screenshot({ path: path.join(caseDir, initialShotRel), type: 'png', fullPage: false });
    screenshots.push({ file: initialShotRel, caption: 'First screen before interacting with the feature', step: 'initial' });
    evidence.push({
      kind: 'screenshot', title: `Initial screen of ${base.title || normalizeUrlForCompare(base.url)}`,
      source: base.url, location: `viewport ${VIEWPORT.width}×${VIEWPORT.height}`,
      snippet: `Headless Chromium screenshot captured at ${base.url}. Page title: "${base.title || '(no title)'}".`,
      explanation: 'This is the live page before Glassbox touched any control. Use it to confirm the probe reached the right screen and to see the layout around the feature.',
      score: 12.5, file: initialShotRel, meta: { subtype: 'screenshot', step: 'initial', width: VIEWPORT.width, height: VIEWPORT.height },
    });
    observations.push({ step: 'open', detail: `Opened ${normalizeUrlForCompare(base.url)} in a headless browser. Title: "${base.title || '(none)'}".` });

    // Find search-like controls.
    let found;
    try {
      found = await page.evaluate(findControlsInPage, { keywords: feature.keywords, primary: feature.primary || feature.keywords.slice(0, 6) });
    } catch (err) {
      found = { controls: [], chosen: null, submit: null };
      limitations.push(`Could not inspect page controls: ${sanitizeError(err)}`);
    }
    const controlsPublic = (found.controls || []).map((c) => ({ ...c }));
    const chosen = found.chosen;
    if (!chosen) {
      observations.push({ step: 'controls', detail: `No obvious ${feature.label.toLowerCase()} input was found on the first screen. The page may need a click or login first, or the feature may use different labels.` });
    } else {
      observations.push({ step: 'controls', detail: `Found a likely ${feature.label.toLowerCase()} input: <${chosen.tag} type="${chosen.type}">${chosen.placeholder ? ` with placeholder "${truncate(chosen.placeholder, 60)}"` : chosen.label ? ` labelled "${truncate(chosen.label, 60)}"` : ''}.` });
    }

    const domSnippetOfControl = chosen
      ? `<${chosen.tag} type="${chosen.type}"${chosen.name ? ` name="${chosen.name}"` : ''}${chosen.placeholder ? ` placeholder="${chosen.placeholder}"` : ''}${chosen.label ? ` aria-label="${chosen.label}"` : ''}>`
      : null;
    if (chosen) {
      evidence.push({
        kind: 'dom', title: `${feature.label} input found on the live page`,
        source: base.url, location: chosen.selector + (chosen.placeholder ? ` (placeholder "${truncate(chosen.placeholder, 40)}")` : ''),
        snippet: domSnippetOfControl,
        explanation: `The running page exposes this control for the ${feature.label.toLowerCase()} interaction. Its attributes (type, placeholder, name, or label) match the question keywords, so this is where the runtime flow starts.`,
        score: 20 + Math.min(2, chosen.score * 0.05), meta: { subtype: 'dom', control: chosen },
      });
    }

    const initialTextClean = compactWhitespace(initialText);
    let afterText = initialTextClean;
    let afterShotRel = null;

    if (chosen) {
      const input = page.locator(chosen.selector).first();
      const typed = await input.fill(submitQuery, { timeout: 6000 }).then(() => true).catch(() => false);
      if (!typed) {
        limitations.push('A likely input was found, but the browser probe could not type into it.');
      } else {
        currentPhase = 'submit';
        const markedBefore = network.length;
        const urlBefore = page.url();
        await input.press('Enter', { timeout: 4000 }).catch(() => {});
        await page.waitForTimeout(900);
        const newActivity = network.slice(markedBefore).some((r) => ['xhr', 'fetch', 'document'].includes(r.resourceType));
        const navigated = page.url() !== urlBefore;
        let clickedSubmit = false;
        if (found.submit && found.submit.selector && !newActivity && !navigated) {
          const btn = page.locator(found.submit.selector).first();
          const safeLabel = !/log\s*in|sign\s*in|log\s*out|sign\s*out|delete|remove|buy|pay\b|checkout|purchase|subscribe|unsubscribe|upgrade|cancel|reset|clear|drop\b|destroy|install|uninstall|\ballow\b|\baccept\b/i.test(found.submit.label || '');
          if (safeLabel) {
            const clicked = await btn.click({ timeout: 3000 }).then(() => true).catch(() => false);
            clickedSubmit = clicked;
          }
        }
        await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(500);
        observations.push({ step: 'interact', detail: `Typed "${submitQuery}" into the ${feature.label.toLowerCase()} box and pressed Enter${clickedSubmit ? `, then clicked "${found.submit.label || 'the submit button'}"` : ''}.` });

        afterText = await readVisibleText(page, 2200);
        const beforeFire = network.length;
        afterShotRel = 'evidence/behavior-after.png';
        await page.screenshot({ path: path.join(caseDir, afterShotRel), type: 'png', fullPage: false });
        screenshots.push({ file: afterShotRel, caption: `After submitting "${submitQuery}"`, step: 'after-submit' });
        evidence.push({
          kind: 'dom', title: `Live page after submitting "${submitQuery}"`,
          source: page.url(), location: 'visible text and controls',
          snippet: afterText.slice(0, 560) || '(the page has no visible text after submitting)',
          explanation: `This is what the page showed after Glassbox typed "${submitQuery}" and submitted it. Compare it with the earlier screenshot to see how results, empty states, or validation messages appear.`,
          score: 16.5, meta: { subtype: 'dom', step: 'after-submit', query: submitQuery, textLength: afterText.length, networkDuringSubmit: Math.max(0, beforeFire - markedBefore) },
        });
        evidence.push({
          kind: 'screenshot', title: `Result screen after submitting "${submitQuery}"`,
          source: page.url(), location: `viewport ${VIEWPORT.width}×${VIEWPORT.height}`,
          snippet: `Screenshot captured at ${page.url()} after submitting "${submitQuery}".`,
          explanation: 'This screenshot is direct runtime evidence of what the feature does after the user submits a query. It comes from a real browser session and is saved with this case.',
          score: 17.5, file: afterShotRel, meta: { subtype: 'screenshot', step: 'after-submit', width: VIEWPORT.width, height: VIEWPORT.height },
        });
        base.initialTextChanged = afterText.slice(0, 800) !== initialTextClean.slice(0, 800);
        if (base.initialTextChanged) observations.push({ step: 'result', detail: 'The visible page text changed after submitting.' });
        else observations.push({ step: 'result', detail: 'The visible page text did not change after submitting (the query may have been ignored, the app may need a different interaction, or results may render elsewhere).' });
      }
    }

    // Network evidence. Keep the public list compact.
    base.network = network
      .filter((r) => ['xhr', 'fetch', 'document'].includes(r.resourceType) || r.method !== 'GET')
      .slice(0, 40)
      .map((r) => ({ method: r.method, url: r.url, status: r.status, resourceType: r.resourceType, phase: r.phase }));
    const apiCalls = network.filter((r) => ['xhr', 'fetch'].includes(r.resourceType));
    const kwRe = feature.keywords.map((k) => new RegExp(keywordPattern(k), 'i'));
    const dedup = new Set();
    let apiEvidenceCount = 0;
    for (const r of apiCalls) {
      const key = `${r.method} ${r.url} ${r.status}`;
      if (dedup.has(key)) continue;
      dedup.add(key);
      if (apiEvidenceCount >= 6) break;
      const keywordHit = kwRe.some((re) => re.test(r.url));
      let displayUrl = r.url;
      try {
        const u = new URL(r.url);
        displayUrl = u.origin + u.pathname + u.search;
      } catch { /* keep */ }
      const statusText = r.status === null ? 'pending' : String(r.status);
      evidence.push({
        kind: 'network', title: `${r.method} ${truncate(displayUrl.replace(/^https?:\/\/[^/]+/i, ''), 72)} → ${statusText}`,
        source: base.url, location: `${r.method} ${displayUrl}`,
        snippet: `${r.method} ${displayUrl}${r.status ? `\nHTTP ${r.status}` : ''}`,
        explanation: `After the probe submitted "${submitQuery}", the page made this ${r.resourceType} request and received ${r.status === null ? 'no response yet' : `HTTP ${r.status}`}. This is the live network call the ${feature.label.toLowerCase()} interaction depends on${keywordHit ? ' (its URL also matches the feature keywords)' : ''}.`,
        score: 21 + (keywordHit ? 2 : 0) + (Number(r.status) >= 200 && Number(r.status) < 400 ? 1 : 0) + (r.phase === 'submit' ? 1.5 : 0),
        meta: { subtype: 'network', method: r.method, url: displayUrl, status: r.status, resourceType: r.resourceType, query: submitQuery, resourceTypeLabel: r.resourceType, keywordHit },
      });
      apiEvidenceCount++;
    }
    if (chosen && typed_ok(observations)) {
      if (apiCalls.length > 0) {
        const summary = apiCalls.slice(0, 4).map((r) => `${r.method} ${normalizeUrlForCompare(r.url.replace(/^https?:\/\/[^/]+/i, ''))} → ${r.status ?? 'pending'}`).join('; ');
        observations.push({ step: 'network', detail: `Observed ${apiCalls.length} API request(s): ${summary}${apiCalls.length > 4 ? '; …' : ''}.` });
      } else {
        observations.push({ step: 'network', detail: 'No XHR/fetch API request was observed after submitting. The feature may filter data locally in the page, or the request may happen later.' });
      }
    }

    if (consoleErrors.length > 0) {
      evidence.push({
        kind: 'console', title: 'Browser console errors during the probe',
        source: base.url, location: 'console / pageerror',
        snippet: consoleErrors.slice(0, 4).join('\n'),
        explanation: 'The running page reported these errors while Glassbox probed it. They can reveal missing endpoints, script failures, or features that work only after setup.',
        score: 7, meta: { subtype: 'console', errors: consoleErrors.slice(0, 8) },
      });
      observations.push({ step: 'console', detail: `The browser console reported ${consoleErrors.length} error(s); see the console evidence.` });
    }
    if (consoleErrors.some((e) => /not found|404|failed to fetch|networkerror/i.test(e)) && apiCalls.length === 0) {
      warnings.push('Console errors mention failed network requests, but no XHR/fetch call was captured. The backend may be missing or configured for another origin.');
    }

    base.title = await page.title().catch(() => base.title);
    base.finalUrl = page.url();
    base.controls = controlsPublic;
    if (chosen && found.submit) base.controls.push({ ...found.submit, role: 'suspected-submit' });
    base.observations = observations;
    base.screenshots = screenshots;
    base.consoleErrors = consoleErrors;
    base.notes = notes;
    await finish();
    return base;
  } catch (err) {
    const msg = sanitizeError(err);
    base.ran = base.ran && Boolean(page);
    base.reason = `Runtime probe failed: ${msg}.${/Target page|browser has been closed|Failed to launch|missing dependencies|error while loading shared libraries/i.test(String(err?.message || err)) ? missingLibHint() : ''} Static analysis still ran.`;
    base.observations = observations;
    base.screenshots = screenshots;
    base.controls = base.controls || [];
    base.network = [];
    base.limitations = [...limitations, base.reason];
    base.warnings = [...warnings, base.reason];
    base.evidence = evidence;
    await finish();
    return base;
  }
}

function typed_ok(observations) {
  return observations.some((o) => o.step === 'interact');
}
