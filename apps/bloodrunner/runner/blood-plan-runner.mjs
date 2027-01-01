#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'bloodwright-core/compat';

const execFileAsync = promisify(execFile);

export const RUNNER_VERSION = '2.1.0';
const HASH_VERSION = 'v2-single-rep';
const MAX_PDF_BYTES = 25 * 1024 * 1024;

function readStdin() {
  return new Promise((res, rej) => {
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => res(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', rej);
  });
}

function sha256(str) {
  return createHash('sha256').update(str ?? '', 'utf8').digest('hex');
}

function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => res(addr.port));
    });
    srv.on('error', rej);
  });
}

function safeSlug(str, fallback = 'item') {
  return (str || fallback).replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 64) || fallback;
}

function safeOutPath(outDir, name, defaultExt) {
  const cleanName = basename(String(name || `out.${defaultExt}`)).replace(/[^a-zA-Z0-9._-]+/g, '_');
  const full = resolve(outDir, cleanName);
  const root = resolve(outDir);
  if (!full.startsWith(root + '/') && full !== root) {
    throw new Error(`Unsafe output filename: ${name}`);
  }
  return full;
}

function extractHeadingsFromText(text, limit = 150) {
  const headings = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    const m = /^(#{1,4})\s+(.+?)\s*$/.exec(line);
    if (m) {
      headings.push({ level: m[1].length, text: m[2].slice(0, 140), offset });
      if (headings.length >= limit) break;
    }
    offset += line.length + 1;
  }
  return headings;
}

function nearestHeading(headings, offset) {
  let prev = null;
  for (const h of headings) {
    if (h.offset <= offset) prev = h.text;
    else break;
  }
  return prev;
}

function searchFullText(text, patterns, headings, maxMatchesPerPattern = 8) {
  if (!Array.isArray(patterns) || patterns.length === 0) return undefined;
  const out = {};
  for (const rawPat of patterns.slice(0, 20)) {
    const pat = String(rawPat ?? '').trim().slice(0, 120);
    if (!pat) continue;
    let rx;
    try {
      rx = new RegExp(pat, 'gi');
    } catch {
      const esc = pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      rx = new RegExp(esc, 'gi');
    }
    const matches = [];
    let m;
    while ((m = rx.exec(text)) !== null) {
      const pos = m.index;
      const start = Math.max(0, pos - 180);
      const end = Math.min(text.length, pos + m[0].length + 240);
      matches.push({
        offset: pos,
        match: m[0].slice(0, 100),
        heading: nearestHeading(headings, pos),
        excerpt: text.slice(start, end).replace(/\s+/g, ' ').trim(),
      });
      if (matches.length >= maxMatchesPerPattern) break;
      if (m[0].length === 0) rx.lastIndex++;
    }
    out[pat] = matches;
  }
  return out;
}

function checkMustContain(text, mustContain) {
  if (!Array.isArray(mustContain) || mustContain.length === 0) return { passed: true, missing: [] };
  const lower = text.toLowerCase();
  const missing = mustContain.filter((needle) => !lower.includes(String(needle).toLowerCase()));
  return { passed: missing.length === 0, missing };
}

function detectQualityState({ originStatus, title, text, minTextChars, mustContainResult }) {
  const head = `${title || ''} ${text.slice(0, 900)}`;
  if (typeof originStatus !== 'number' || originStatus <= 0) {
    return { ok: false, qualityState: 'error', reason: 'missing_origin_status' };
  }
  if (originStatus === 403 || originStatus === 429) {
    return { ok: false, qualityState: 'challenge', reason: `http_${originStatus}` };
  }
  if (originStatus >= 400) {
    return { ok: false, qualityState: 'http_error', reason: `http_${originStatus}` };
  }
  if (/just a moment|enable javascript and cookies|access denied|attention required.*cloudflare|verify you are human|captcha/i.test(head)) {
    return { ok: false, qualityState: 'challenge', reason: 'anti-bot/challenge' };
  }
  if (/\b404\b|page not found|cannot be found|not found\s*[|·\-]/i.test(`${title || ''} ${text.slice(0, 300)}`) && text.length < 3000) {
    return { ok: false, qualityState: 'soft404', reason: 'soft_404' };
  }
  if (text.length < minTextChars) {
    return { ok: false, qualityState: 'sparse', reason: 'sparse_content' };
  }
  if (mustContainResult && !mustContainResult.passed) {
    return { ok: false, qualityState: 'assertion_failed', reason: `missing_anchors:${mustContainResult.missing.join(',')}` };
  }
  return { ok: true, qualityState: 'verified', reason: null };
}

function sliceContent(fullText, { chunkOffset = 0, maxChars = 12_000 }) {
  const start = Math.max(0, Math.min(fullText.length, Math.floor(chunkOffset || 0)));
  const limit = Math.max(200, Math.floor(maxChars || 12_000));
  const end = Math.min(fullText.length, start + limit);
  return {
    content: fullText.slice(start, end),
    chunkStart: start,
    chunkEnd: end,
    totalLength: fullText.length,
    truncated: end < fullText.length || start > 0,
  };
}

async function startBloodServer() {
  const port = await freePort();
  const token = randomBytes(16).toString('hex');
  const child = spawn(
    '/usr/local/bin/blood-browser',
    ['serve', '--host', '127.0.0.1', '--port', String(port), '--token', token],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`blood-browser serve exited early (${child.exitCode}): ${stderr}`);
    }
    try {
      const res = await fetch(`${baseUrl}/ready`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) {
        return { baseUrl, token, stop: () => { try { child.kill('SIGTERM'); } catch {} } };
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  try { child.kill('SIGKILL'); } catch {}
  throw new Error(`blood-browser serve did not become ready: ${stderr}`);
}

async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const i = idx++;
      if (i >= items.length) break;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

async function extractPdfUrl(url, cfg, index) {
  const s0 = Date.now();
  const timeoutMs = cfg.timeoutMs ?? 20_000;
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    return {
      url, finalUrl: res.url || url, redirected: (res.url || url) !== url,
      originStatus: res.status, engine: 'pdftotext', representation: 'pdftotext',
      ok: false, qualityState: res.status === 403 || res.status === 429 ? 'challenge' : 'http_error',
      error: `PDF fetch failed (${res.status})`, durationMs: Date.now() - s0,
    };
  }
  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  const contentLen = Number(res.headers.get('content-length') || 0);
  if (contentLen > MAX_PDF_BYTES) {
    return {
      url, finalUrl: res.url || url, originStatus: res.status, engine: 'pdftotext',
      ok: false, qualityState: 'error', error: `PDF exceeds ${MAX_PDF_BYTES} bytes (${contentLen})`, durationMs: Date.now() - s0,
    };
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_PDF_BYTES) {
    return {
      url, finalUrl: res.url || url, originStatus: res.status, engine: 'pdftotext',
      ok: false, qualityState: 'error', error: `PDF exceeds ${MAX_PDF_BYTES} bytes (${buf.length})`, durationMs: Date.now() - s0,
    };
  }
  if (!ctype.includes('pdf') && !buf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    return null;
  }

  const pdfPath = safeOutPath(cfg.outDir || '/tmp', `${String(index).padStart(3, '0')}_${safeSlug(url)}.pdf`, 'pdf');
  await writeFile(pdfPath, buf);
  let pdfPages = null;
  try {
    const info = await execFileAsync('pdfinfo', [pdfPath], { timeout: 5000 });
    const pm = /Pages:\s+(\d+)/i.exec(info.stdout);
    if (pm) pdfPages = Number(pm[1]);
  } catch {}
  const { stdout } = await execFileAsync('pdftotext', ['-layout', pdfPath, '-'], {
    timeout: timeoutMs,
    maxBuffer: 25 * 1024 * 1024,
  });
  const fullText = (stdout || '').trim();
  if (!cfg.savePdf) {
    await rm(pdfPath, { force: true }).catch(() => {});
  }

  const headings = cfg.extractHeadings ? extractHeadingsFromText(fullText) : [];
  const searchMatches = searchFullText(fullText, cfg.searchPatterns, headings);
  const mustCheck = checkMustContain(fullText, cfg.mustContain);
  const charsPerPage = pdfPages && pdfPages > 0 ? Math.round(fullText.length / pdfPages) : null;
  const scannedPdf = Boolean(pdfPages && pdfPages >= 2 && fullText.length < pdfPages * 40);
  const ok = !scannedPdf && fullText.length >= Math.max(40, cfg.minTextChars ?? 80) && mustCheck.passed;
  const qualityState = scannedPdf ? 'pdf_unreadable' : (!mustCheck.passed ? 'assertion_failed' : (ok ? 'verified' : 'sparse'));
  const slice = sliceContent(fullText, cfg);
  const firstLine = fullText.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? null;

  return {
    url,
    finalUrl: res.url || url,
    redirected: (res.url || url) !== url,
    originStatus: res.status,
    contentType: 'application/pdf',
    title: firstLine ? firstLine.slice(0, 140) : null,
    engine: 'pdftotext',
    representation: 'pdftotext',
    hashVersion: HASH_VERSION,
    ok,
    qualityState,
    blockedReason: ok ? null : (scannedPdf ? 'scanned_pdf_no_text_layer' : (!mustCheck.passed ? `missing_anchors:${mustCheck.missing.join(',')}` : 'sparse_content')),
    pdfBytes: buf.length,
    pdfPages,
    charsPerPage,
    pdfPath: cfg.savePdf ? pdfPath : undefined,
    textLength: slice.totalLength,
    contentHash: sha256(fullText),
    chunkStart: slice.chunkStart,
    chunkEnd: slice.chunkEnd,
    truncated: slice.truncated,
    content: slice.content,
    markdown: slice.content,
    ...(cfg.extractHeadings ? { headings } : {}),
    ...(searchMatches ? { searchMatches } : {}),
    durationMs: Date.now() - s0,
  };
}

async function fetchBloodOne(srv, headers, url, cfg, i) {
  const s0 = Date.now();
  const timeoutMs = cfg.timeoutMs ?? 20_000;
  const minTextChars = cfg.minTextChars ?? 80;
  const wantScreenshot = Boolean(cfg.screenshot);
  const requestedMainOnly = cfg.mainOnly === true || cfg.mainOnly === 'auto';

  async function callRender(main_only) {
    const outputs = ['markdown', 'text'];
    if (wantScreenshot) outputs.push('screenshot');
    const res = await fetch(`${srv.baseUrl}/v1/render`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        url,
        outputs,
        main_only,
        json: true,
        timeout_ms: timeoutMs,
        wait_until: cfg.waitUntil ?? 'settled',
        width: cfg.width ?? 1280,
        height: cfg.height ?? 800,
      }),
      signal: AbortSignal.timeout(timeoutMs + 5000),
    });
    const bodyText = await res.text();
    let data = null;
    try { data = JSON.parse(bodyText); } catch {}
    return { res, bodyText, data };
  }

  let mainOnlyUsed = requestedMainOnly;
  let mainOnlyFallback = false;
  let { res, bodyText, data } = await callRender(mainOnlyUsed);

  if (!res.ok || !data) {
    const errMsg = String(data?.error?.message ?? data?.error ?? bodyText.slice(0, 300));
    if (/application\/pdf/i.test(errMsg) || /\.pdf($|\?)/i.test(url)) {
      const pdfRes = await extractPdfUrl(url, cfg, i).catch((e) => ({
        url, engine: 'pdftotext', ok: false, qualityState: 'error', error: String(e?.message ?? e), durationMs: Date.now() - s0,
      }));
      if (pdfRes) return pdfRes;
    }
    return {
      url, finalUrl: url, redirected: false, originStatus: null, rendererStatus: res.status,
      engine: 'blood', representation: 'markdown', hashVersion: HASH_VERSION,
      ok: false, qualityState: 'error', error: errMsg, durationMs: Date.now() - s0,
    };
  }

  let outObj = data.data ?? data.outputs ?? data;
  let fullText = String(outObj.markdown || outObj.text || '').trim();
  let representation = outObj.markdown ? 'markdown' : 'text';

  // Safety fallback for main_only heuristic drops (e.g. DigitalOcean cookie-only grab)
  const looksLikeCookieStub = /^this site uses cookies|we use cookies/i.test(fullText.slice(0, 120));
  if (mainOnlyUsed && (fullText.length < 500 || looksLikeCookieStub)) {
    const retry = await callRender(false);
    if (retry.res.ok && retry.data) {
      const rObj = retry.data.data ?? retry.data.outputs ?? retry.data;
      const rText = String(rObj.markdown || rObj.text || '').trim();
      if (rText.length > fullText.length * 1.5) {
        res = retry.res;
        data = retry.data;
        outObj = rObj;
        fullText = rText;
        representation = rObj.markdown ? 'markdown' : 'text';
        mainOnlyUsed = false;
        mainOnlyFallback = true;
      }
    }
  }

  const ssRaw = outObj.screenshot ?? null;
  const ssB64 = typeof ssRaw === 'string' ? ssRaw : (ssRaw?.base64 ?? ssRaw?.data ?? null);
  let screenshotPath = null;
  if (wantScreenshot && typeof ssB64 === 'string' && ssB64.length > 0) {
    screenshotPath = safeOutPath(cfg.outDir, `${String(i).padStart(3, '0')}_${safeSlug(url)}.png`, 'png');
    await writeFile(screenshotPath, Buffer.from(ssB64, 'base64'));
  }

  let tables;
  let tablesError;
  if (cfg.tables) {
    try {
      const tr = await fetch(`${srv.baseUrl}/v1/tables`, {
        method: 'POST', headers,
        body: JSON.stringify({ url, format: 'json', timeout_ms: timeoutMs }),
        signal: AbortSignal.timeout(timeoutMs + 3000),
      });
      if (tr.ok) tables = await tr.json();
      else tablesError = `http_${tr.status}`;
    } catch (e) {
      tablesError = String(e?.message ?? e);
    }
  }

  let links;
  let linksCount;
  let linksError;
  if (cfg.links) {
    try {
      const lr = await fetch(`${srv.baseUrl}/v1/links`, {
        method: 'POST', headers,
        body: JSON.stringify({ url, json: true, timeout_ms: timeoutMs }),
        signal: AbortSignal.timeout(timeoutMs + 3000),
      });
      if (lr.ok) {
        const lj = await lr.json();
        const arr = Array.isArray(lj?.data) ? lj.data : (Array.isArray(lj?.links) ? lj.links : (Array.isArray(lj) ? lj : []));
        linksCount = arr.length;
        links = arr.slice(0, cfg.maxLinks ?? 60).map((item) => ({
          url: item.url ?? item.href ?? null,
          text: typeof item.text === 'string' ? item.text.slice(0, 120) : '',
          internal: Boolean(item.internal),
        }));
      } else {
        linksError = `http_${lr.status}`;
      }
    } catch (e) {
      linksError = String(e?.message ?? e);
    }
  }

  let metadata;
  if (cfg.includeMetadata) {
    try {
      const mr = await fetch(`${srv.baseUrl}/v1/metadata`, {
        method: 'POST', headers,
        body: JSON.stringify({ url, json: true, timeout_ms: timeoutMs }),
        signal: AbortSignal.timeout(timeoutMs + 3000),
      });
      if (mr.ok) {
        const mj = await mr.json();
        metadata = mj?.data ?? mj;
      }
    } catch {}
  }

  const originStatus = typeof data.status === 'number' ? data.status : null;
  const finalUrl = data.url ?? url;
  const title = data.title ?? null;
  const headings = cfg.extractHeadings || cfg.searchPatterns ? extractHeadingsFromText(fullText) : [];
  const searchMatches = searchFullText(fullText, cfg.searchPatterns, headings);
  const mustCheck = checkMustContain(fullText, cfg.mustContain);
  const q = detectQualityState({ originStatus, title, text: fullText, minTextChars, mustContainResult: mustCheck });
  const slice = sliceContent(fullText, cfg);

  return {
    url,
    finalUrl,
    redirected: finalUrl !== url,
    originStatus,
    httpStatus: originStatus,
    title,
    engine: 'blood',
    representation,
    hashVersion: HASH_VERSION,
    mainOnlyUsed,
    ...(mainOnlyFallback ? { mainOnlyFallback: true } : {}),
    ok: q.ok,
    qualityState: q.qualityState,
    blockedReason: q.reason,
    textLength: slice.totalLength,
    contentHash: sha256(fullText),
    chunkStart: slice.chunkStart,
    chunkEnd: slice.chunkEnd,
    truncated: slice.truncated,
    content: slice.content,
    markdown: slice.content,
    ...(screenshotPath ? { screenshotPath } : {}),
    ...(tables !== undefined ? { tables } : {}),
    ...(tablesError ? { tablesError } : {}),
    ...(links !== undefined ? { links, linksCount } : {}),
    ...(linksError ? { linksError } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(cfg.extractHeadings ? { headings } : {}),
    ...(searchMatches ? { searchMatches } : {}),
    durationMs: Date.now() - s0,
  };
}

async function fetchChromiumOne(ctx, url, cfg, i, priorError) {
  const s0 = Date.now();
  const timeoutMs = cfg.timeoutMs ?? 20_000;
  const minTextChars = cfg.minTextChars ?? 80;
  const page = await ctx.newPage();
  try {
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    const ctype = (resp?.headers()?.['content-type'] || '').toLowerCase();
    if (ctype.includes('application/pdf')) {
      const pdfRes = await extractPdfUrl(url, cfg, i).catch(() => null);
      if (pdfRes) return pdfRes;
    }
    if (cfg.waitForSelector) {
      await page.locator(cfg.waitForSelector).first().waitFor({ timeout: Math.min(timeoutMs, 10_000) }).catch(() => {});
    }
    await page.waitForTimeout(cfg.waitMs ?? 1200);

    const info = await page.evaluate(({ wantTables, wantLinks, maxLinks }) => {
      const title = document.title;
      const text = (document.body?.innerText ?? '').trim();
      const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4')).slice(0, 150).map((el) => ({
        level: Number(el.tagName.slice(1)),
        text: (el.textContent ?? '').trim().slice(0, 140),
        offset: -1,
      }));
      let tables;
      if (wantTables) {
        tables = Array.from(document.querySelectorAll('table')).slice(0, 20).map((tbl) =>
          Array.from(tbl.querySelectorAll('tr')).map((tr) =>
            Array.from(tr.querySelectorAll('th,td')).map((td) => (td.textContent ?? '').replace(/\s+/g, ' ').trim()),
          ),
        );
      }
      let links;
      const allAnchors = Array.from(document.querySelectorAll('a[href]'));
      if (wantLinks) {
        links = allAnchors.slice(0, maxLinks).map((a) => ({
          url: a.href,
          text: (a.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
          internal: a.origin === location.origin,
        }));
      }
      return { title, finalUrl: location.href, text, headings, tables, links, linksCount: allAnchors.length };
    }, { wantTables: Boolean(cfg.tables), wantLinks: Boolean(cfg.links), maxLinks: cfg.maxLinks ?? 60 });

    let screenshotPath = null;
    if (cfg.screenshot) {
      screenshotPath = safeOutPath(cfg.outDir, `${String(i).padStart(3, '0')}_${safeSlug(url)}_chromium.png`, 'png');
      await page.screenshot({ path: screenshotPath });
    }

    const originStatus = resp?.status() ?? null;
    const fullText = info.text;
    const mustCheck = checkMustContain(fullText, cfg.mustContain);
    const q = detectQualityState({ originStatus, title: info.title, text: fullText, minTextChars, mustContainResult: mustCheck });
    const slice = sliceContent(fullText, cfg);
    const searchMatches = searchFullText(fullText, cfg.searchPatterns, []);

    return {
      url,
      finalUrl: info.finalUrl || url,
      redirected: (info.finalUrl || url) !== url,
      originStatus,
      httpStatus: originStatus,
      title: info.title,
      engine: cfg.renderer === 'chromium' ? 'chromium' : 'chromium-fallback',
      representation: 'innerText',
      hashVersion: HASH_VERSION,
      ...(priorError ? { bloodError: priorError } : {}),
      ok: q.ok,
      qualityState: q.qualityState,
      blockedReason: q.reason,
      textLength: slice.totalLength,
      contentHash: sha256(fullText),
      chunkStart: slice.chunkStart,
      chunkEnd: slice.chunkEnd,
      truncated: slice.truncated,
      content: slice.content,
      text: slice.content,
      ...(screenshotPath ? { screenshotPath } : {}),
      ...(cfg.tables ? { tables: info.tables } : {}),
      ...(cfg.links ? { links: info.links, linksCount: info.linksCount } : {}),
      ...(cfg.extractHeadings ? { headings: info.headings } : {}),
      ...(searchMatches ? { searchMatches } : {}),
      durationMs: Date.now() - s0,
    };
  } catch (err) {
    return {
      url, finalUrl: url, redirected: false, originStatus: null,
      engine: cfg.renderer === 'chromium' ? 'chromium' : 'chromium-fallback',
      representation: 'innerText', hashVersion: HASH_VERSION,
      ...(priorError ? { bloodError: priorError } : {}),
      ok: false, qualityState: 'error', error: String(err?.message ?? err),
      durationMs: Date.now() - s0,
    };
  } finally {
    await page.close();
  }
}

async function runBatch(cfg) {
  const urls = cfg.urls ?? [];
  const concurrency = Math.max(1, Math.min(16, cfg.concurrency ?? 6));
  const outDir = cfg.outDir ?? '/tmp/blood-batch';
  const renderer = cfg.renderer ?? 'auto'; // 'auto' | 'blood' | 'chromium'
  const fallbackToChromium = renderer === 'auto' && cfg.fallbackToChromium !== false;
  const fullCfg = { ...cfg, outDir, renderer };

  await mkdir(outDir, { recursive: true });
  const t0 = Date.now();
  let items;

  if (renderer === 'chromium') {
    const browser = await chromium.launch({ engine: 'chromium' });
    try {
      const ctx = await browser.newContext({ viewport: { width: cfg.width ?? 1280, height: cfg.height ?? 800 } });
      items = await mapPool(urls, Math.min(concurrency, 4), (u, i) => fetchChromiumOne(ctx, u, fullCfg, i, null));
    } finally {
      await browser.close();
    }
  } else {
    const srv = await startBloodServer();
    const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
    try {
      items = await mapPool(urls, concurrency, (u, i) => fetchBloodOne(srv, headers, u, fullCfg, i));
    } finally {
      srv.stop();
    }

    const needsFallback = fallbackToChromium
      ? items.map((it, idx) => (!it.ok && it.engine !== 'pdftotext' ? idx : -1)).filter((i) => i >= 0)
      : [];
    if (needsFallback.length > 0) {
      const browser = await chromium.launch({ engine: 'chromium' });
      try {
        const ctx = await browser.newContext({ viewport: { width: cfg.width ?? 1280, height: cfg.height ?? 800 } });
        await mapPool(needsFallback, Math.min(3, needsFallback.length), async (idx) => {
          const prior = items[idx].error ?? items[idx].blockedReason ?? items[idx].qualityState;
          items[idx] = await fetchChromiumOne(ctx, urls[idx], fullCfg, idx, prior);
        });
      } finally {
        await browser.close();
      }
    }
  }

  const okCount = items.filter((x) => x.ok).length;
  return {
    runnerVersion: RUNNER_VERSION,
    hashVersion: HASH_VERSION,
    mode: 'batch',
    renderer,
    totalUrls: urls.length,
    okCount,
    failedCount: urls.length - okCount,
    allOk: okCount === urls.length,
    bloodOkCount: items.filter((x) => x.ok && x.engine === 'blood').length,
    pdfOkCount: items.filter((x) => x.ok && x.engine === 'pdftotext').length,
    chromiumOkCount: items.filter((x) => x.ok && (x.engine === 'chromium' || x.engine === 'chromium-fallback')).length,
    durationMs: Date.now() - t0,
    outDir,
    items,
  };
}

async function collectAudit(page) {
  return page.evaluate(() => {
    const docEl = document.documentElement;
    const body = document.body;
    const imgs = Array.from(document.querySelectorAll('img'));
    const brokenImages = imgs
      .filter((img) => img.complete && img.naturalWidth === 0)
      .map((img) => img.getAttribute('src') || img.alt || '(unnamed)');
    const cs = body ? getComputedStyle(body) : null;
    const h1 = document.querySelector('h1');
    const h1cs = h1 ? getComputedStyle(h1) : null;
    const hasFixedOverlay = Array.from(document.querySelectorAll('*')).some((el) => {
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return (s.position === 'fixed' || s.position === 'sticky') && r.width > 300 && r.height > 150 && Number(s.zIndex || 0) >= 10;
    });
    return {
      url: location.href,
      title: document.title,
      h1: h1?.textContent?.trim()?.slice(0, 140) ?? null,
      htmlClass: docEl?.className ?? '',
      dataTheme: docEl?.getAttribute('data-theme') ?? null,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scrollWidth: docEl?.scrollWidth ?? 0,
      scrollHeight: docEl?.scrollHeight ?? 0,
      horizontalOverflowPx: Math.max(0, (docEl?.scrollWidth ?? 0) - window.innerWidth),
      hasFixedOverlay,
      imageCount: imgs.length,
      brokenImages,
      fontsLoaded: document.fonts
        ? Array.from(document.fonts).filter((f) => f.status === 'loaded').map((f) => f.family).filter((v, i, a) => a.indexOf(v) === i).slice(0, 12)
        : [],
      tokens: {
        bodyBg: cs?.backgroundColor ?? null,
        bodyColor: cs?.color ?? null,
        bodyFont: cs?.fontFamily ?? null,
        bodyFontSize: cs?.fontSize ?? null,
        h1Font: h1cs?.fontFamily ?? null,
        h1FontSize: h1cs?.fontSize ?? null,
      },
    };
  });
}

async function runPlan(cfg) {
  const engine = cfg.engine ?? 'chromium';
  const outDir = cfg.outDir ?? '/tmp/blood-plan';
  await mkdir(outDir, { recursive: true });
  const t0 = Date.now();
  const browser = await chromium.launch({ engine });
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const stepResults = [];

  try {
    const ctx = await browser.newContext({
      viewport: cfg.viewport ?? { width: 1280, height: 800 },
      colorScheme: cfg.colorScheme ?? 'light',
    });
    const page = await ctx.newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => pageErrors.push(String(err?.message ?? err)));
    page.on('response', (res) => { if (res.status() >= 400) failedRequests.push({ status: res.status(), url: res.url() }); });

    for (let i = 0; i < (cfg.steps ?? []).length; i++) {
      const step = cfg.steps[i];
      const s0 = Date.now();
      const rec = { index: i, op: step.op, ok: true };
      try {
        switch (step.op) {
          case 'goto': {
            const resp = await page.goto(step.url, { waitUntil: step.waitUntil ?? 'domcontentloaded', timeout: step.timeoutMs ?? 25_000 });
            rec.httpStatus = resp?.status() ?? null;
            rec.url = page.url();
            if (step.failOnHttpError !== false && (rec.httpStatus ?? 0) >= 400) {
              throw new Error(`HTTP ${rec.httpStatus} at ${rec.url}`);
            }
            break;
          }
          case 'wait':
            if (step.selector) await page.locator(step.selector).first().waitFor({ timeout: step.timeoutMs ?? 15_000 });
            if (typeof step.ms === 'number') await page.waitForTimeout(step.ms);
            break;
          case 'click':
            await page.locator(step.selector).first().click({ timeout: step.timeoutMs ?? 10_000 });
            break;
          case 'fill':
            await page.locator(step.selector).first().fill(String(step.value ?? ''), { timeout: step.timeoutMs ?? 10_000 });
            break;
          case 'press':
            if (step.selector) await page.locator(step.selector).first().press(step.key);
            else await page.keyboard.press(step.key);
            break;
          case 'text':
            rec.text = step.selector
              ? await page.locator(step.selector).first().innerText()
              : await page.evaluate(() => document.body?.innerText ?? '');
            if (step.maxChars) rec.text = rec.text.slice(0, step.maxChars);
            break;
          case 'eval':
            rec.value = await page.evaluate(step.expression);
            break;
          case 'assertText': {
            const actual = step.selector
              ? await page.locator(step.selector).first().innerText()
              : await page.evaluate(() => document.body?.innerText ?? '');
            if (!actual.toLowerCase().includes(String(step.contains ?? '').toLowerCase())) {
              throw new Error(`assertText failed: "${step.contains}" not found`);
            }
            rec.matched = true;
            break;
          }
          case 'assertUrl': {
            const cur = page.url();
            if (!cur.includes(String(step.contains ?? ''))) {
              throw new Error(`assertUrl failed: "${cur}" does not include "${step.contains}"`);
            }
            rec.url = cur;
            break;
          }
          case 'assertVisible': {
            const vis = await page.locator(step.selector).first().isVisible();
            if (!vis) throw new Error(`assertVisible failed: ${step.selector}`);
            rec.visible = true;
            break;
          }
          case 'assertCount': {
            const count = await page.locator(step.selector).count();
            if (typeof step.min === 'number' && count < step.min) throw new Error(`assertCount failed: ${count} < ${step.min}`);
            if (typeof step.max === 'number' && count > step.max) throw new Error(`assertCount failed: ${count} > ${step.max}`);
            rec.count = count;
            break;
          }
          case 'screenshot': {
            const path = safeOutPath(outDir, step.name ?? `step_${String(i).padStart(2, '0')}.png`, 'png');
            await page.screenshot({ path, fullPage: Boolean(step.fullPage) });
            rec.path = path;
            break;
          }
          case 'pdf': {
            const path = safeOutPath(outDir, step.name ?? `step_${String(i).padStart(2, '0')}.pdf`, 'pdf');
            await page.pdf({ path, format: step.format ?? 'A4', printBackground: step.printBackground !== false });
            rec.path = path;
            break;
          }
          case 'audit':
            rec.audit = await collectAudit(page);
            break;
          default:
            throw new Error(`Unsupported step op: ${step.op}`);
        }
      } catch (err) {
        rec.ok = false;
        rec.error = String(err?.message ?? err);
        stepResults.push({ ...rec, durationMs: Date.now() - s0 });
        if (step.continueOnError !== true) break;
        continue;
      }
      rec.durationMs = Date.now() - s0;
      stepResults.push(rec);
    }
  } finally {
    await browser.close();
  }

  const expectedSteps = (cfg.steps ?? []).length;
  const passedSteps = stepResults.filter((s) => s.ok).length;
  const allStepsOk = stepResults.length === expectedSteps && passedSteps === expectedSteps;

  return {
    runnerVersion: RUNNER_VERSION,
    mode: 'plan',
    engine,
    allStepsOk,
    expectedSteps,
    executedSteps: stepResults.length,
    passedSteps,
    durationMs: Date.now() - t0,
    outDir,
    consoleErrors,
    pageErrors,
    failedRequests: failedRequests.slice(0, 30),
    steps: stepResults,
  };
}

async function runQa(cfg) {
  const urls = cfg.urls ?? [];
  const engine = cfg.engine ?? 'chromium';
  const viewports = cfg.viewports ?? [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'mobile', width: 390, height: 844 },
  ];
  const colorSchemes = cfg.colorSchemes ?? ['dark', 'light'];
  const waitMs = cfg.waitMs ?? 1200;
  const failOnConsoleError = cfg.failOnConsoleError !== false;
  const failOnRequestError = Boolean(cfg.failOnRequestError);
  const disableAnimations = Boolean(cfg.disableAnimations);
  const outDir = cfg.outDir ?? '/tmp/blood-qa';
  await mkdir(outDir, { recursive: true });
  const t0 = Date.now();
  const browser = await chromium.launch({ engine });
  const captures = [];
  let seq = 0;

  try {
    for (const url of urls) {
      for (const vp of viewports) {
        for (const colorScheme of colorSchemes) {
          const s0 = Date.now();
          const captureIdx = seq++;
          const ctx = await browser.newContext({
            viewport: { width: vp.width, height: vp.height },
            colorScheme,
            reducedMotion: disableAnimations ? 'reduce' : 'no-preference',
          });
          const page = await ctx.newPage();
          const consoleErrors = [];
          const pageErrors = [];
          const failedRequests = [];
          page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
          page.on('pageerror', (e) => pageErrors.push(String(e?.message ?? e)));
          page.on('response', (r) => { if (r.status() >= 400) failedRequests.push({ status: r.status(), url: r.url() }); });

          try {
            const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: cfg.timeoutMs ?? 25_000 });
            if (disableAnimations) {
              await page.addStyleTag({ content: '*,*::before,*::after{animation-duration:0s!important;transition-duration:0s!important;}' }).catch(() => {});
            }
            if (cfg.waitForSelector) {
              await page.locator(cfg.waitForSelector).first().waitFor({ timeout: 10_000 });
            }
            if (cfg.themeToggleSelector && colorScheme === cfg.toggleOnScheme) {
              await page.locator(cfg.themeToggleSelector).first().click({ timeout: 5_000 }).catch(() => {});
            }
            if (Array.isArray(cfg.dismissSelectors)) {
              for (const sel of cfg.dismissSelectors) {
                const loc = page.locator(sel).first();
                if (await loc.isVisible().catch(() => false)) {
                  await loc.click({ timeout: 3000 }).catch(() => {});
                }
              }
            }
            if (waitMs > 0) await page.waitForTimeout(waitMs);
            const audit = await collectAudit(page);
            const filename = `${String(captureIdx).padStart(2, '0')}_${safeSlug(url)}_${safeSlug(vp.name)}_${safeSlug(colorScheme)}.png`;
            const screenshotPath = safeOutPath(outDir, filename, 'png');
            await page.screenshot({ path: screenshotPath, fullPage: Boolean(cfg.fullPage) });

            const httpStatus = resp?.status() ?? 0;
            const reasons = [];
            if (httpStatus === 0 || httpStatus >= 400) reasons.push(`http_${httpStatus}`);
            if (pageErrors.length > 0) reasons.push(`page_errors:${pageErrors.length}`);
            if (failOnConsoleError && consoleErrors.length > 0) reasons.push(`console_errors:${consoleErrors.length}`);
            if (failOnRequestError && failedRequests.length > 0) reasons.push(`failed_requests:${failedRequests.length}`);
            if (audit.horizontalOverflowPx > 0) reasons.push(`overflow_${audit.horizontalOverflowPx}px`);
            if (audit.brokenImages.length > 0) reasons.push(`broken_images:${audit.brokenImages.length}`);

            captures.push({
              url,
              finalUrl: audit.url,
              viewport: vp.name,
              colorScheme,
              ok: reasons.length === 0,
              failureReasons: reasons,
              httpStatus,
              screenshotPath,
              audit,
              consoleErrors,
              pageErrors,
              failedRequests: failedRequests.slice(0, 20),
              durationMs: Date.now() - s0,
            });
          } catch (err) {
            captures.push({
              url, viewport: vp.name, colorScheme, ok: false,
              failureReasons: ['exception'], error: String(err?.message ?? err),
              durationMs: Date.now() - s0,
            });
          } finally {
            await ctx.close();
          }
        }
      }
    }
  } finally {
    await browser.close();
  }

  const passedCaptures = captures.filter((c) => c.ok).length;
  return {
    runnerVersion: RUNNER_VERSION,
    mode: 'qa',
    engine,
    totalCaptures: captures.length,
    passedCaptures,
    allPassed: passedCaptures === captures.length,
    durationMs: Date.now() - t0,
    outDir,
    captures,
  };
}

async function runHtml2Doc(cfg) {
  const format = cfg.format ?? 'pdf';
  const items = cfg.items ?? [];
  const concurrency = Math.max(1, Math.min(8, cfg.concurrency ?? 4));
  const outDir = cfg.outDir ?? '/tmp/blood-docs';
  await mkdir(outDir, { recursive: true });
  const t0 = Date.now();
  const srv = await startBloodServer();
  const headers = { Authorization: `Bearer ${srv.token}`, 'Content-Type': 'application/json' };
  const endpoint = format === 'png' ? '/v1/screenshot' : '/v1/pdf';

  let results;
  try {
    results = await mapPool(items, concurrency, async (item, i) => {
      const s0 = Date.now();
      const ext = format === 'png' ? 'png' : 'pdf';
      const outPath = safeOutPath(outDir, `${String(i).padStart(3, '0')}_${safeSlug(item.name || `doc_${i}`)}.${ext}`, ext);
      const payload = format === 'png'
        ? { html: item.html, width: cfg.width ?? 1240, height: cfg.height ?? 1754, full_page: cfg.fullPage !== false }
        : { html: item.html, paper: cfg.paper ?? 'A4', print_background: true, margin: cfg.margin ?? '12mm' };
      const res = await fetch(`${srv.baseUrl}${endpoint}`, {
        method: 'POST', headers, body: JSON.stringify(payload),
        signal: AbortSignal.timeout(cfg.timeoutMs ?? 20_000),
      });
      if (!res.ok) {
        return { name: item.name, ok: false, httpStatus: res.status, error: (await res.text()).slice(0, 200), durationMs: Date.now() - s0 };
      }
      const buf = Buffer.from(await res.arrayBuffer());
      await writeFile(outPath, buf);
      return { name: item.name, ok: true, path: outPath, bytes: buf.length, durationMs: Date.now() - s0 };
    });
  } finally {
    srv.stop();
  }

  const okCount = results.filter((r) => r.ok).length;
  return {
    runnerVersion: RUNNER_VERSION,
    mode: 'html2doc',
    format,
    count: results.length,
    okCount,
    allOk: okCount === results.length,
    durationMs: Date.now() - t0,
    outDir,
    results,
  };
}

async function main() {
  const mode = process.argv[2];
  if (!mode || mode === '--help' || mode === '-h') {
    console.log(`blood-plan-runner v${RUNNER_VERSION} — Usage: blood-plan-runner <batch|plan|qa|html2doc|version> < config.json`);
    process.exit(0);
  }
  if (mode === 'version') {
    console.log(JSON.stringify({ runnerVersion: RUNNER_VERSION, hashVersion: HASH_VERSION }));
    process.exit(0);
  }
  const raw = (await readStdin()).trim();
  const cfg = raw ? JSON.parse(raw) : {};
  let out;
  if (mode === 'batch') out = await runBatch(cfg);
  else if (mode === 'plan') out = await runPlan(cfg);
  else if (mode === 'qa') out = await runQa(cfg);
  else if (mode === 'html2doc') out = await runHtml2Doc(cfg);
  else throw new Error(`Unknown mode: ${mode}`);
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, runnerVersion: RUNNER_VERSION, error: String(err?.stack ?? err) }));
  process.exit(1);
});
