import path from 'node:path';
import { escapeHtml, truncate, slugify, formatBytes, compactWhitespace } from './util.js';

const KIND_LABEL = {
  code: 'Code', string: 'String', symbol: 'Symbol', disassembly: 'Disassembly', ipc: 'IPC bridge', api: 'HTTP API',
  screenshot: 'Screenshot', dom: 'Live DOM', network: 'Network', console: 'Console', metadata: 'Metadata', file: 'File', storage: 'Storage',
};

const CONFIDENCE_COPY = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

function lowerLabel(feature) {
  return String(feature?.label || feature?.key || 'feature').toLowerCase();
}

function humanFeature(feature) {
  const key = feature?.key || 'feature';
  return key.replace(/[-_]+/g, ' ');
}

function shortLoc(e) {
  if (!e) return '';
  const source = String(e.source || '').split('↔')[0].trim();
  const m = /line (\d+)/.exec(String(e.location || ''));
  return m ? `${source}:${m[1]}` : source;
}

function sourceLabel(e) {
  if (!e) return '';
  return e.location ? `${e.source} — ${e.location}` : String(e.source || '');
}

function uniqStrings(list) {
  return [...new Set(list.filter(Boolean))];
}

function uniqEvidence(list) {
  const seen = new Set();
  const out = [];
  for (const e of list) {
    if (!e || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

function idsOf(list) {
  return uniqEvidence(list).map((e) => e.id);
}

function camelFromSlug(slug, fallback = 'feature') {
  const parts = String(slug || '').split(/[^a-zA-Z0-9]+/).filter(Boolean);
  let name = parts.map((p, i) => (i === 0 ? p.charAt(0).toLowerCase() + p.slice(1) : p.charAt(0).toUpperCase() + p.slice(1))).join('');
  if (!name) name = fallback;
  if (/^[0-9]/.test(name)) name = fallback + name;
  return name;
}

function pascalFromSlug(slug, fallback = 'Feature') {
  const c = camelFromSlug(slug, fallback);
  return c.charAt(0).toUpperCase() + c.slice(1);
}

function safeMethod(raw) {
  const m = String(raw || 'GET').toUpperCase();
  return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(m) ? m : 'GET';
}

function safeApiPath(raw, slug) {
  let p = String(raw || '').trim();
  if (!p) return `/api/${slug}`;
  // Template placeholders from the target are not useful in a clean-room starter.
  p = p.replace(/\$\{[^}]*\}/g, ':param').replace(/\?.*$/, '');
  if (!p.startsWith('/')) p = '/' + p;
  return p.replace(/\s+/g, '') || `/api/${slug}`;
}

function tableOrNone(rows, headers) {
  if (!rows || rows.length === 0) return null;
  return { headers, rows };
}

// ─────────────────────────────────────────────────────────────────────────────
// Analysis: summary, flow, confidence, limitations, recreation
// ─────────────────────────────────────────────────────────────────────────────

export function buildAnalysis(input) {
  const {
    target, feature, evidence = [], behavior = null, facts = {}, scanLimitations = [], warnings: staticWarnings = [],
    staticFileCount = 0, depth = 'standard', toolsUsed = [],
  } = input;

  const E = (pred) => evidence.filter(pred);
  const isNative = target.type === 'native';
  const isElectron = target.type === 'electron' || (target.type === 'asar' && (facts.isElectron || E((e) => e.kind === 'ipc').length > 0));
  const label = lowerLabel(feature);
  const featureShort = feature.key === 'search' ? 'search' : label;

  const ui = E((e) => e.meta?.subtype === 'ui');
  const handlers = E((e) => e.meta?.subtype === 'handler');
  const api = E((e) => e.kind === 'api');
  const apiCalls = api.filter((e) => e.meta?.api?.role === 'call');
  const apiDefs = api.filter((e) => e.meta?.api?.role === 'definition');
  const ipcAll = E((e) => e.kind === 'ipc');
  const ipcLinked = ipcAll.filter((e) => e.meta?.linked);
  const ipcUnlinked = ipcAll.filter((e) => e.meta?.channel && !e.meta?.linked);
  const ipcBridge = ipcAll.filter((e) => e.meta?.bridge);
  const storage = E((e) => e.meta?.subtype === 'storage');
  const imports = E((e) => e.meta?.subtype === 'import');
  const code = E((e) => e.meta?.subtype === 'code');
  const metadata = E((e) => e.kind === 'metadata');
  const network = E((e) => e.kind === 'network');
  const dom = E((e) => e.kind === 'dom');
  const screenshots = E((e) => e.kind === 'screenshot');
  const nativeStrings = E((e) => e.kind === 'string');
  const nativeSymbols = E((e) => e.kind === 'symbol');
  const nativeDefined = nativeSymbols.filter((e) => !e.meta?.imported);
  const nativeImported = nativeSymbols.filter((e) => e.meta?.imported);
  const disasm = E((e) => e.kind === 'disassembly');

  const behaviorRan = Boolean(behavior?.ran);
  const networkObserved = behaviorRan && network.length > 0;
  const controlFound = Boolean(behavior?.controls?.some((c) => c.selector?.startsWith('[data-glassbox-probe="c')));
  const interactionObserved = behaviorRan && dom.some((e) => e.meta?.step === 'after-submit');
  const runtimeObserved = behaviorRan && (interactionObserved || networkObserved);
  const strongStatic = [...ui, ...handlers, ...api, ...ipcAll, ...storage, ...code].length;
  const substanialStatic = ui.length + handlers.length + api.length + ipcAll.length + storage.length;
  const hasAnyStatic = evidence.some((e) => !['screenshot', 'dom', 'network', 'console'].includes(e.kind));
  const noEvidence = evidence.length === 0;

  // ── Summary ────────────────────────────────────────────────────────────────
  let summary;
  if (isNative) {
    const fmt = target.details?.format || 'native';
    const arch = target.details?.arch ? ` (${target.details.arch})` : '';
    const article = /^[AEIOU]/i.test(fmt) ? 'an' : 'a';
    const parts = [`${target.name} is ${article} ${fmt}${arch} binary. Glassbox inspected it statically and did not run it.`];
    if (nativeDefined.length || nativeImported.length) {
      const picked = [...nativeDefined, ...nativeImported].slice(0, 3).map((e) => `"${truncate(e.meta.symbol, 60)}"`);
      const names = picked.length <= 1 ? picked.join('') : `${picked.slice(0, -1).join(', ')} and ${picked.at(-1)}`;
      parts.push(`The binary's symbol table contains ${names} on the ${featureShort} path${disasm.length ? ', and Glassbox captured the opening disassembly for the best match' : ''}.`);
    }
    if (nativeStrings.length) {
      const top = nativeStrings[0];
      parts.push(`It also contains ${nativeStrings.length} readable string${nativeStrings.length === 1 ? '' : 's'} that match the question, starting with "${truncate(compactWhitespace(top.snippet).replace(/^"|"$/g, ''), 80)}" at ${top.location.replace(/^offset /, 'file offset ')}.`);
    }
    if (nativeStrings.length === 0 && nativeSymbols.length === 0) {
      parts.push(`No strings or symbols matched the ${featureShort} keywords in the scanned portion, so the evidence is not yet strong enough to explain the internal flow.`);
    }
    parts.push('Strings and symbols show where to look, but they do not prove runtime behavior. Use a disassembler or debugger on the listed anchors to confirm the steps.');
    summary = parts.join(' ');
  } else {
    const webOnly = target.type === 'web' && staticFileCount === 0;
    const targetKind = isElectron ? 'an Electron app' : webOnly ? 'a web page' : 'a JavaScript project';
    const parts = [];

    if (noEvidence && !behaviorRan) {
      if (target.type === 'web' && staticFileCount === 0) {
        summary = `Glassbox could not inspect ${target.name}: no local source was supplied and the runtime browser probe did not run. ${behavior?.reason || 'Use a browser probe to observe the live page.'}`;
      } else {
        summary = `Glassbox inspected ${staticFileCount} file${staticFileCount === 1 ? '' : 's'} in ${target.name} but found no direct evidence for "${featureShort}". The feature may use different names, live on a server outside this target, or be disabled in this build. A runtime probe with --url or a deeper scan with --depth deep may reveal more.`;
      }
    } else if (strongStatic === 0 && !runtimeObserved) {
      const top = evidence[0];
      parts.push(`${target.name} is ${targetKind}. Glassbox found ${evidence.length} clue${evidence.length === 1 ? '' : 's'} related to "${featureShort}", but they do not yet form a clear end-to-end chain.`);
      if (top) parts.push(`The strongest clue is "${top.title}" at ${shortLoc(top)}.`);
      parts.push('Treat this as a lead rather than a finished explanation: read that code in context, try --depth deep, or add --url to observe the feature while it runs.');
      summary = parts.join(' ');
    } else {
      if (webOnly || !hasAnyStatic) {
        parts.push(`${target.name} is ${targetKind}. No local source files were inspected, so this explanation comes from a live browser probe.`);
      } else {
        parts.push(`${target.name} is ${targetKind}. ${isElectron ? 'Static inspection shows how the ' + label + ' flow crosses its Electron layers.' : 'Based on static inspection, the ' + label + ' flow appears to work as follows.'}`);
        if (ui.length) parts.push(`The interface offers a matching ${featureShort} control at ${shortLoc(ui[0])}.`);
        if (ipcLinked.length || ipcBridge.length) {
          const ch = ipcLinked[0]?.meta?.channel || ipcBridge[0]?.meta?.apiName;
          if (ipcLinked.length) {
            const e = ipcLinked[0];
            parts.push(`The renderer calls IPC channel "${e.meta.channel}" and the main process registers a handler for it, so that work crosses the Electron bridge (${shortLoc(e)}).`);
          } else {
            parts.push(`A preload script exposes a narrow ${ch ? `"${ch}" ` : ''}API to the renderer, which is how the page reaches privileged work.`);
          }
        }
        if (apiCalls.length && apiDefs.length) {
          const call = apiCalls[0];
          const def = apiDefs[0];
          const path = call.meta.api?.endpointPath || def.meta.api?.endpointPath || '/api';
          const method = call.meta.api?.method || def.meta.api?.method || 'GET';
          parts.push(`The client calls ${method} ${path} (${shortLoc(call)}) and the server exposes that endpoint (${shortLoc(def)}).`);
        } else if (apiCalls.length) {
          const call = apiCalls[0];
          parts.push(`Client code calls ${call.meta.api?.method || 'GET'} ${call.meta.api?.endpointPath || call.meta.api?.endpoint || '/api'} (${shortLoc(call)}); no matching server route was found in the scanned files, so the backend may live elsewhere.`);
        } else if (apiDefs.length) {
          const def = apiDefs[0];
          parts.push(`Server code exposes ${def.meta.api?.method || 'GET'} ${def.meta.api?.endpointPath || '/api'} (${shortLoc(def)}); no matching client call was found in the scanned files.`);
        }
        if (handlers.length) parts.push(`The handler ${handlers[0].meta?.symbol ? `"${handlers[0].meta.symbol}" ` : ''}at ${shortLoc(handlers[0])} is the clearest place to start reading the ${featureShort} logic.`);
        if (storage.length) parts.push(`Supporting code also touches a local storage API at ${shortLoc(storage[0])}.`);
        if (imports.length && !apiCalls.length && !handlers.length) parts.push(`The dependency ${imports[0].meta?.dependency || 'listed in the project'} is installed and is likely used by this feature.`);
      }

      if (behaviorRan) {
        if (interactionObserved) {
          const q = behavior.screenshots?.find((s) => s.step === 'after-submit') ? dom.find((e) => e.meta?.step === 'after-submit')?.meta?.query : null;
          const qText = q || behavior.evidence?.find((e) => e.meta?.step === 'after-submit')?.meta?.query || 'test';
          if (network.length) {
            const n = network[0];
            parts.push(`In the live browser probe, submitting "${qText}" sent ${n.meta.method} ${n.meta.url.replace(/^https?:\/\/[^/]+/i, '')} (HTTP ${n.meta.status ?? 'pending'})${behavior.initialTextChanged ? ' and the visible page changed' : ', though the visible text did not change'}.`);
          } else {
            parts.push(`In the live browser probe, submitting "${qText}" produced no XHR/fetch request${behavior.initialTextChanged ? ', but the visible page did change, which suggests client-side handling' : ' and the visible text did not change; the trigger or data source may be different'}.`);
          }
          parts.push('Screenshots from that session are saved with this case.');
        } else if (behaviorRan && controlFound) {
          parts.push('The live browser probe found a matching control but could not complete the interaction; see the limitations below.');
        } else {
          parts.push('The live browser probe reached the page but did not find an obvious matching control on the first screen, so runtime confirmation is incomplete.');
        }
      } else {
        parts.push('Runtime behavior was not probed, so this explanation rests on static evidence alone.');
      }
      summary = parts.join(' ');
    }
  }

  // ── Flow ───────────────────────────────────────────────────────────────────
  const flow = [];
  const addStep = (title, detail, evList) => {
    flow.push({ order: flow.length + 1, title, detail, evidenceIds: idsOf(evList) });
  };

  if (isNative) {
    if (nativeDefined.length) {
      const top = nativeDefined.slice(0, 3);
      addStep(
        'Start at the matching symbols',
        `The symbol table names ${top.map((e) => `"${truncate(e.meta.symbol, 70)}"`).join(', ')}. These are direct anchors for the ${featureShort} logic. Open the binary in a disassembler at these symbols and follow calls, string references, and loops.${disasm.length ? ' Glassbox captured the first instructions of the top match.' : ''}`,
        [...top, ...disasm.slice(0, 2)],
      );
    }
    if (nativeImported.length) {
      addStep(
        'Follow imported library calls',
        `The binary imports ${nativeImported.slice(0, 3).map((e) => `"${truncate(e.meta.symbol, 60)}"`).join(', ')}. Imported functions show which external APIs the feature builds on; cross-reference them from the matching symbols.`,
        nativeImported.slice(0, 3),
      );
    }
    if (nativeStrings.length) {
      addStep(
        'Use strings as landmarks',
        `Readable literals referencing "${featureShort}" appear at the listed file offsets. In a disassembler, find instructions that load these addresses; they usually sit in the function that uses the text, query, URL, or label.${nativeDefined.length ? '' : ' Because no matching symbols were found, string cross-references are the main way in.'}`,
        nativeStrings.slice(0, 4),
      );
    }
    if (flow.length === 0) {
      addStep(
        'No feature-specific flow was established',
        `Glassbox found no matching symbols or strings for "${featureShort}" in the scanned part of the binary. Inspect the binary manually with a disassembler, try a deeper scan, or use a build that keeps symbols or debug information.`,
        [],
      );
    }
  } else {
    if (ui.length) {
      addStep(
        `User starts the ${featureShort} flow from the interface`,
        `${ui.length === 1 ? 'A UI element' : 'UI elements'} at ${shortLoc(ui[0])}${ui[1] ? ` and ${shortLoc(ui[1])}` : ''} mention "${ui[0].meta?.term || featureShort}" (placeholder, label, input type, or markup). This is probably the entry point the user sees.`,
        ui.slice(0, 2),
      );
    }
    if (handlers.length) {
      const h = handlers[0];
      addStep(
        h.meta?.symbol ? `"${h.meta.symbol}" reacts to the interaction` : `Event handler runs for ${featureShort}`,
        `Code at ${shortLoc(h)} ${h.meta?.symbol ? `inside "${h.meta.symbol}" ` : ''}listens for input, click, submit, or key events in the ${featureShort} flow. Read this handler first to see how the input is read and which function it calls next.`,
        handlers.slice(0, 2),
      );
    }
    if (ipcLinked.length) {
      const e = ipcLinked[0];
      const ch = e.meta.channel;
      const caller = e.meta.callers?.[0];
      const handler = e.meta.handlers?.[0];
      addStep(
        `Renderer and main process talk over IPC channel "${ch}"`,
        `${caller ? `The renderer calls ipcRenderer.${caller.mechanism}("${ch}") at ${caller.source}:${caller.line}` : 'The renderer calls the channel'} and ${handler ? `the main process answers with ipcMain.${handler.mechanism}("${ch}") at ${handler.source}:${handler.line}` : 'the main process handles it'}. The main process does the privileged work and returns a result to the renderer.${ipcBridge.length ? ` A preload script exposes the API through contextBridge (${shortLoc(ipcBridge[0])}).` : ''}`,
        [e, ...ipcBridge.slice(0, 1)],
      );
    } else if (ipcBridge.length) {
      const b = ipcBridge[0];
      addStep(
        'Preload bridge exposes a narrow API to the renderer',
        `At ${shortLoc(b)}, contextBridge.exposeInMainWorld("${b.meta.apiName}", …) gives the page a safe set of functions (${(b.meta.methods || []).slice(0, 4).map((m) => `"${m}"`).join(', ') || 'a matching method'}). Renderer code calls these instead of touching Node.js directly. No matching ipcRenderer → ipcMain pair was linked with a shared channel name in the scanned files.`,
        [b],
      );
    } else if (ipcUnlinked.length) {
      const e = ipcUnlinked[0];
      addStep(
        `IPC channel "${e.meta.channel}" appears on one side of the bridge`,
        `${e.meta.callers?.length ? 'Renderer code sends' : 'The main process handles'} "${e.meta.channel}" at ${shortLoc(e)}, but Glassbox did not find the matching ${e.meta.callers?.length ? 'ipcMain handler' : 'renderer caller'} for that exact channel string. The other side may be registered dynamically, use a variable, or live in a file that was not scanned.`,
        [e],
      );
    }
    if (apiCalls.length && apiDefs.length) {
      const call = apiCalls[0];
      const def = apiDefs[0];
      const callPath = call.meta.api?.endpointPath || call.meta.api?.endpoint;
      const defPath = def.meta.api?.endpointPath || def.meta.api?.endpoint;
      const same = callPath && defPath && callPath === defPath;
      addStep(
        same ? `${call.meta.api?.method || 'GET'} ${callPath}: client request and server route` : 'Client requests data from a server route',
        `Client code at ${shortLoc(call)} sends ${call.meta.api?.method || 'GET'} ${callPath || '/api'}${call.meta.api?.method && call.meta.api.method !== 'GET' ? '' : ' (the query is usually appended in the query string or template literal)'}. Server code at ${shortLoc(def)} defines ${def.meta.api?.method || 'GET'} ${defPath || '/api'}. The server validates the request, runs the ${featureShort} logic, and returns the data the client renders.${same ? '' : ' The two endpoints differ, so an intermediate proxy or another call may connect them.'}`,
        [call, def],
      );
    } else if (apiCalls.length) {
      const call = apiCalls[0];
      addStep(
        `Client calls ${call.meta.api?.method || 'GET'} ${call.meta.api?.endpointPath || '/api'}`,
        `Front-end code at ${shortLoc(call)} makes an HTTP request to ${call.meta.api?.endpoint || '/api'}. No matching server route definition was found in the scanned files, so the handler is probably in a separate backend or a route registered dynamically.`,
        apiCalls.slice(0, 2),
      );
    } else if (apiDefs.length) {
      const def = apiDefs[0];
      addStep(
        `Server exposes ${def.meta.api?.method || 'GET'} ${def.meta.api?.endpointPath || '/api'}`,
        `Server code at ${shortLoc(def)} defines the endpoint. No matching client call was found in the scanned files, so either the caller is outside this target or the request is built dynamically.`,
        apiDefs.slice(0, 2),
      );
    }
    if (storage.length || imports.length) {
      const extras = [];
      if (storage.length) extras.push(`storage API at ${shortLoc(storage[0])}`);
      if (imports.length) {
        const depEv = imports.find((e) => e.meta?.dependency);
        extras.push(depEv ? `the installed dependency "${depEv.meta.dependency}"` : `an import at ${shortLoc(imports[0])}`);
      }
      addStep(
        'Supporting state and libraries',
        `The ${featureShort} path also touches ${extras.join(' and ')}. These are secondary clues: they can keep state, cache results, or provide helper logic, but they do not by themselves show the user-visible flow.`,
        [...storage.slice(0, 2), ...imports.slice(0, 2)],
      );
    }
    if (behaviorRan) {
      if (interactionObserved) {
        const n = network[0];
        const after = dom.find((e) => e.meta?.step === 'after-submit');
        const q = after?.meta?.query || 'test';
        const detail = n
          ? `In the live page, typing "${q}" and submitting produced ${n.meta.method} ${n.meta.url.replace(/^https?:\/\/[^/]+/i, '')} (HTTP ${n.meta.status ?? 'pending'}). ${behavior.initialTextChanged ? 'The visible page text changed afterwards.' : 'The visible page text stayed the same, so results may be subtle, absent, or rendered later.'}`
          : `In the live page, typing "${q}" and submitting caused no XHR/fetch request. ${behavior.initialTextChanged ? 'The page text did change, which points to client-side filtering or rendering.' : 'The page did not visibly change, so the probe may have used the wrong trigger or data source.'}`;
        addStep('Running page behavior observed in a headless browser', detail, [...network.slice(0, 2), after, ...screenshots.filter((e) => e.meta?.step === 'after-submit')]);
      } else if (screenshots.length) {
        addStep(
          'Live page reached, but the feature was not triggered',
          behavior.reason || 'The probe loaded the page and saved a screenshot, but it did not find a matching input it could safely use. Read the page screenshot to check for a login wall, a different label, or a landing screen.',
          screenshots.slice(0, 2),
        );
      }
    }
    if (flow.length === 0) {
      if (evidence[0]) {
        addStep(
          'Strongest available clue',
          `${evidence[0].title} at ${shortLoc(evidence[0])}: ${evidence[0].explanation} This is a lead, not a confirmed end-to-end flow.`,
          [evidence[0]],
        );
      } else {
        addStep(
          'No feature-specific flow was established',
          `No matching code, runtime observation, or strong clue was found for "${featureShort}". Try another name for the feature, a deeper scan (--depth deep), or a runtime probe (--url).`,
          [],
        );
      }
    }
  }

  // ── Confidence ─────────────────────────────────────────────────────────────
  const reasons = [];
  let level = 'low';
  if (isNative) {
    if (nativeDefined.length > 0 && (disasm.length > 0 || nativeStrings.length > 0)) {
      level = 'medium';
      reasons.push('The binary defines symbol(s) that match the feature keywords.');
      if (disasm.length) reasons.push('Glassbox captured disassembly for at least one matching symbol.');
      if (nativeStrings.length) reasons.push('Readable strings with feature keywords were also found.');
    } else if (nativeStrings.length + nativeSymbols.length >= 3) {
      level = 'low';
      reasons.push('Only scattered strings or symbols matched; no clear code path was confirmed.');
    } else {
      reasons.push('Little or no direct evidence matched the feature keywords.');
    }
    reasons.push('Native analysis is static only; the binary was not executed, so runtime behavior is unverified.');
  } else {
    const bothSidesApi = apiCalls.length > 0 && apiDefs.length > 0;
    const crossLayer = ipcLinked.length > 0 && (ui.length + handlers.length + api.length > 0);
    if ((runtimeObserved && (networkObserved || substanialStatic >= 2)) || (bothSidesApi && (ui.length + handlers.length + ipcLinked.length > 0)) || crossLayer) {
      level = 'high';
      if (runtimeObserved) reasons.push('A live browser probe loaded the page and observed the interaction' + (networkObserved ? ', including the network request it made.' : '.'));
      if (bothSidesApi) reasons.push('Static code shows both the client request and the server route for the flow.');
      if (ipcLinked.length) reasons.push(`IPC channel "${ipcLinked[0].meta.channel}" is called from the renderer and handled in the main process.`);
      if (ui.length && handlers.length) reasons.push('Both the interface control and its handler were found in code.');
    } else if (substanialStatic >= 2 || runtimeObserved || interactionObserved) {
      level = 'medium';
      if (substanialStatic >= 2) reasons.push(`Multiple static clues point to the feature (${substanialStatic} strong signals across UI, handlers, API, IPC, or storage).`);
      if (runtimeObserved) reasons.push('A live browser probe observed the page or its interaction, but the full chain is not confirmed in code.');
    } else if (evidence.length > 0) {
      level = 'low';
      reasons.push('Only weak or isolated clues were found; they point at the feature but do not show a complete flow.');
    } else {
      level = 'low';
      reasons.push('No direct evidence matched the question.');
    }
    if (!behaviorRan) reasons.push('Runtime behavior was not probed, so the confidence rests on static evidence only.');
    if (apiCalls.length && !apiDefs.length) reasons.push('The client call was found, but its server handler was not in the scanned files.');
  }

  // ── Limitations ────────────────────────────────────────────────────────────
  const limitations = [];
  if (!behavior.ran) {
    limitations.push(behavior.reason || 'Runtime behavior was not probed.');
  } else if (behavior.reason) {
    limitations.push(behavior.reason);
  }
  if (behavior?.limitations?.length) limitations.push(...behavior.limitations);
  if (isNative) {
    limitations.push('Native binaries are inspected statically only. Glassbox does not execute them, and strings, symbols, or disassembly excerpts do not prove runtime behavior.');
    if (target.details?.format === 'PE' || target.details?.format === 'Mach-O') {
      limitations.push('Symbol and disassembly availability depends on the binary having a usable symbol table and on objdump, otool, or nm being installed.');
    }
  }
  if (target.type === 'asar' || target.type === 'electron' || target.type === 'asar') {
    if (target.details?.container === 'asar') limitations.push('Files inside the ASAR archive were read in place. Native modules, unpacked payloads, and runtime state were not inspected.');
  }
  if (isElectron && !ipcLinked.length && substanialStatic > 0) {
    limitations.push('No complete ipcRenderer → ipcMain channel pair was linked. Some Electron logic may run in the renderer, use dynamic channel names, or live in unscanned files.');
  }
  if (!isNative) {
    if (apiCalls.length && !apiDefs.length) limitations.push('The front-end API call was found, but no matching server route definition was in the scanned files. The backend may be a separate project or service.');
    if (apiDefs.length && !apiCalls.length) limitations.push('A server route was found, but no matching client call was in the scanned files. The caller may be in another target or build a request dynamically.');
    if (feature.source === 'fallback') limitations.push(`The question has no built-in synonym entry, so Glassbox searched for these literal terms: ${feature.keywords.join(', ')}. Different naming in the target would be missed.`);
  }
  limitations.push(...scanLimitations);
  if (depth !== 'deep' && !isNative) limitations.push('This was a ' + depth + ' scan. Use --depth deep to read more files and larger bundles.');
  if (target.type === 'web' && staticFileCount === 0) limitations.push('Only the running page was inspected. Its server code, data sources, and client bundle internals were not analyzed statically.');
  if (!behaviorRan && !isNative && !behavior.reason) limitations.push('No runtime probe ran. Use --url <app-url> to observe the feature in a headless browser.');
  const dedupLimitations = uniqStrings(limitations);

  const allWarnings = uniqStrings([...staticWarnings, ...(behavior?.warnings || [])]);

  // ── Recreation guide ───────────────────────────────────────────────────────
  const recreation = buildRecreation({
    target, feature, evidence, facts, behavior, isNative, isElectron,
    apiCalls, apiDefs, api, ipcLinked, ipcBridge, ipcUnlinked, ipcAll, ui, handlers, storage, network, dom, screenshots,
    nativeStrings, nativeSymbols, nativeDefined, disasm, runtimeObserved, noEvidence, strongStatic,
  });

  return {
    summary,
    flow,
    confidence: { level, reasons: uniqStrings(reasons) },
    limitations: dedupLimitations,
    warnings: allWarnings,
    recreation,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Recreation guide builders
// ─────────────────────────────────────────────────────────────────────────────

function searchServiceEsm() {
  return [
    '// Clean-room starter: a small search service with no framework dependencies.',
    '// Replace the in-memory documents with your real data source (files, DB, or API).',
    'export function createSearchService(documents) {',
    '  const index = documents.map((doc) => ({',
    '    ...doc,',
    '    haystack: (doc.title + " " + doc.body).toLowerCase(),',
    '  }));',
    '',
    '  return async function search(query) {',
    '    const terms = String(query).toLowerCase().split(/\\s+/).filter(Boolean).slice(0, 8);',
    '    if (terms.length === 0) return [];',
    '    return index',
    '      .map((doc) => {',
    '        let score = 0;',
    '        for (const term of terms) {',
    '          if (doc.title.toLowerCase().includes(term)) score += 3;',
    '          if (doc.haystack.includes(term)) score += 1;',
    '        }',
    '        return { doc, score };',
    '      })',
    '      .filter((hit) => hit.score > 0)',
    '      .sort((a, b) => b.score - a.score)',
    '      .slice(0, 20)',
    '      .map(({ doc }) => ({',
    '        id: doc.id,',
    '        title: doc.title,',
    '        url: doc.url ?? null,',
    '        snippet: doc.body.slice(0, 140),',
    '      }));',
    '  };',
    '}',
    '',
  ].join('\n');
}

function searchServiceCjs() {
  return [
    '// Clean-room starter: a small search service with no framework dependencies.',
    '// Replace the in-memory documents with your real data source.',
    'function createSearchService(documents) {',
    '  const index = documents.map((doc) => ({',
    '    ...doc,',
    '    haystack: (doc.title + " " + doc.body).toLowerCase(),',
    '  }));',
    '',
    '  return async function search(query) {',
    '    const terms = String(query).toLowerCase().split(/\\s+/).filter(Boolean).slice(0, 8);',
    '    if (terms.length === 0) return [];',
    '    return index',
    '      .map((doc) => {',
    '        let score = 0;',
    '        for (const term of terms) {',
    '          if (doc.title.toLowerCase().includes(term)) score += 3;',
    '          if (doc.haystack.includes(term)) score += 1;',
    '        }',
    '        return { doc, score };',
    '      })',
    '      .filter((hit) => hit.score > 0)',
    '      .sort((a, b) => b.score - a.score)',
    '      .slice(0, 20)',
    '      .map(({ doc }) => ({ id: doc.id, title: doc.title, url: doc.url ?? null, snippet: doc.body.slice(0, 140) }));',
    '  };',
    '}',
    '',
    'module.exports = { createSearchService };',
    '',
  ].join('\n');
}

function genericServiceSkeleton(feature, channelOrRoute = '') {
  const label = lowerLabel(feature);
  const ident = camelFromSlug(feature.key);
  return [
    `// Clean-room starter for the ${label} feature.`,
    "// Replace the sample data and the TODO with rules you confirm from the target's behavior.",
    `export function create${pascalFromSlug(feature.key)}Service({ store }) {`,
    '  return {',
    '    async run(input) {',
    '      const payload = input && typeof input === "object" ? input : { value: input };',
    '      // 1. Validate the input. Reject empty values and cap lengths.',
    '      // 2. Apply the domain rule for this feature.',
    '      // 3. Save or fetch state through "store".',
    '      // 4. Return plain, serializable data.',
    '      void store;',
    `      void payload; // ${channelOrRoute || `implement ${label} here`}`,
    '      return { ok: true, items: [] };',
    '    },',
    '  };',
    '}',
    '',
    `// TODO: replace this stub with the ${label} logic you observed.`,
    '',
  ].join('\n');
}

function buildRecreation(ctx) {
  const {
    target, feature, evidence, behavior, isNative, isElectron, apiCalls, apiDefs, ipcLinked, ipcBridge, ipcUnlinked, ipcAll,
    ui, handlers, storage, network, dom, screenshots, nativeStrings, nativeDefined, disasm, runtimeObserved, noEvidence, strongStatic,
  } = ctx;
  const label = lowerLabel(feature);
  const slug = slugify(feature.key || 'feature', 28) || 'feature';
  const ident = camelFromSlug(feature.key);
  const isSearch = feature.key === 'search';
  const titleSuffix = isSearch ? 'search' : label;
  const evidenceRef = (list, n = 3) => {
    const picked = uniqEvidence(list).slice(0, n);
    return picked.length ? ` Based on evidence ${picked.map((e) => e.id).join(', ')}.` : '';
  };

  // API details from static evidence or runtime network observations.
  const apiSource = apiCalls[0] || apiDefs[0] || null;
  const netSource = network.find((e) => e.meta?.method && !/\/(?:index\.html)?$/.test(e.meta.url)) || network[0] || null;
  let apiPath = apiSource?.meta?.api?.endpointPath || null;
  let apiMethod = apiSource?.meta?.api?.method || null;
  if (!apiPath && netSource) {
    try {
      const u = new URL(netSource.meta.url, 'http://localhost');
      apiPath = u.pathname;
      apiMethod = netSource.meta.method;
    } catch { /* fall through */ }
  }
  if (apiPath && !apiPath.startsWith('/')) apiPath = '/' + apiPath;
  if (!apiPath && !netSource) apiPath = `/api/${slug}`;
  apiMethod = safeMethod(apiMethod || 'GET');
  apiPath = safeApiPath(apiPath, slug);
  const hasBackend = Boolean(apiCalls.length || apiDefs.length || network.length);
  const netQuery = netSource?.meta?.url && /\?/.test(netSource.meta.url) ? netSource.meta.url.split('?')[1]?.split('&')[0] : null;

  // IPC details.
  const ipcSource = ipcLinked[0] || ipcBridge[0] || ipcUnlinked[0] || null;
  const channel = ipcSource?.meta?.channel || (isSearch ? 'search-files' : `${slug}:run`);
  let apiName = ipcBridge[0]?.meta?.apiName || 'featureBridge';
  if (!/^[A-Za-z_$][\w$]*$/.test(apiName)) apiName = 'featureBridge';
  const bridgeMethod = isSearch ? 'search' : ident;
  const ipcRelevant = isElectron && (ipcAll.length > 0 || (target.type === 'asar' || target.type === 'electron'));

  // ── Native target → equivalent JS/Node design ─────────────────────────────
  if (isNative) {
    const fmt = target.details?.format || 'native';
    const symbols = nativeDefined.slice(0, 3).map((e) => e.meta.symbol);
    const overview = `The target is a ${fmt} binary, so Glassbox cannot show its source. This clean-room plan rebuilds a similar ${titleSuffix} feature in JavaScript/Node using the behavior and clues found, not the binary's code.${symbols.length ? ` The binary's matching symbols (${symbols.map((s) => `"${truncate(s, 50)}"`).join(', ')}) suggest the feature is a local operation; start with the core service below and keep it independent from any interface.` : ' With only string-level clues, first define the behavior you need in tests, then build the same slice in JavaScript.'}`;
    const steps = [
      { title: 'Define the contract from evidence', detail: `Write down the input, output, and failure cases you can support with evidence.${nativeStrings.length ? ` The literal "${truncate(compactWhitespace(nativeStrings[0].snippet).replace(/^"|"$/g, ''), 70)}" at ${nativeStrings[0].location} is a clue about messages or data the feature uses.` : ''} Treat unknown details as questions to test in a disassembler or by observing the app, not as facts.` },
      { title: 'Build a pure core service', detail: isSearch ? 'Put normalization, matching, ranking, and result limits in a plain module with no UI or I/O. For search, return stable items with id, title, url, and snippet; cap results and query length.' : `Put validation, the domain rule, and persistence behind one service function. Keep it free of UI and transport code so it can be tested in isolation.` },
      { title: 'Add a thin interface', detail: isSearch ? 'Expose the service through a small HTTP endpoint or CLI command. Validate and trim the query, enforce a maximum length, and return { items } JSON. Add rate limiting and timeouts if callers are remote.' : 'Expose the service through an HTTP endpoint, CLI command, or Electron IPC channel. Validate all inputs at the boundary and return plain JSON.' },
      { title: 'Connect a real data source', detail: isSearch ? 'Replace the sample documents with files, a database, or an external index. If the data changes, update the index incrementally or rebuild it on a schedule. Keep the ranking deterministic and test empty and no-match cases.' : 'Connect the storage or external API the feature needs. Keep credentials on the server and never in a renderer or command-line argument.' },
      { title: 'Test behavior, not strings', detail: isSearch ? 'Cover empty query, punctuation, case-insensitivity, multi-word queries, ranking order, result limits, and large inputs. Add one end-to-end test through the interface you chose.' : 'Cover valid input, empty input, malformed input, boundary sizes, and the main failure mode. Add one end-to-end test through the chosen interface.' },
    ];
    const files = [
      { path: `src/${slug}.js`, description: isSearch ? 'Core search service with ranking and limits.' : `Core ${label} service skeleton.`, code: isSearch ? searchServiceEsm() : genericServiceSkeleton(feature) },
      ...(isSearch ? [{
        path: `server/${slug}-route.js`, description: 'Express route exposing the service over HTTP.',
        code: [
          "import express from 'express';",
          `import { createSearchService } from '../src/${slug}.js';`,
          '',
          'export function createSearchRouter({ documents }) {',
          '  const router = express.Router();',
          '  const search = createSearchService(documents);',
          `  router.${apiMethod.toLowerCase()}(${JSON.stringify(apiPath)}, async (req, res) => {`,
          `    const raw = ${apiMethod === 'GET' ? 'req.query.q' : 'req.body && req.body.query'};`,
          '    const query = String(raw ?? "").trim().slice(0, 200);',
          '    if (!query) return res.json({ items: [] });',
          '    try {',
          '      res.json({ items: await search(query) });',
          '    } catch (error) {',
          '      console.error("search failed", error);',
          '      res.status(500).json({ error: "Search failed" });',
          '    }',
          '  });',
          '  return router;',
          '}',
          '',
        ].join('\n'),
      }] : []),
    ];
    return {
      title: `Recreate a similar ${titleSuffix} feature in JavaScript`,
      overview,
      steps,
      checklist: [
        'I wrote down the observable behavior and open questions before coding.',
        isSearch ? 'Empty, no-match, multi-word, and long queries behave predictably.' : 'Invalid and oversized inputs fail safely with a clear error.',
        'The core logic has tests and does not depend on the UI.',
        'Secrets and privileged calls stay on the server or main process.',
        'The implementation is original clean-room code; no decompiled code or assets were copied.',
      ],
      files,
    };
  }

  // ── Electron with IPC bridge ──────────────────────────────────────────────
  if (ipcRelevant) {
    const channelLiteral = JSON.stringify(channel);
    const apiNameLiteral = JSON.stringify(apiName);
    const bridgeLiteral = JSON.stringify(bridgeMethod);
    const overview = `This plan follows the layer boundary seen in ${target.name}: renderer UI → preload bridge → main process${isSearch ? ', with the search core kept in its own module' : ''}. Use a narrow IPC channel${ipcLinked.length || ipcBridge.length ? ` (the inspected app used "${channel}")` : ''}, validate every argument in the main process, and keep the renderer sandboxed.${evidenceRef([...ipcLinked, ...ipcBridge, ...ui, ...handlers], 3)} The starter code is clean-room and does not copy the target.`;
    const steps = [];
    if (isSearch) {
      steps.push(
        { title: 'Write down the IPC contract', detail: `Channel "${channel}" carries the ${label} action. Decide that the renderer sends one trimmed query string (max 200 characters) and the main process returns { items: [{ id, title, url, snippet }] } or { items: [], error }. Keep the channel name in one shared constants module so preload and main cannot drift apart.` },
        { title: 'Build the renderer UI', detail: 'Use a real <form> with a <label>, an <input type="search">, a status region with aria-live="polite", and a results list. Disable duplicate submits while a request is in flight. Render result titles and snippets with textContent (never innerHTML) and show clear empty, loading, and error states.' },
        { title: 'Expose one narrow function from preload', detail: `Use contextBridge.exposeInMainWorld(${apiNameLiteral}, { ${bridgeMethod}: (query) => ipcRenderer.invoke(${channelLiteral}, query) }). Do not expose ipcRenderer itself. Expose only the functions the page needs.` },
        { title: 'Handle the request in the main process', detail: `Register ipcMain.handle(${channelLiteral}, …) once after app.whenReady(). Coerce and trim the argument, reject non-strings and oversized input, call the service, and return plain JSON. Wrap failures so the renderer gets a useful error instead of an unhandled rejection. If the feature needs privileged access, keep it here.` },
        { title: 'Keep search logic in a pure service', detail: 'Build an index from your data source at startup and search it in a plain module. Score title matches above body matches, deduplicate, cap results (for example 20), and return short snippets. If data changes, update or rebuild the index explicitly.' },
        { title: 'Harden the BrowserWindow', detail: 'Set contextIsolation: true, nodeIntegration: false, and sandbox: true; load only local content; add a Content-Security-Policy; validate the sender frame if the channel is sensitive; and never pass raw renderer input to a shell, filesystem path, or SQL query.' },
        { title: 'Test each layer', detail: 'Unit-test the search service for empty queries, ranking, limits, and no-match cases. Test the main handler with a fake event. Add a Playwright Electron test that launches the app, fills the search box, presses Enter, and asserts the results and the IPC response.' },
      );
    } else {
      steps.push(
        { title: 'Write down the IPC contract', detail: `Channel "${channel}" carries the ${label} action. Define the exact payload shape and return shape, validate them on both sides, and keep the channel name in one shared constants module.` },
        { title: 'Build the renderer UI', detail: 'Create a focused form or panel with labelled controls, a busy state, and an aria-live region for results or errors. Render untrusted values with textContent. Keep network and filesystem work out of the renderer.' },
        { title: 'Expose one narrow function from preload', detail: `Use contextBridge.exposeInMainWorld(${apiNameLiteral}, { ${bridgeMethod}: (payload) => ipcRenderer.invoke(${channelLiteral}, payload) }). Do not expose ipcRenderer or generic send/invoke helpers.` },
        { title: 'Implement the main-process handler', detail: `Register ipcMain.handle(${channelLiteral}, …) once after app.whenReady(). Validate the payload, call the core service, enforce limits and timeouts, and return serializable data. Convert thrown errors into a predictable error shape.` },
        { title: 'Build the core service', detail: `Put the ${label} rules in a separate module with an explicit input/output contract. Inject storage or network clients so the service can be tested without Electron.` },
        { title: 'Harden the BrowserWindow', detail: 'Use contextIsolation: true, nodeIntegration: false, and sandbox: true; load local content only; add a CSP; and never pass renderer input to a shell or raw query.' },
        { title: 'Test each layer', detail: 'Unit-test the service, test the handler with a fake event, and add a Playwright Electron test that drives the UI and checks the result.' },
      );
    }
    const mainCode = isSearch
      ? [
        "const { app, BrowserWindow, ipcMain } = require('electron');",
        "const path = require('node:path');",
        "const { createSearchService } = require('./search-service.cjs');",
        '',
        `const CHANNEL = ${channelLiteral};`,
        'const search = createSearchService([',
        "  { id: '1', title: 'Example document', body: 'Replace these rows with your real data source.' },",
        "  { id: '2', title: 'Second example', body: 'Search ranks title matches above body matches.' },",
        ']);',
        '',
        'function createWindow() {',
        '  const win = new BrowserWindow({',
        '    width: 1100,',
        '    height: 760,',
        '    webPreferences: {',
        "      preload: path.join(__dirname, 'preload.cjs'),",
        '      contextIsolation: true,',
        '      nodeIntegration: false,',
        '      sandbox: true,',
        '    },',
        '  });',
        "  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));",
        '}',
        '',
        'ipcMain.handle(CHANNEL, async (_event, rawQuery) => {',
        '  if (typeof rawQuery !== "string") return { items: [], error: "Invalid query" };',
        '  const query = rawQuery.trim().slice(0, 200);',
        '  if (!query) return { items: [] };',
        '  try {',
        '    return { items: await search(query) };',
        '  } catch {',
        '    return { items: [], error: "Search failed" };',
        '  }',
        '});',
        '',
        'app.whenReady().then(createWindow);',
        "app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });",
        '',
      ].join('\n')
      : [
        "const { app, BrowserWindow, ipcMain } = require('electron');",
        "const path = require('node:path');",
        `const { create${pascalFromSlug(feature.key)}Service } = require('./${slug}-service.cjs');`,
        '',
        `const CHANNEL = ${channelLiteral};`,
        `const service = create${pascalFromSlug(feature.key)}Service({ store: null });`,
        '',
        'function createWindow() {',
        '  const win = new BrowserWindow({',
        '    width: 1100, height: 760,',
        "    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },",
        '  });',
        "  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));",
        '}',
        '',
        'ipcMain.handle(CHANNEL, async (_event, payload) => {',
        '  try {',
        '    return await service.run(payload);',
        '  } catch {',
        '    return { ok: false, error: "Feature failed" };',
        '  }',
        '});',
        '',
        'app.whenReady().then(createWindow);',
        "app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });",
        '',
      ].join('\n');
    const preloadCode = [
      "const { contextBridge, ipcRenderer } = require('electron');",
      '',
      `contextBridge.exposeInMainWorld(${apiNameLiteral}, {`,
      isSearch
        ? `  ${bridgeLiteral}: (query) => ipcRenderer.invoke(${channelLiteral}, String(query ?? '')),`
        : `  ${bridgeLiteral}: (payload) => ipcRenderer.invoke(${channelLiteral}, payload),`,
      '});',
      '',
    ].join('\n');
    const rendererCode = isSearch
      ? [
        '// Clean-room renderer starter. It talks only to the narrow preload API.',
        "const form = document.querySelector('#search-form');",
        "const input = document.querySelector('#search-input');",
        "const list = document.querySelector('#search-results');",
        "const status = document.querySelector('#search-status');",
        '',
        'let requestId = 0;',
        '',
        "form.addEventListener('submit', async (event) => {",
        '  event.preventDefault();',
        '  const query = input.value.trim();',
        '  if (!query) {',
        '    list.replaceChildren();',
        "    status.textContent = 'Type something to search.';",
        '    return;',
        '  }',
        '  const mine = ++requestId;',
        "  status.textContent = 'Searching…';",
        `  const result = await window.${apiName}.${bridgeMethod}(query);`,
        '  if (mine !== requestId) return; // ignore stale responses',
        '  if (result.error) {',
        '    list.replaceChildren();',
        "    status.textContent = 'Search failed. Try again.';",
        '    return;',
        '  }',
        "  status.textContent = result.items.length ? result.items.length + ' result(s)' : 'No matches.';",
        '  list.replaceChildren(...result.items.map(renderItem));',
        '});',
        '',
        'function renderItem(item) {',
        "  const li = document.createElement('li');",
        "  const heading = document.createElement('strong');",
        '  heading.textContent = item.title;',
        '  const snippet = document.createElement(\'p\');',
        '  snippet.textContent = item.snippet ?? \'\';',
        '  li.append(heading, snippet);',
        '  return li;',
        '}',
        '',
      ].join('\n')
      : [
        `// Clean-room renderer starter. Calls only window.${apiName}.${bridgeMethod}.`,
        "const form = document.querySelector('#feature-form');",
        "const status = document.querySelector('#feature-status');",
        "const output = document.querySelector('#feature-output');",
        '',
        "form.addEventListener('submit', async (event) => {",
        '  event.preventDefault();',
        '  const data = Object.fromEntries(new FormData(form));',
        "  status.textContent = 'Working…';",
        `  const result = await window.${apiName}.${bridgeMethod}(data);`,
        '  if (result.error) {',
        "    status.textContent = result.error;",
        '    return;',
        '  }',
        "  status.textContent = 'Done.';",
        "  output.textContent = JSON.stringify(result, null, 2);",
        '});',
        '',
      ].join('\n');
    const serviceCode = isSearch
      ? searchServiceCjs()
      : [
        `// Clean-room starter for the ${label} feature. Replace TODO with rules you confirm.`,
        `function create${pascalFromSlug(feature.key)}Service({ store }) {`,
        '  return {',
        '    async run(input) {',
        '      void store;',
        '      void input;',
        `      // TODO: validate input, apply the ${label} rule, persist if needed.`,
        '      return { ok: true, data: null };',
        '    },',
        '  };',
        '}',
        '',
        `module.exports = { create${pascalFromSlug(feature.key)}Service };`,
        '',
      ].join('\n');
    return {
      title: `Recreate a similar ${titleSuffix} feature in Electron`,
      overview,
      steps,
      checklist: [
        'The channel name and payload shape are defined in one place.',
        'Preload exposes only named functions; ipcRenderer is not exposed to the page.',
        'Main-process handlers validate input and return serializable results.',
        // eslint-disable-next-line no-useless-escape
        'BrowserWindow uses contextIsolation: true, nodeIntegration: false, and sandbox: true.',
        'Renderer output is inserted with textContent, not innerHTML.',
        isSearch ? 'Stale responses are ignored and empty, loading, and error states are visible.' : 'Errors are surfaced to the user without crashing the renderer.',
        'Unit tests cover the service, and an end-to-end test drives the real UI.',
      ],
      files: [
        { path: 'electron/main.cjs', description: 'Main process: window creation and IPC handler.', code: mainCode },
        { path: 'electron/preload.cjs', description: 'Preload: one narrow API exposed through contextBridge.', code: preloadCode },
        { path: `electron/${slug}-service.cjs`, description: isSearch ? 'Pure search core used by the main process.' : 'Pure feature core used by the main process.', code: serviceCode },
        { path: `renderer/${slug}.js`, description: 'Renderer module: form, IPC call, and safe rendering.', code: rendererCode },
      ],
    };
  }

  // ── Web app with an HTTP API (static or observed at runtime) ───────────────
  if (hasBackend) {
    const endpointLiteral = JSON.stringify(apiPath);
    const methodLower = apiMethod.toLowerCase();
    const overview = `The evidence points to a client/server split: the interface sends ${apiMethod} ${apiPath}${apiCalls.length && apiDefs.length ? ' and a server route answers it' : ' (or the running page made an equivalent request)'}. This clean-room plan rebuilds that shape with a small browser module, an Express-style route, and a pure service.${evidenceRef([...apiCalls, ...apiDefs, ...network, ...ui], 3)} Replace sample data and names with your own.`;
    const steps = [];
    if (isSearch) {
      steps.push(
        { title: 'Start with the interface', detail: 'Create a real <form> with a labelled <input type="search">, a results list, and an aria-live status region. On submit, trim the query, reject empty input, and show loading, empty, error, and result states. Render results with textContent, not innerHTML.' },
        { title: 'Send one clear request', detail: `The inspected flow uses ${apiMethod} ${apiPath}${netSource ? ' at runtime' : ''}. Encode the query with URLSearchParams (or a JSON body for non-GET methods) and treat non-2xx responses as errors. Cancel or ignore stale requests so slow responses cannot overwrite newer ones.` },
        { title: 'Validate at the route boundary', detail: `Define the ${apiMethod} ${apiPath} route with Express or your framework. Trim the query, cap it at 200 characters, return { items: [] } for empty input, cap result counts, and return a stable error shape on failure. Add a simple rate limit if the endpoint is public.` },
        { title: 'Put matching logic in a service', detail: 'Keep normalization, matching, ranking, and result shaping in a pure module. For a first version, case-insensitive term matching with a higher weight for title hits is enough. Swap the data source later without touching the route or UI.' },
        { title: 'Test the contract', detail: 'Unit-test the service for empty, punctuation, multi-word, no-match, and ranking cases. Test the route with an HTTP request (including overlong queries). Add one browser test that types a query, submits, and checks the rendered result and network response.' },
      );
    } else {
      steps.push(
        { title: 'Build the interface', detail: `Create a focused UI with labelled inputs, a busy state, and an aria-live area for results or errors. Keep privileged work on the server.${ui.length ? ` The original interface triggered this flow from ${shortLoc(ui[0])}.` : ''}` },
        { title: 'Call the endpoint', detail: `Send ${apiMethod} ${apiPath} with a validated payload. Handle non-2xx responses, timeouts, and stale responses. Keep the URL in one configuration constant.` },
        { title: 'Validate at the route boundary', detail: `Define ${apiMethod} ${apiPath}, validate every field, cap sizes, and return a predictable JSON shape. Do not trust client-side checks.` },
        { title: 'Implement the core service', detail: `Keep the ${label} rules in a pure module behind a small interface. Inject storage or external clients so the logic is testable and can be swapped later.` },
        { title: 'Test the contract', detail: 'Cover valid input, empty input, malformed input, and boundary sizes in service tests. Test the route over HTTP and add one browser flow test.' },
      );
    }
    const clientCode = isSearch
      ? [
        '// Clean-room browser starter for the search UI.',
        `const API_ENDPOINT = ${endpointLiteral};`,
        "const form = document.querySelector('#search-form');",
        "const input = document.querySelector('#search-input');",
        "const results = document.querySelector('#search-results');",
        "const status = document.querySelector('#search-status');",
        '',
        'let activeRequest = 0;',
        '',
        "form.addEventListener('submit', async (event) => {",
        '  event.preventDefault();',
        '  const query = input.value.trim();',
        '  if (!query) {',
        '    results.replaceChildren();',
        "    status.textContent = 'Type something to search.';",
        '    return;',
        '  }',
        '  const mine = ++activeRequest;',
        "  status.textContent = 'Searching…';",
        '  try {',
        apiMethod === 'GET'
          ? '    const params = new URLSearchParams({ q: query });\n    const response = await fetch(API_ENDPOINT + "?" + params.toString());'
          : `    const response = await fetch(API_ENDPOINT, {\n      method: ${JSON.stringify(apiMethod)},\n      headers: { "Content-Type": "application/json" },\n      body: JSON.stringify({ query }),\n    });`,
        '    if (!response.ok) throw new Error("HTTP " + response.status);',
        '    const data = await response.json();',
        '    if (mine !== activeRequest) return; // a newer search replaced this one',
        '    const items = Array.isArray(data.items) ? data.items : [];',
        "    status.textContent = items.length ? items.length + ' result(s)' : 'No matches.';",
        '    results.replaceChildren(...items.map(renderResult));',
        '  } catch (error) {',
        '    if (mine !== activeRequest) return;',
        '    results.replaceChildren();',
        "    status.textContent = 'Search failed. Check your connection and try again.';",
        '    console.error(error);',
        '  }',
        '});',
        '',
        'function renderResult(item) {',
        "  const li = document.createElement('li');",
        "  const title = document.createElement('strong');",
        '  title.textContent = item.title;',
        "  const snippet = document.createElement('p');",
        "  snippet.textContent = item.snippet ?? '';",
        '  li.append(title, snippet);',
        '  return li;',
        '}',
        '',
      ].join('\n')
      : [
        '// Clean-room browser starter for the feature UI.',
        `const API_ENDPOINT = ${endpointLiteral};`,
        "const form = document.querySelector('#feature-form');",
        "const status = document.querySelector('#feature-status');",
        "const output = document.querySelector('#feature-output');",
        '',
        "form.addEventListener('submit', async (event) => {",
        '  event.preventDefault();',
        '  const payload = Object.fromEntries(new FormData(form));',
        "  status.textContent = 'Working…';",
        '  try {',
        apiMethod === 'GET'
          ? '    const params = new URLSearchParams(payload);\n    const response = await fetch(API_ENDPOINT + "?" + params.toString());'
          : `    const response = await fetch(API_ENDPOINT, {\n      method: ${JSON.stringify(apiMethod)},\n      headers: { "Content-Type": "application/json" },\n      body: JSON.stringify(payload),\n    });`,
        '    if (!response.ok) throw new Error("HTTP " + response.status);',
        '    const data = await response.json();',
        "    status.textContent = 'Done.';",
        '    output.textContent = JSON.stringify(data, null, 2);',
        '  } catch (error) {',
        "    status.textContent = 'Request failed. Try again.';",
        '    console.error(error);',
        '  }',
        '});',
        '',
      ].join('\n');
    const routeCode = isSearch
      ? [
        "import express from 'express';",
        `import { createSearchService } from './${slug}-service.js';`,
        '',
        'export function createSearchRouter({ documents }) {',
        '  const router = express.Router();',
        '  const search = createSearchService(documents);',
        `  router.${methodLower}(${endpointLiteral}, async (req, res) => {`,
        `    const raw = ${apiMethod === 'GET' ? 'req.query.q' : 'req.body && req.body.query'};`,
        '    const query = String(raw ?? "").trim().slice(0, 200);',
        '    if (!query) return res.json({ items: [] });',
        '    try {',
        '      const items = await search(query);',
        '      res.json({ items });',
        '    } catch (error) {',
        '      console.error("search failed", error);',
        '      res.status(500).json({ error: "Search failed" });',
        '    }',
        '  });',
        '  return router;',
        '}',
        '',
      ].join('\n')
      : [
        "import express from 'express';",
        `import { create${pascalFromSlug(feature.key)}Service } from './${slug}-service.js';`,
        '',
        `export function create${pascalFromSlug(feature.key)}Router({ store }) {`,
        '  const router = express.Router();',
        `  const service = create${pascalFromSlug(feature.key)}Service({ store });`,
        `  router.${methodLower}(${endpointLiteral}, async (req, res) => {`,
        `    const input = ${apiMethod === 'GET' ? 'req.query' : 'req.body'};`,
        '    try {',
        '      const result = await service.run(input);',
        '      res.json(result);',
        '    } catch (error) {',
        '      console.error(error);',
        '      res.status(500).json({ ok: false, error: "Feature failed" });',
        '    }',
        '  });',
        '  return router;',
        '}',
        '',
      ].join('\n');
    const files = [
      { path: `public/${slug}.js`, description: 'Browser module: form handling, request, and safe rendering.', code: clientCode },
      { path: `server/${slug}-route.js`, description: `Express route for ${apiMethod} ${apiPath}.`, code: routeCode },
      { path: `server/${slug}-service.js`, description: isSearch ? 'Pure search service with ranking and limits.' : `Core ${label} service skeleton.`, code: isSearch ? searchServiceEsm() : genericServiceSkeleton(feature) },
    ];
    if (isSearch) {
      files.push({
        path: `test/${slug}.test.js`, description: 'Service tests using the built-in node:test runner.',
        code: [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          `import { createSearchService } from '../server/${slug}.js';`,
          '',
          'const docs = [',
          "  { id: '1', title: 'Quarterly report', body: 'Revenue grew in every region.' },",
          "  { id: '2', title: 'Hiring plan', body: 'The report recommends two engineers.' },",
          "  { id: '3', title: 'Office notes', body: 'Plants need water.' },",
          '];',
          '',
          "test('empty query returns no results', async () => {",
          '  const search = createSearchService(docs);',
          '  assert.deepEqual(await search("   "), []);',
          '});',
          '',
          "test('title matches rank above body matches', async () => {",
          '  const search = createSearchService(docs);',
          '  const hits = await search("report");',
          "  assert.equal(hits[0].id, '1');",
          '  assert.deepEqual(hits.map((h) => h.id).sort(), [\'1\', \'2\']);',
          '});',
          '',
          "test('unknown terms return no results', async () => {",
          '  const search = createSearchService(docs);',
          '  assert.deepEqual(await search("zebra"), []);',
          '});',
          '',
        ].join('\n'),
      });
    }
    return {
      title: `Recreate a similar ${titleSuffix} feature with a browser UI and API`,
      overview,
      steps,
      checklist: [
        'The user gets clear loading, empty, error, and success states.',
        isSearch ? 'Queries are trimmed, capped, and encoded safely.' : 'Input is validated on both the client and the server.',
        'The service layer is independent from Express and the DOM.',
        'Failures return a stable error shape and do not leak internals.',
        'Tests cover normal, empty, and boundary cases.',
        'The implementation is clean-room code; nothing was copied from the target.',
      ],
      files,
    };
  }

  // ── Client-only feature (no backend clues) ────────────────────────────────
  if (strongStatic > 0 || (noEvidence === false && !isElectron) || runtimeObserved) {
    if (isSearch) {
      const overview = `No API call appeared in the evidence for this target, so the simplest clean-room equivalent keeps search in the browser. Build a normalized index from your own data, score matches, and render results with accessible states. If your data lives on a server, add an API layer later using the server pattern from the API plan.${evidenceRef([...ui, ...handlers, ...dom, ...screenshots], 3)}`;
      const steps = [
        { title: 'Prepare the data', detail: 'Load or define your documents as plain objects with id, title, body, and optional url. Build a lowercase searchable string once per item instead of scanning the DOM.' },
        { title: 'Normalize and match', detail: 'Trim the query, lowercase it, split on whitespace, and cap the number of terms. Score title matches higher than body matches. Filter zero-score rows, sort by score, then by title for stable ordering, and cap the result count.' },
        { title: 'Build the interface', detail: 'Use a real <form> with a labelled <input type="search">, an aria-live status, and a results list. Show helpful empty and no-match messages. Render with textContent; never inject document text as HTML.' },
        { title: 'Keep it responsive', detail: 'Debounce only if you search while typing (about 200 ms). For thousands of documents, move indexing into a Web Worker and keep the main thread free for typing and rendering.' },
        { title: 'Test the behavior', detail: 'Cover empty queries, case differences, punctuation, multiple terms, ranking order, and no-match results. Add a DOM test or a small browser check that submits the form.' },
      ];
      const clientCode = [
        '// Clean-room browser search starter. Replace SAMPLE_DOCUMENTS with your data.',
        'const SAMPLE_DOCUMENTS = [',
        "  { id: '1', title: 'Welcome', body: 'Edit this list or load your own documents.' },",
        "  { id: '2', title: 'Notes', body: 'Search runs locally in the browser.' },",
        '];',
        '',
        'const index = SAMPLE_DOCUMENTS.map((doc) => ({',
        '  ...doc,',
        '  titleLower: doc.title.toLowerCase(),',
        '  bodyLower: doc.body.toLowerCase(),',
        '}));',
        '',
        'export function searchLocal(query) {',
        '  const terms = String(query).toLowerCase().split(/\\s+/).filter(Boolean).slice(0, 8);',
        '  if (terms.length === 0) return [];',
        '  return index',
        '    .map((doc) => {',
        '      let score = 0;',
        '      for (const term of terms) {',
        '        if (doc.titleLower.includes(term)) score += 3;',
        '        if (doc.bodyLower.includes(term)) score += 1;',
        '      }',
        '      return { doc, score };',
        '    })',
        '    .filter((hit) => hit.score > 0)',
        '    .sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title))',
        '    .slice(0, 20)',
        '    .map(({ doc }) => ({ id: doc.id, title: doc.title, snippet: doc.body.slice(0, 140) }));',
        '}',
        '',
        "if (typeof document !== 'undefined') {",
        "  const form = document.querySelector('#search-form');",
        "  const input = document.querySelector('#search-input');",
        "  const list = document.querySelector('#search-results');",
        "  const status = document.querySelector('#search-status');",
        '',
        "  form.addEventListener('submit', (event) => {",
        '    event.preventDefault();',
        '    const query = input.value.trim();',
        '    if (!query) {',
        '      list.replaceChildren();',
        "      status.textContent = 'Type something to search.';",
        '      return;',
        '    }',
        '    const hits = searchLocal(query);',
        "    status.textContent = hits.length ? hits.length + ' result(s)' : 'No matches.';",
        '    list.replaceChildren(...hits.map((hit) => {',
        "      const li = document.createElement('li');",
        "      const title = document.createElement('strong');",
        '      title.textContent = hit.title;',
        "      const snippet = document.createElement('p');",
        '      snippet.textContent = hit.snippet;',
        '      li.append(title, snippet);',
        '      return li;',
        '    }));',
        '  });',
        '}',
        '',
      ].join('\n');
      return {
        title: 'Recreate a similar search feature in the browser',
        overview,
        steps,
        checklist: [
          'Search runs against data prepared up front, not page text.',
          'Empty, loading, no-match, and large-result cases are handled.',
          'Result titles and snippets are inserted with textContent.',
          'Ranking order is deterministic and covered by tests.',
          'The implementation is clean-room code.',
        ],
        files: [
          { path: `public/${slug}.js`, description: 'Local search module and form handler.', code: clientCode },
          {
            path: `test/${slug}.test.js`, description: 'Pure function tests against the exported searchLocal helper.',
            code: [
              "import test from 'node:test';",
              "import assert from 'node:assert/strict';",
              "import { searchLocal } from '../public/search.js';",
              '',
              "test('returns ranked local matches', () => {",
              "  assert.equal(searchLocal('notes')[0].id, '2');",
              "  assert.deepEqual(searchLocal('   '), []);",
              "  assert.deepEqual(searchLocal('zzz'), []);",
              '});',
              '',
            ].join('\n'),
          },
        ],
      };
    }
    const overview = `Glassbox did not find a server request for the ${label} feature, so this plan starts with a client-side module and keeps the transport boundary open. Build the interaction, state, and rules as separate pieces so you can add an API or IPC layer if your version needs one.${evidenceRef([...ui, ...handlers, ...dom, ...screenshots, ...evidence], 3)} This is a clean-room skeleton, not a copy of the target.`;
    const steps = [
      { title: 'Describe the interaction', detail: `Start from what the user can do: which control starts the ${label} flow, what input it takes, what should change on screen, and what errors are possible.${behaviorRan ? ' Use the screenshots and live observations in this case as the baseline.' : ''}` },
      { title: 'Model the state', detail: 'Keep the feature state in one small module: idle, working, success, and error. Keep the rules pure so they can be tested without a browser.' },
      { title: 'Build the interface', detail: 'Add labelled controls and an aria-live status region. Disable duplicate submissions while work is running and render data with textContent.' },
      { title: 'Add the I/O boundary last', detail: 'If the feature needs storage or network access, put it behind one function such as runFeature(payload). That keeps the UI independent and makes it easy to swap in fetch, localStorage, or an IPC call.' },
      { title: 'Test the behavior', detail: 'Write tests for the main path and each failure state. Add one browser test that drives the UI from start to finish.' },
    ];
    return {
      title: `Recreate a similar ${titleSuffix} feature in the browser`,
      overview,
      steps,
      checklist: [
        'The feature has explicit idle, working, success, and error states.',
        'The domain logic is independent from the DOM.',
        'All user-visible values are rendered safely.',
        'At least the main path and one failure path are tested.',
        'The implementation is original clean-room code.',
      ],
      files: [
        { path: `public/${slug}.js`, description: `Client-side ${label} module skeleton.`, code: isSearch ? '' : genericServiceSkeleton(feature) },
      ],
    };
  }

  // ── Not enough evidence: how to get to a recreate plan ─────────────────────
  const overview = `There is not enough evidence yet to describe how "${titleSuffix}" works in this target, so any detailed reconstruction would be a guess. This plan helps you collect the missing facts, then rebuild the feature from observed behavior.${evidenceRef(evidence, 2)}`;
  const steps = [
    { title: 'Collect more evidence first', detail: `Re-run with --depth deep to scan more files${target.type === 'native' ? '' : ', and pass --url <app-url> to observe the running feature in a headless browser'}. If the feature uses a different name, ask with that term (for example "How does indexing work?"). For native targets, a debug build with symbols or a disassembler will reveal function names that strings alone cannot.` },
    { title: 'Write a behavior spec', detail: 'From the evidence you gather, write down the trigger, inputs, outputs, state changes, and failure cases. Keep facts separate from assumptions.' },
    { title: 'Build a thin vertical slice', detail: 'Implement the simplest end-to-end version in your own stack: a UI control, one handler, one service function, and a visible result. Do not copy the target\'s code; match the behavior, not the implementation.' },
    { title: 'Test and compare', detail: 'Write tests for the expected behavior, then run the target and your version side by side to compare edge cases.' },
  ];
  return {
    title: `Recreate a similar ${titleSuffix} feature — evidence first`,
    overview,
    steps,
    checklist: [
      'I collected enough evidence to describe the trigger, inputs, and outputs.',
      'The feature is implemented as original clean-room code.',
      'The main path and at least one failure path are tested.',
    ],
    files: [{ path: `src/${slug}.js`, description: 'Generic service skeleton to fill in after evidence collection.', code: genericServiceSkeleton(feature) }],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Markdown
// ─────────────────────────────────────────────────────────────────────────────

function fenceFor(text) {
  const matches = String(text ?? '').match(/`{3,}/g) || [];
  const len = Math.max(3, ...matches.map((m) => m.length + 1));
  return '`'.repeat(len);
}

function codeFence(text, lang = '') {
  const fence = fenceFor(text);
  return `${fence}${lang}\n${String(text ?? '').trimEnd()}\n${fence}`;
}

function langFor(source) {
  const ext = path.extname(String(source || '').split('↔')[0]).slice(1).toLowerCase();
  const map = { js: 'js', mjs: 'js', cjs: 'js', jsx: 'jsx', ts: 'ts', tsx: 'tsx', html: 'html', htm: 'html', css: 'css', scss: 'css', json: 'json', md: 'md', vue: 'vue', svelte: 'svelte' };
  return map[ext] || '';
}

export function renderMarkdown(c) {
  const lines = [];
  const label = lowerLabel(c.feature);
  lines.push(`# How ${label} works in ${c.target.name}`, '');
  lines.push(`> **Case:** \`${c.id}\`  `);
  lines.push(`> **Generated:** ${c.createdAt}  `);
  lines.push(`> **Target:** ${c.target.name} (${c.target.type}) — \`${c.target.input}\`  `);
  lines.push(`> **Question:** ${c.question}  `);
  lines.push(`> **Confidence:** **${CONFIDENCE_COPY[c.confidence.level] || c.confidence.level}**  `);
  lines.push(`> **Runtime probe:** ${c.behavior.ran ? 'ran' : 'not run'}`, '');
  lines.push('## Summary', '', c.summary, '');
  lines.push('## How it works', '');
  if (c.flow.length === 0) lines.push('_No flow steps were established._', '');
  for (const step of c.flow) {
    lines.push(`${step.order}. **${step.title}**`);
    lines.push(`   ${step.detail}${step.evidenceIds?.length ? ` _(Evidence: ${step.evidenceIds.join(', ')})_` : ''}`);
    lines.push('');
  }
  lines.push('## Evidence', '');
  if (c.evidence.length === 0) lines.push('_No evidence items were collected._', '');
  for (const e of c.evidence) {
    lines.push(`### ${e.id} · ${e.title}`, '');
    lines.push(`**Kind:** ${KIND_LABEL[e.kind] || e.kind} · **Where:** \`${sourceLabel(e)}\` · **Score:** ${e.score}`, '');
    if (e.kind === 'screenshot' && e.file) {
      lines.push(`![${e.title}](${e.file})`, '');
    }
    if (e.snippet) {
      const isDisasm = e.kind === 'disassembly';
      lines.push(codeFence(e.snippet, isDisasm ? 'asm' : e.kind === 'code' || e.kind === 'ipc' ? langFor(e.source) : ''), '');
    }
    lines.push(e.explanation, '');
  }
  lines.push('## Runtime observations', '');
  if (!c.behavior.ran) {
    lines.push(c.behavior.reason || 'The runtime probe did not run.', '');
  } else {
    if (c.behavior.url) lines.push(`- **Page:** ${c.behavior.url}${c.behavior.title ? ` — "${truncate(c.behavior.title, 80)}"` : ''}`);
    for (const o of c.behavior.observations) lines.push(`- **${o.step}:** ${o.detail}`);
    lines.push('');
    if (c.behavior.controls?.length) {
      lines.push('### Controls found', '', '| Kind | Type | Name / placeholder / label | Selector |', '| --- | --- | --- | --- |');
      for (const ctrl of c.behavior.controls) {
        const desc = [ctrl.name, ctrl.placeholder && `placeholder "${ctrl.placeholder}"`, ctrl.label].filter(Boolean).join(' · ') || '—';
        lines.push(`| ${ctrl.role || ctrl.tag} | ${ctrl.type || ''} | ${String(desc).replace(/\|/g, '\\|')} | \`${ctrl.selector}\` |`);
      }
      lines.push('');
    }
    if (c.behavior.network?.length) {
      lines.push('### Network requests observed', '', '| Phase | Method | URL | Status | Type |', '| --- | --- | --- | --- | --- |');
      for (const n of c.behavior.network) lines.push(`| ${n.phase || ''} | ${n.method} | ${String(n.url).replace(/\|/g, '%7C')} | ${n.status ?? 'pending'} | ${n.resourceType} |`);
      lines.push('');
    }
    if (c.behavior.screenshots?.length) {
      lines.push('### Screenshots', '');
      for (const s of c.behavior.screenshots) lines.push(`**${s.caption}** (\`${s.file}\`)`, '', `![${s.caption}](${s.file})`, '');
    } else {
      lines.push('_No screenshots were captured._', '');
    }
  }
  lines.push('## Confidence and limits', '');
  lines.push(`**Confidence: ${CONFIDENCE_COPY[c.confidence.level] || c.confidence.level}**`, '');
  for (const r of c.confidence.reasons) lines.push(`- ${r}`);
  lines.push('', '### Limitations', '');
  if (c.limitations.length) for (const l of c.limitations) lines.push(`- ${l}`);
  else lines.push('- None recorded.');
  lines.push('');
  if (c.warnings?.length) {
    lines.push('### Warnings', '');
    for (const w of c.warnings) lines.push(`- ${w}`);
    lines.push('');
  }
  lines.push('## Recreation guide', '');
  lines.push(c.recreation.overview, '');
  lines.push(`Full clean-room plan with starter code: [recreation.md](recreation.md) — **${c.recreation.title}**.`, '');
  lines.push('---', '');
  lines.push(`Generated locally by Glassbox. Case files: \`${c.caseDir}\``, '');
  return lines.join('\n');
}

export function renderRecreationMarkdown(c) {
  const lines = [];
  lines.push(`# ${c.recreation.title}`, '');
  lines.push(`> Clean-room recreation guide for case \`${c.id}\` — ${c.question}`, '>');
  lines.push(`> Target: ${c.target.name} (${c.target.type}). Evidence: ${c.evidence.length} item(s). Confidence: ${CONFIDENCE_COPY[c.confidence.level] || c.confidence.level}.`, '');
  lines.push('## Overview', '', c.recreation.overview, '');
  lines.push('## What the evidence points to', '');
  for (const step of c.flow) lines.push(`- **${step.title}**${step.evidenceIds?.length ? ` (${step.evidenceIds.join(', ')})` : ''} — ${truncate(step.detail, 300)}`);
  lines.push('');
  lines.push('## Build steps', '');
  c.recreation.steps.forEach((step, i) => {
    lines.push(`### ${i + 1}. ${step.title}`, '', step.detail, '');
    if (step.code) lines.push(codeFence(step.code, 'js'), '');
  });
  if (c.recreation.files?.length) {
    lines.push('## Starter files', '');
    lines.push('These examples are original clean-room scaffolding. They are not extracted from the target. Adapt names, data sources, and rules to your project.', '');
    for (const f of c.recreation.files) {
      lines.push(`### \`${f.path}\``, '', f.description || '', '');
      if (f.code) lines.push(codeFence(f.code, langFor(f.path) || 'js'), '');
    }
  }
  lines.push('## Checklist', '');
  for (const item of c.recreation.checklist) lines.push(`- [ ] ${item}`);
  lines.push('');
  lines.push('## Evidence references', '');
  for (const e of c.evidence) lines.push(`- **${e.id}** ${e.title} — \`${sourceLabel(e)}\``);
  lines.push('');
  lines.push('## Cautions', '');
  for (const l of c.limitations) lines.push(`- ${l}`);
  lines.push('', '---', '', 'Use this guide to build a feature with similar behavior. Do not copy the target\'s proprietary code, assets, or trade secrets. Review the target\'s license and your local laws before reusing anything.', '');
  return lines.join('\n');
}

// ─────────────────────────────────────────────────────────────────────────────
// HTML
// ─────────────────────────────────────────────────────────────────────────────

function evidenceHtml(e) {
  const lang = e.kind === 'disassembly' ? 'asm' : (e.kind === 'code' || e.kind === 'ipc' ? langFor(e.source) : '');
  return [
    '<details class="evidence" open>',
    `<summary><span class="eid">${escapeHtml(e.id)}</span><span class="kind">${escapeHtml(KIND_LABEL[e.kind] || e.kind)}</span><span class="etitle">${escapeHtml(e.title)}</span><span class="escore">${escapeHtml(String(e.score))}</span></summary>`,
    '<div class="ebody">',
    `<p class="where"><span class="mono">${escapeHtml(e.source)}</span>${e.location ? ` <span class="sep">·</span> ${escapeHtml(e.location)}` : ''}</p>`,
    e.kind === 'screenshot' && e.file ? `<img class="shot" src="${escapeHtml(e.file)}" alt="${escapeHtml(e.title)}" loading="lazy">` : '',
    e.snippet ? `<pre class="snippet${lang ? ' lang-' + escapeHtml(lang) : ''}"><code>${escapeHtml(e.snippet)}</code></pre>` : '',
    `<p class="explain">${escapeHtml(e.explanation)}</p>`,
    '</div>',
    '</details>',
  ].join('\n');
}

export function renderHtml(c) {
  const conf = c.confidence.level;
  const label = lowerLabel(c.feature);
  const flowHtml = c.flow.length
    ? c.flow.map((s) => `<li><div class="stephead"><h3>${escapeHtml(s.title)}</h3>${s.evidenceIds?.length ? `<span class="refs">${s.evidenceIds.map((id) => `<a href="#${escapeHtml(id)}">${escapeHtml(id)}</a>`).join(' ')}</span>` : ''}</div><p>${escapeHtml(s.detail)}</p></li>`).join('\n')
    : '<li><p>No flow steps were established.</p></li>';

  const evidenceCards = c.evidence.length ? c.evidence.map(evidenceHtml).join('\n') : '<p class="muted">No evidence items were collected.</p>';

  let runtimeHtml;
  if (!c.behavior.ran) {
    runtimeHtml = `<div class="notice"><strong>Runtime probe did not run.</strong> ${escapeHtml(c.behavior.reason || 'No browser session was started for this case.')}</div>`;
  } else {
    const obs = c.behavior.observations.map((o) => `<li><span class="obstep">${escapeHtml(o.step)}</span> ${escapeHtml(o.detail)}</li>`).join('');
    const controls = c.behavior.controls?.length
      ? `<h3>Controls found</h3><div class="tablewrap"><table><thead><tr><th>Kind</th><th>Type</th><th>Name / placeholder / label</th><th>Selector</th></tr></thead><tbody>${c.behavior.controls.map((ctrl) => `<tr><td>${escapeHtml(ctrl.role || ctrl.tag || '')}</td><td>${escapeHtml(ctrl.type || '')}</td><td>${escapeHtml([ctrl.name, ctrl.placeholder && `placeholder "${ctrl.placeholder}"`, ctrl.label].filter(Boolean).join(' · ') || '—')}</td><td><code>${escapeHtml(ctrl.selector || '')}</code></td></tr>`).join('')}</tbody></table></div>`
      : '';
    const network = c.behavior.network?.length
      ? `<h3>Network requests observed</h3><div class="tablewrap"><table><thead><tr><th>Phase</th><th>Method</th><th>URL</th><th>Status</th><th>Type</th></tr></thead><tbody>${c.behavior.network.map((n) => `<tr><td>${escapeHtml(n.phase || '')}</td><td>${escapeHtml(n.method)}</td><td class="urlcell">${escapeHtml(n.url)}</td><td>${escapeHtml(String(n.status ?? 'pending'))}</td><td>${escapeHtml(n.resourceType || '')}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="muted">No XHR/fetch/document requests were recorded.</p>';
    const shots = c.behavior.screenshots?.length
      ? `<h3>Screenshots</h3><div class="gallery">${c.behavior.screenshots.map((s) => `<figure><a href="${escapeHtml(s.file)}"><img src="${escapeHtml(s.file)}" alt="${escapeHtml(s.caption)}" loading="lazy"></a><figcaption>${escapeHtml(s.caption)} <span class="mono">${escapeHtml(s.file)}</span></figcaption></figure>`).join('')}</div>`
      : '<p class="muted">No screenshots were captured.</p>';
    runtimeHtml = `<p class="meta-line"><strong>Live page:</strong> <span class="mono">${escapeHtml(c.behavior.url || '')}</span>${c.behavior.title ? ` — “${escapeHtml(c.behavior.title)}”` : ''}</p><ol class="obs">${obs}</ol>${controls}${network}${shots}`;
  }

  const limitsHtml = c.limitations.length ? `<ul>${c.limitations.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>` : '<p class="muted">No limitations were recorded.</p>';
  const reasonsHtml = c.confidence.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('');
  const warningsHtml = c.warnings?.length ? `<h3>Warnings</h3><ul class="warnings">${c.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>` : '';
  const recreateSteps = c.recreation.steps.map((s, i) => `<li><h3>${i + 1}. ${escapeHtml(s.title)}</h3><p>${escapeHtml(s.detail)}</p>${s.code ? `<pre class="snippet"><code>${escapeHtml(s.code)}</code></pre>` : ''}</li>`).join('');
  const recreateFiles = (c.recreation.files || []).map((f) => `<details class="fileblock"><summary><span class="mono">${escapeHtml(f.path)}</span><span class="fdesc">${escapeHtml(f.description || '')}</span></summary>${f.code ? `<pre class="snippet"><code>${escapeHtml(f.code)}</code></pre>` : ''}</details>`).join('');
  const checklist = c.recreation.checklist.map((i) => `<li>${escapeHtml(i)}</li>`).join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Glassbox report — ${escapeHtml(label)} in ${escapeHtml(c.target.name)}</title>
<style>
:root{--paper:#f5f0e6;--card:#fffdf7;--ink:#17222b;--muted:#5c6a70;--line:#d9d0c0;--soft:#ece4d6;--accent:#c7502a;--accent-soft:#f7e0d2;--teal:#0f625c;--teal-soft:#dcece8;--code:#14212a;--codeink:#e9f1ef;--amber:#9a6200;--amber-soft:#f8e9c8;--shadow:0 18px 50px rgba(23,34,43,.09)}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;color:var(--ink);background:var(--paper);background-image:radial-gradient(1200px 520px at 8% -8%,#fbdcc6 0,transparent 60%),radial-gradient(900px 500px at 100% 0,#cfe6e1 0,transparent 55%);font:16px/1.62 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--teal);text-underline-offset:3px}
.wrap{max-width:1080px;margin:0 auto;padding:28px 22px 70px}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:34px}
.brand{display:flex;align-items:center;gap:10px;font-weight:800;letter-spacing:.14em;font-size:12px;text-transform:uppercase;color:var(--ink)}
.brand-mark{width:26px;height:26px;border-radius:8px;background:linear-gradient(135deg,var(--accent),#ef9b55 55%,var(--teal));box-shadow:inset 0 0 0 1px rgba(255,255,255,.35)}
.topbar .caseid{font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--muted)}
header.hero{display:grid;grid-template-columns:1fr auto;gap:26px;align-items:start;margin-bottom:30px}
.eyebrow{font-size:12px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:var(--accent);margin:0 0 10px}
h1{font:700 clamp(32px,5.2vw,56px)/1.06 ui-serif,Georgia,"Times New Roman",serif;letter-spacing:-.02em;margin:0 0 16px;text-wrap:balance}
.question{font-size:18px;color:#33434b;margin:0 0 18px;max-width:720px}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin:0}
.chip{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border:1px solid var(--line);border-radius:999px;background:rgba(255,253,247,.72);font-size:12.5px;color:#3d4b52;max-width:100%;overflow-wrap:anywhere}
.chip b{font-weight:700;color:var(--ink)}
.badge{display:inline-flex;flex-direction:column;align-items:center;justify-content:center;min-width:128px;padding:16px 18px;border-radius:18px;border:1px solid var(--line);background:var(--card);box-shadow:var(--shadow);text-align:center}
.badge .dot{width:10px;height:10px;border-radius:50%;margin-bottom:8px;background:var(--amber)}
.badge.high .dot{background:#1c8a63}.badge.medium .dot{background:#d28a16}.badge.low .dot{background:#c7502a}
.badge .clabel{font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted);font-weight:800}
.badge .cvalue{font:700 24px/1.2 ui-serif,Georgia,serif;margin-top:2px}
section{margin:0 0 34px}
h2{font:700 clamp(21px,2.6vw,28px)/1.2 ui-serif,Georgia,serif;margin:0 0 14px;letter-spacing:-.01em;display:flex;align-items:center;gap:10px}
h2::before{content:"";width:18px;height:3px;border-radius:3px;background:var(--accent);display:inline-block}
h3{font-size:16px;margin:0 0 6px;line-height:1.35}
.card{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:24px 26px;box-shadow:var(--shadow)}
.summary{font-size:18.5px;line-height:1.68}
.summary p{margin:0}
.flow{list-style:none;padding:0;margin:0;display:grid;gap:12px;counter-reset:step}
.flow>li{counter-increment:step;position:relative;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:18px 20px 18px 62px;box-shadow:0 6px 20px rgba(23,34,43,.04)}
.flow>li::before{content:counter(step);position:absolute;left:18px;top:17px;width:30px;height:30px;border-radius:10px;background:var(--ink);color:#fff8ee;font-weight:800;font-size:14px;display:flex;align-items:center;justify-content:center}
.flow p{margin:0;color:#35454d}
.stephead{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px;margin-bottom:4px}
.refs{display:inline-flex;gap:4px}
.refs a{font:700 11px/1 ui-monospace,monospace;text-decoration:none;color:var(--teal);background:var(--teal-soft);border-radius:5px;padding:3px 5px}
.evidence{border:1px solid var(--line);border-radius:16px;background:var(--card);margin-bottom:12px;overflow:hidden;box-shadow:0 6px 20px rgba(23,34,43,.04)}
.evidence summary{display:grid;grid-template-columns:auto auto 1fr auto;gap:10px;align-items:center;padding:13px 16px;cursor:pointer;list-style:none}
.evidence summary::-webkit-details-marker{display:none}
.eid{font:800 12px/1 ui-monospace,monospace;color:#fff;background:var(--ink);border-radius:6px;padding:5px 6px;min-width:34px;text-align:center}
.kind{font-size:10.5px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--teal);background:var(--teal-soft);border-radius:5px;padding:4px 7px;white-space:nowrap}
.etitle{font-weight:700;font-size:14.5px;min-width:0;overflow-wrap:anywhere}
.escore{font:12px ui-monospace,monospace;color:var(--muted)}
.ebody{padding:2px 16px 16px;border-top:1px solid var(--soft)}
.where{font-size:12.5px;color:var(--muted);margin:10px 0}
.mono,code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;font-size:.88em}
.where .mono{overflow-wrap:anywhere}
.sep{margin:0 4px;color:#a99e8e}
pre.snippet{margin:10px 0;padding:14px 16px;border-radius:12px;background:var(--code);color:var(--codeink);overflow:auto;font:12.5px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;max-height:420px;white-space:pre;tab-size:2;-webkit-overflow-scrolling:touch}
pre.snippet code{font-size:inherit}
.explain{margin:10px 0 0;color:#35454d;font-size:14.5px}
img.shot,.gallery img{display:block;max-width:100%;height:auto;border-radius:12px;border:1px solid var(--line);background:#fff}
.notice{border-left:4px solid var(--amber);background:var(--amber-soft);padding:13px 16px;border-radius:0 12px 12px 0;color:#4a3a18}
.obs{padding-left:22px;margin:10px 0 18px}
.obs li{margin:6px 0}
.obstep{display:inline-block;font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:var(--teal);background:var(--teal-soft);padding:2px 6px;border-radius:5px;margin-right:5px}
.meta-line{color:#35454d;overflow-wrap:anywhere}
.tablewrap{overflow-x:auto;border:1px solid var(--line);border-radius:12px;margin:8px 0 18px;background:var(--card)}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{text-align:left;padding:8px 11px;border-bottom:1px solid var(--soft);vertical-align:top}
th{background:#f2ebde;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#48555c}
tr:last-child td{border-bottom:0}
.urlcell{overflow-wrap:anywhere;min-width:220px}
.gallery{display:grid;gap:18px}
.gallery figure{margin:0;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:10px}
.gallery figcaption{font-size:13px;color:var(--muted);padding:8px 4px 2px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px}
.twocol{display:grid;grid-template-columns:1.1fr .9fr;gap:16px;align-items:start}
.panel{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:18px 20px}
.panel h3{margin-top:0;display:flex;align-items:center;gap:8px}
.panel ul{margin:6px 0 0;padding-left:20px}
.panel li{margin:5px 0}
.warnings li{color:#7a4c08}
ul.checklist{list-style:none;padding:0;margin:12px 0 0;display:grid;gap:7px}
ul.checklist li{padding-left:26px;position:relative}
ul.checklist li::before{content:"";position:absolute;left:0;top:4px;width:14px;height:14px;border-radius:4px;border:1.5px solid var(--teal);background:var(--teal-soft)}
.fileblock{border:1px solid var(--line);border-radius:12px;background:var(--card);margin:10px 0;overflow:hidden}
.fileblock summary{padding:10px 13px;cursor:pointer;display:flex;flex-wrap:wrap;align-items:baseline;gap:8px}
.fdesc{color:var(--muted);font-size:13px}
.recreate-steps{padding-left:22px}
.recreate-steps>li{margin-bottom:16px}
.recreate-steps>li h3{margin-bottom:2px}
.recreate-steps>li p{margin:0 0 6px;color:#35454d}
.callout{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-top:16px;padding-top:14px;border-top:1px solid var(--soft)}
.btn{display:inline-block;padding:9px 14px;border-radius:10px;background:var(--ink);color:#fff8ee;text-decoration:none;font-weight:700;font-size:13.5px}
footer{border-top:1px solid var(--line);padding-top:16px;color:var(--muted);font-size:12.5px;display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px}
.muted{color:var(--muted)}
@media(max-width:760px){.wrap{padding:18px 14px 50px}header.hero{grid-template-columns:1fr}.badge{flex-direction:row;gap:8px;min-width:0;padding:10px 14px;justify-content:flex-start}.badge .dot{margin:0}.badge .cvalue{font-size:18px}.twocol{grid-template-columns:1fr}.card{padding:18px}.summary{font-size:17px}.evidence summary{grid-template-columns:auto 1fr auto}.evidence summary .kind{display:none}}
@media print{body{background:#fff}.card,.evidence,.flow>li,.panel{box-shadow:none}.topbar{margin-bottom:20px}details{break-inside:avoid}pre.snippet{white-space:pre-wrap;word-break:break-word;max-height:none}}
</style>
</head>
<body>
<div class="wrap">
  <div class="topbar">
    <div class="brand"><span class="brand-mark"></span> Glassbox <span style="font-weight:500;letter-spacing:.04em;color:var(--muted)">/ investigation report</span></div>
    <div class="caseid">${escapeHtml(c.id)}</div>
  </div>

  <header class="hero">
    <div>
      <p class="eyebrow">Feature investigation · ${escapeHtml(CONFIDENCE_COPY[conf] || conf)} confidence</p>
      <h1>How ${escapeHtml(label)} works in ${escapeHtml(c.target.name)}</h1>
      <p class="question">“${escapeHtml(c.question)}”</p>
      <div class="chips">
        <span class="chip"><b>Target</b> ${escapeHtml(c.target.input)}</span>
        <span class="chip"><b>Type</b> ${escapeHtml(c.target.type)}${c.target.details?.format ? ` · ${escapeHtml(c.target.details.format)}` : ''}</span>
        <span class="chip"><b>Runtime</b> ${c.behavior.ran ? 'probed in headless browser' : 'not probed'}</span>
        <span class="chip"><b>Evidence</b> ${c.evidence.length} item${c.evidence.length === 1 ? '' : 's'}</span>
        <span class="chip"><b>Generated</b> ${escapeHtml(String(c.createdAt).replace('T', ' ').slice(0, 19))} UTC</span>
      </div>
    </div>
    <div class="badge ${escapeHtml(conf)}" aria-label="Confidence: ${escapeHtml(CONFIDENCE_COPY[conf] || conf)}">
      <span class="dot"></span><span class="clabel">Confidence</span><span class="cvalue">${escapeHtml(CONFIDENCE_COPY[conf] || conf)}</span>
    </div>
  </header>

  <section id="summary">
    <h2>Summary</h2>
    <div class="card summary"><p>${escapeHtml(c.summary)}</p></div>
  </section>

  <section id="flow">
    <h2>How it works</h2>
    <ol class="flow">${flowHtml}</ol>
  </section>

  <section id="evidence">
    <h2>Evidence</h2>
    ${evidenceCards}
  </section>

  <section id="runtime">
    <h2>Runtime observations</h2>
    ${runtimeHtml}
  </section>

  <section id="confidence">
    <h2>Confidence &amp; limits</h2>
    <div class="twocol">
      <div class="panel">
        <h3>Why this is rated ${escapeHtml((CONFIDENCE_COPY[conf] || conf).toLowerCase())}</h3>
        <ul>${reasonsHtml}</ul>
      </div>
      <div class="panel">
        <h3>What was not checked</h3>
        ${limitsHtml}
        ${warningsHtml}
      </div>
    </div>
  </section>

  <section id="recreation">
    <h2>Recreate a similar feature</h2>
    <div class="card">
      <h3 style="font:700 23px/1.25 ui-serif,Georgia,serif;margin-bottom:8px">${escapeHtml(c.recreation.title)}</h3>
      <p style="margin-top:0;color:#35454d">${escapeHtml(c.recreation.overview)}</p>
      <ol class="recreate-steps">${recreateSteps}</ol>
      ${recreateFiles ? `<h3 style="margin-top:22px">Starter files <span class="muted" style="font-weight:400;font-size:13px">(clean-room examples, not copied from the target)</span></h3>${recreateFiles}` : ''}
      <h3 style="margin-top:22px">Checklist</h3>
      <ul class="checklist">${checklist}</ul>
      <div class="callout"><span class="muted">Take this plan with you or share it with a teammate.</span><a class="btn" href="recreation.md">Open recreation.md</a></div>
    </div>
  </section>

  <footer>
    <span>Generated locally by Glassbox · no telemetry · case ${escapeHtml(c.id)}</span>
    <span>Clean-room guidance: do not copy proprietary code or assets.</span>
  </footer>
</div>
</body>
</html>
`;
}
