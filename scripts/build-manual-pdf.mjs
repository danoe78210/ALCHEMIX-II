#!/usr/bin/env node
/**
 * build-manual-pdf.mjs — Compilateur PDF « Chef de Projet » (charte Venezia 1889)
 *
 * Convertit docs/MANUEL_ALCHEMIX_II.md en docs/exports/AlcheMix_II_Documentation.pdf
 * via Playwright (Chromium) :
 *   - génération 100 % locale (aucun serveur, aucune dépendance réseau) ;
 *   - plan en 5 chapitres : 1 Vision · 2 Architecture · 3 Specs Fonctionnelles ·
 *     4 Architecture Technique & Contrats IPC · 5 QA, Packaging & Roadmap ;
 *   - sommaire PAGINÉ RÉEL en deux passes (mesure des offsets de pagination) ;
 *   - pieds de page "Page X / Y" natifs Playwright (displayHeaderFooter) ;
 *   - protection anti-coupures (break-inside: avoid sur tableaux/encadrés/figures).
 *
 * Usage : node scripts/build-manual-pdf.mjs
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

const _require = createRequire(import.meta.url);
pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
  _require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'),
).href;

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const DOCS = join(ROOT, 'docs');
const EXPORTS = join(DOCS, 'exports');
const SRC_MD = join(DOCS, 'MANUEL_ALCHEMIX_II.md');
const OUT_PDF = join(EXPORTS, 'AlcheMix_II_Documentation.pdf');

// Hauteurs de page A4 (96 dpi) : 297 mm = 1122.52 px ; marge footer Playwright 10 mm = 37.8 px
const PAGE_H_PX = (297 - 10) * 96 / 25.4;      // 1084.72 px utiles par page
const PAGE_W_PX = Math.round(210 * 96 / 25.4); // 793.7 px → 794

/** Échappe les caractères HTML d'une chaîne. */
function esc(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Convertit le Markdown inline (code, gras, italique) d'une ligne. */
function inline(s) {
  let out = esc(s);
  out = out.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return out;
}

function slugify(text) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Convertit une ligne de tableau Markdown « | c1 | c2 | » en cellules. */
function cells(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

/**
 * Analyse le Markdown et produit un tableau de blocs HTML.
 */
function parseMarkdown(md) {
  const lines = md.split(/\r?\n/);
  const blocks = [];
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '') continue;

    // Titres
    const hMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (hMatch) {
      const level = hMatch[1].length;
      const title = inline(hMatch[2]);
      const isToc = level === 2 || level === 3; // chapitres et sous-sections
      const id = slugify(hMatch[2]);
      const tocAttrs = isToc ? ` id="${id}" data-toc data-level="${level}"` : ` id="${id}"`;
      if (isToc) {
        blocks.push({ kind: 'heading', tocLevel: level, id, title: hMatch[2], html: '' });
      }
      blocks.push({ kind: 'raw', html: `<h${level}${tocAttrs}>${title}</h${level}>` });
      continue;
    }

    // Image
    const imgMatch = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(trimmed);
    if (imgMatch) {
      blocks.push({ kind: 'img', alt: imgMatch[1], src: imgMatch[2] });
      continue;
    }

    // Bloc de code (triple backtick) — non utilisé dans le manuel mais géré proprement
    if (/^```/.test(trimmed)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        buf.push(lines[i]);
        i++;
      }
      blocks.push({ kind: 'raw', html: `<pre><code>${esc(buf.join('\n'))}</code></pre>` });
      continue;
    }

    // Tableau GFM (lignes successives commençant par |)
    if (trimmed.startsWith('|')) {
      const tableLines = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        tableLines.push(lines[i]);
        i++;
      }
      i--; // la boucle externe incrémentera encore
      if (tableLines.length >= 2 && /^\s*\|?[\s:|-]+\|?\s*$/.test(tableLines[1].trim())) {
        const head = cells(tableLines[0]);
        const body = tableLines.slice(2).map(cells);
        const trs = body.map((row) => {
          const tds = head.map((_, c) => `<td>${inline(row[c] ?? '')}</td>`).join('');
          return `<tr>${tds}</tr>`;
        }).join('');
        const ths = head.map((h) => `<th>${inline(h)}</th>`).join('');
        blocks.push({
          kind: 'raw',
          html: `<table class="tbl"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`,
        });
} else {
        blocks.push({ kind: 'raw', html: `<p>${inline(trimmed)}</p>` });
      }
      continue;
    }

// Blockquote (encadré pédagogique, éventuellement ✦)
    if (trimmed.startsWith('>')) {
      const buf = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        buf.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      i--;
      const inner = buf.map((l) => inline(l)).join('<br/>');
      const isSash = /✦/.test(inner);
      const cls = isSash ? 'sash' : 'note';
      blocks.push({ kind: 'raw', html: `<div class="${cls}">${inner}</div>` });
      continue;
    }

    // Listes
    const ulMatch = /^(\s*)[-*]\s+(.*)$/.exec(line);
    const olMatch = /^(\s*)\d+\.\s+(.*)$/.exec(line);
    if (ulMatch || olMatch) {
      const ordered = !!olMatch;
      const indent = (olMatch || ulMatch)[1].length;
      const tag = ordered ? 'ol' : 'ul';
      const items = [];
      let first = true;
      let firstIndent = indent;
      while (i < lines.length) {
        const l = lines[i];
        const m = /^(\s*)(?:[-*]|\d+\.)\s+(.*)$/.exec(l);
        if (m) {
          if (first) { firstIndent = m[1].length; first = false; }
          if (m[1].length !== firstIndent) break; // sous-niveau → nouveau bloc géré en externe
          const cont = [m[2]];
          i++;
          while (i < lines.length) {
            const contLine = lines[i];
            if (/^(\s*)(?:[-*]|\d+\.)\s+/.test(contLine)) break;
            if (contLine.trim() === '') { i++; break; }
            cont.push(contLine.trim());
            i++;
          }
          items.push(`<li>${inline(cont.join(' '))}</li>`);
        } else {
          break;
        }
      }
      i--;
      blocks.push({ kind: 'raw', html: `<${tag}>${items.join('')}</${tag}>` });
      continue;
    }

    // Règle horizontale
    if (/^-{3,}\s*$/.test(trimmed)) {
      blocks.push({ kind: 'raw', html: '<hr/>' });
      continue;
    }

    // Paragraphe (avec continuation)
    const para = [trimmed];
    i++;
    while (i < lines.length && lines[i].trim() !== '' &&
           !/^(#{1,4}\s|```|>|\||---|!\[|\d+\.\s|[-*]\s)/.test(lines[i])) {
      para.push(lines[i].trim());
      i++;
    }
    i--;
    blocks.push({ kind: 'raw', html: `<p>${inline(para.join(' '))}</p>` });
  }
  return blocks;
}

/** Compile le Markdown en <body> HTML complet (images en data-URI, sommaire injecté). */
function renderHtml(md, tocHtml, isProbe = false) {
  const blocks = parseMarkdown(md);
  const body = [];
  for (const b of blocks) {
    if (b.kind === 'img') {
      const abs = resolve(DOCS, b.src);
      let dataUri = '';
      if (existsSync(abs) && statSync(abs).size > 0) {
        const ext = b.src.split('.').pop().toLowerCase();
        const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png';
        dataUri = `data:${mime};base64,${readFileSync(abs).toString('base64')}`;
      } else {
        console.error(`[build-manual-pdf] IMAGE MANQUANTE : ${abs}`);
      }
      body.push(`<figure class="fig"><img src="${dataUri}" alt="${esc(b.alt)}"/><figcaption>${inline(b.alt)}</figcaption></figure>`);
    } else if (b.kind === 'raw') {
      body.push(b.html);
    }
  }

  const tocSection = tocHtml === null
    ? '<!--TOC_PROBE-->'
    : `<section class="toc">${tocHtml}</section>`;
  const isProbeMode = isProbe === true || tocHtml === null;

  let doc = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8"/>
<title>AlcheMix II — Manuel du Chef de Projet</title>
<style>
${css}
</style>
</head>
<body>
<div class="sheet">
<header class="cover">
<div class="cover-rule"></div>
<h1 class="doc-title">AlcheMix II</h1>
<p class="doc-subtitle">Manuel du Chef de Projet — Architecture, spécifications fonctionnelles, contrats d'interface &amp; feuille de route</p>
<p class="doc-meta">v0.7.1 · Windows x64 · charte <em>Venezia 1889</em> · généré depuis <code>docs/MANUEL_ALCHEMIX_II.md</code></p>
</header>
${tocSection}
${body.join('\n')}
<footer class="doc-fin">Fin du manuel — AlcheMix II · Venezia 1889</footer>
</div>
</body>
</html>`;

  // Passé probe : marqueurs invisibles PG:n après chaque titre (0 px — ne change pas la pagination)
  if (isProbeMode) {
    let k = -1;
    doc = doc.replace(/(<h[23][^>]*>)/g, (open) => {
      k++;
      return `${open}<span class="pgmark">PG:${k}</span>`;
    });
  }
  return doc;
}

const css = String.raw`
  :root {
    --bg: #17120f;
    --panel: #201a17;
    --brass: #4f4539;
    --brass-hi: #7c6649;
    --gold: #edbf7a;
    --gold-bright: #ffddb0;
    --text: #ece0da;
    --text-dim: #a89a8f;
    --mono: 'JetBrains Mono', 'Cascadia Mono', 'Consolas', monospace;
  }
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    background: var(--bg);
    color: var(--text);
    font-family: 'Space Grotesk', 'Inter', 'Segoe UI', sans-serif;
    font-size: 10pt;
    line-height: 1.45;
    width: ${PAGE_W_PX}px;
  }
  .sheet { padding: 12mm 13mm 8mm 13mm; }

  /* ---- Couverture & sommaire ---- */
  .cover { border-bottom: 2px solid var(--gold); padding-bottom: 3mm; margin-bottom: 4mm; }
  .cover-rule { height: 3px; background: linear-gradient(90deg, var(--gold-bright), var(--gold) 40%, var(--brass) 80%, transparent); margin: 0 0 2.5mm 0; }
  .doc-title { margin: 0; font-size: 26pt; letter-spacing: 0.14em; color: var(--gold); text-transform: uppercase; }
  .doc-subtitle { margin: 1mm 0 0 0; font-size: 11.5pt; color: var(--text); }
  .doc-meta { margin: 1.2mm 0 0 0; font-size: 8pt; color: var(--text-dim); font-family: var(--mono); }

  .toc { margin: 0 0 3mm 0; break-inside: avoid; }
  .toc-title { font-size: 12pt; color: var(--gold); letter-spacing: 0.12em; text-transform: uppercase; border-bottom: 1px solid var(--brass); padding-bottom: 1mm; margin: 0 0 1.8mm 0; }
  .toc-line { display: flex; align-items: baseline; gap: 6px; white-space: nowrap; }
  .toc-line .t { overflow: hidden; }
  .toc-line .d { flex: 1 1 auto; overflow: hidden; }
  .toc-line .d::after { content: '································································'; color: var(--brass); letter-spacing: 2px; }
  .toc-line .p { color: var(--gold); font-family: var(--mono); }
  .toc-line.l2 { font-weight: 600; color: var(--text); font-size: 10pt; margin-top: 0.9mm; }
  .toc-line.l3 { color: var(--text-dim); font-size: 8.5pt; padding-left: 6mm; }

  /* ---- Titres ---- */
  h2, h3 { break-after: avoid; page-break-after: avoid; }
  h2 { color: var(--gold); font-size: 14pt; letter-spacing: 0.05em; margin: 6mm 0 2.5mm 0; break-before: page; page-break-before: always; }
  h2:first-of-type { break-before: auto; page-break-before: auto; }
  h3 { color: var(--gold-bright); font-size: 11pt; margin: 4mm 0 1.8mm 0; border-left: 3px solid var(--brass-hi); padding-left: 3mm; }
  p { margin: 1.6mm 0; }

  /* ---- Listes ---- */
  ul, ol { margin: 1.6mm 0 1.6mm 0; padding-left: 6mm; }
  li { margin: 0.6mm 0; }
  ul > li > ul { margin: 0.4mm 0; }

  /* ---- Encadrés pédagogiques ---- */
  .note, .sash { break-inside: avoid; page-break-inside: avoid; }
  .sash {
    border: 1px solid var(--gold);
    border-left: 4px solid var(--gold);
    background: linear-gradient(180deg, rgba(237, 191, 122, 0.10), rgba(237, 191, 122, 0.03));
    padding: 2.2mm 3mm;
    margin: 2.6mm 0;
    color: var(--text);
    box-shadow: inset 0 1px 0 rgba(255, 221, 176, 0.10);
  }
  .note {
    border: 1px solid var(--brass);
    border-left: 4px solid var(--brass-hi);
    background: var(--panel);
    padding: 2mm 3mm;
    margin: 2.4mm 0;
  }
  .sash strong:first-child, .note strong:first-child { color: var(--gold-bright); }

  /* ---- Tableaux ---- */
  .tbl { width: 100%; border-collapse: collapse; break-inside: avoid; page-break-inside: avoid; margin: 2.4mm 0; }
  .tbl thead th {
    background: linear-gradient(180deg, #2a221a, #1e1712);
    color: var(--gold);
    border: 1px solid var(--brass);
    padding: 1.6mm 2mm;
    text-align: left;
    font-size: 8.5pt;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    box-shadow: inset 0 1px 0 rgba(255, 221, 176, 0.12);
  }
  .tbl td {
    border: 1px solid #3a3128;
    padding: 1.4mm 2mm;
    vertical-align: top;
    font-size: 8.5pt;
  }
  .tbl tbody tr:nth-child(even) { background: rgba(79, 69, 57, 0.14); }

  /* ---- Figures / schémas ---- */
  .fig { margin: 3mm 0; text-align: center; break-inside: avoid; page-break-inside: avoid; }
  .fig img { max-width: 100%; border: 1px solid var(--brass); border-radius: 3px; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.55); }
  .fig figcaption { color: var(--text-dim); font-size: 7.5pt; margin-top: 1mm; font-style: italic; }

  /* ---- Code ---- */
  code { font-family: var(--mono); font-size: 0.92em; color: var(--gold-bright); background: rgba(124, 102, 73, 0.18); padding: 0 1px; border-radius: 2px; }
  pre { break-inside: avoid; }
  .pgmark { display: inline-block; width: 1px; height: 1px; overflow: visible; font-size: 3px; line-height: 1px; color: #17120f; }

  /* ---- Divers ---- */
  hr { border: 0; height: 1px; background: var(--brass); margin: 4mm 0; }
  .doc-fin { margin-top: 6mm; padding-top: 2mm; border-top: 1px solid var(--brass); color: var(--text-dim); font-size: 8pt; text-align: center; }
`;

/** Numéro de page d'un élément porteur de data-toc (props = collection [{top, level, title}]). */
function pageOf(topPx) {
  return Math.floor(topPx / PAGE_H_PX) + 1;
}

/** Construit le HTML du sommaire : { entries } = [{ title, level, page }]. */
function buildTocHtml(entries) {
  const lines = entries.map((e) => {
    const cls = e.level === 2 ? 'l2' : 'l3';
    return `<div class="toc-line ${cls}"><span class="t">${esc(e.title)}</span><span class="d"></span><span class="p">${e.page == null ? '·' : String(e.page)}</span></div>`;
  });
  return `<h1 class="toc-title">Sommaire</h1>${lines.join('\n')}`;
}

/** Extrait le texte de chaque page d'un PDF (pour ancrer les numéros du sommaire). */
async function readPdfPages(path) {
  const data = new Uint8Array(readFileSync(path));
  const doc = await pdfjs.getDocument({
    data,
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
  }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const tc = await p.getTextContent();
    pages.push(tc.items.map((it) => it.str || '').join(' '));
  }
  try { await doc.cleanup(); } catch { /* no-op */ }
  return pages;
}

async function main() {
  if (!existsSync(SRC_MD)) {
    console.error(`[build-manual-pdf] Introuvable : ${SRC_MD}`);
    process.exit(1);
  }
  mkdirSync(EXPORTS, { recursive: true });
  const md = readFileSync(SRC_MD, 'utf8');

  console.log('[build-manual-pdf] Lancement Chromium…');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: PAGE_W_PX, height: 1085 } });
  await page.emulateMedia({ media: 'print' });

  // ----- Passe 1 (probe) : sommaire vierge, génération d'un PDF de référence -----
  const probeHtml = renderHtml(
    md,
    buildTocHtml(
      parseMarkdown(md).filter((b) => b.kind === 'heading').map((b) => ({ title: b.title, level: b.tocLevel, page: null })),
    ),
    true,
  );
  await page.setContent(probeHtml, { waitUntil: 'load' });
  await page.waitForLoadState('networkidle').catch(() => {});
  writeFileSync(join(EXPORTS, '_probe.html'), probeHtml);
  const OUT_PROBE = join(EXPORTS, '_probe.pdf');
  await page.pdf({
    path: OUT_PROBE,
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    margin: { top: 0, right: 0, bottom: '10mm', left: 0 },
    displayHeaderFooter: false,
  });
  // Mesure de secours (offsets de pagination) en cas d'échec d'extraction
  const measured = await page.$$eval('[data-toc]', (els) =>
    els.map((el) => el.getBoundingClientRect().top + window.scrollY),
  );

  // ----- Calibration par relecture PDF (numérotation RÉELLE des pages) -----
  const headings = parseMarkdown(md).filter((b) => b.kind === 'heading');
  const entries = headings.map((h, idx) => ({
    title: h.title,
    level: h.tocLevel,
    page: measured[idx] ? pageOf(measured[idx]) : 1,
  }));
  try {
    const pageTexts = await readPdfPages(OUT_PROBE);
    const pageOfMarker = [];
    pageTexts.forEach((txt, pIdx) => {
      for (const m of txt.matchAll(/PG:(\d+)/g)) pageOfMarker[Number(m[1])] = pIdx + 1;
    });
    for (let idx = 0; idx < entries.length; idx++) {
      if (pageOfMarker[idx] != null) entries[idx].page = pageOfMarker[idx];
    }
    console.log(`[build-manual-pdf] Calibration PDF : ${pageOfMarker.filter((x) => x != null).length}/${entries.length} titres ancrés sur la numérotation réelle (${pageTexts.length} pages).`);
    const byPage = {};
    pageTexts.forEach((t, pIdx) => {
      const ids = [...t.matchAll(/PG:(\d+)/g)].map((m) => Number(m[1]));
      if (ids.length) byPage[pIdx + 1] = ids;
    });
    console.log('[build-manual-pdf]   marqueurs par page : ' +
      Object.entries(byPage).map(([pg, ids]) => `p${pg}=[${ids.join(',')}]`).join('  '));
    // Complétion : les h2 (chapitres) démarrent en haut de page grâce à break-before: page,
    // donc un marqueur manquant hérite de la page de sa première sous-section extraite.
    const nextPages = [];
    let next = null;
    for (let idx = entries.length - 1; idx >= 0; idx--) {
      nextPages[idx] = next;
      if (pageOfMarker[idx] != null) next = pageOfMarker[idx];
    }
    let completed = 0;
    for (let idx = 0; idx < entries.length; idx++) {
      if (pageOfMarker[idx] == null && entries[idx].level === 2 && nextPages[idx] != null) {
        entries[idx].page = nextPages[idx];
        completed++;
      }
    }
    console.log(`[build-manual-pdf]   complétés : ${completed} chapitres (page de leur 1re sous-section).`);
  } catch (calErr) {
    console.warn('[build-manual-pdf] Calibration PDF impossible, repli sur les offsets :', calErr.message);
  }
  console.log('[build-manual-pdf] Passe 1 : sommaire mesuré |' +
    entries.map((e) => `  p.${e.page}  ${'  '.repeat(e.level === 2 ? 0 : 1)}${e.title}`).join('\n'));

  // ----- Passe 2 (finale) : sommaire paginé réel, génération du PDF -----
  const finalHtml = renderHtml(md, buildTocHtml(entries));
  await page.setContent(finalHtml, { waitUntil: 'load' });
  await page.waitForLoadState('networkidle').catch(() => {});

  const totalElems = await page.locator('[data-toc]').count();
  const bodyH = await page.evaluate(() => document.body.scrollHeight);
  const estPages = Math.max(1, Math.ceil(bodyH / PAGE_H_PX));

  await page.pdf({
    path: OUT_PDF,
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    margin: { top: 0, right: 0, bottom: '10mm', left: 0 },
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate: `<div style="width:100%;background:#17120f;color:#edbf7a;font-size:8px;text-align:center;padding-top:3mm;border-top:1px solid #4f4539;">
      <span style="font-family:'JetBrains Mono',Consolas,monospace;letter-spacing:2px;">ALCHEMIX II · VENEZIA 1889 · PAGE <span class="pageNumber"></span> / <span class="totalPages"></span></span>
    </div>`,
  });

  await browser.close();

  // Prévisualisation HTML réutilisable (nettoyée hors Git) + captures optionnelles de contrôle
  writeFileSync(join(EXPORTS, '_manual_preview.html'), finalHtml);
  if (process.env.MANUAL_SHOTS) {
    const shots = process.env.MANUAL_SHOTS.split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => n > 0);
    const b2 = await chromium.launch();
    const p2 = await b2.newPage({ viewport: { width: PAGE_W_PX, height: 1085 } });
    await p2.goto('file://' + join(EXPORTS, '_manual_preview.html').replace(/\\/g, '/'));
    await p2.waitForLoadState('networkidle').catch(() => {});
    for (const n of shots) {
      const y = (n - 1) * 1085;
      const docH = await p2.evaluate(() => Math.max(document.body.scrollHeight, document.documentElement.scrollHeight));
      if (y + 1085 > docH + 4) {
        console.warn(`[shots] page ${n} hors document (docH=${docH}) — capture ignorée`);
        continue;
      }
      await p2.screenshot({
        path: join(EXPORTS, `_shot_p${String(n).padStart(2, '0')}.png`),
        fullPage: true,
        clip: { x: 0, y, width: PAGE_W_PX, height: 1085 },
      });
    }
    await b2.close();
    console.log(`[build-manual-pdf] Captures de contrôle : ${shots.join(', ')}`);
  }

  const size = statSync(OUT_PDF).size;
  rmSync(OUT_PROBE, { force: true });
  rmSync(join(EXPORTS, '_probe.html'), { force: true });
  console.log(`[build-manual-pdf] OK → ${OUT_PDF}`);
  console.log(`[build-manual-pdf] ${size} octets · ${totalElems} entrées de sommaire · flux ~${estPages} pages estimées`);
}

main().catch((err) => {
  console.error('[build-manual-pdf] ÉCHEC :', err);
  process.exit(1);
});