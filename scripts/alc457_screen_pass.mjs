// ALC-457-5 — vérification à l'écran (app réelle, WebView2 pilotée en CDP 9222).
//   (1) boutons grisés + infobulle de pré-requis, puis activation après DÉBUT et FIN sur la VOIX A
//   (2) la sélection d'une plage ne déplace aucune des huit voies (gabarits + pixels)
//   (3) pointillé des repères visible et continu de VOIX A à VOIX B, distinct de la grille
//   Captures en 1366×768 et 1920×1080. Aucun browser.close() (tuerait l'app Tauri).
import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = 'renders/alc457';
fs.mkdirSync(OUT, { recursive: true });
const R = { genere: new Date().toISOString(), etapes: {}, captures: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const ctx = browser.contexts()[0];
let page = ctx.pages().find((p) => (p.url() || '').includes('1420')) || ctx.pages()[0];
const sess = await ctx.newCDPSession(page);

async function viewport(w, h) { await sess.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(1200); }
async function shot(name) {
  const wh = await page.evaluate(() => `${innerWidth}x${innerHeight}`);
  const p = `${OUT}/${name}-${wh}.png`;
  await page.screenshot({ path: p });
  R.captures.push(p); log('SHOT', p); return p;
}
async function clipShot(name, box) {
  const wh = await page.evaluate(() => `${innerWidth}x${innerHeight}`);
  const p = `${OUT}/${name}-${wh}.png`;
  await page.screenshot({ path: p, clip: box });
  R.captures.push(p); log('SHOT', p); return p;
}

const modalOpen = () => page.evaluate(() => !!document.querySelector('.ed[role="dialog"]') && !!document.querySelector('[data-testid="sample-markers"]'));
const markersText = () => page.evaluate(() => document.querySelector('.ed [data-testid="sample-markers"]')?.textContent?.trim() ?? null);
const notice = () => page.evaluate(() => document.querySelector('.ed .eavis')?.textContent?.trim() ?? null);
const rangeLabel = () => page.evaluate(() => document.querySelector('.ed [data-testid="sample-range-bar"] .erangelbl')?.textContent?.replace(/\s+/g, ' ').trim() ?? null);
const rangeDisabled = () => page.evaluate(() => document.querySelector('.ed [data-testid="sample-range-bar"]')?.hasAttribute('disabled') ?? null);
const btnState = (tid) => page.evaluate((t) => { const b = document.querySelector(`.ed [data-testid="${t}"]`); if (!b) return null; return { disabled: b.hasAttribute('disabled'), title: b.getAttribute('title'), describedby: b.getAttribute('aria-describedby'), label: b.textContent.trim() }; }, tid);
const bladeNow = () => page.evaluate(() => Number(document.querySelector('.ed [aria-label^="Règle graduée"]')?.getAttribute('aria-valuenow')));
const domClick = (tid) => page.evaluate((t) => { const e = document.querySelector(`.ed [data-testid="${t}"]`); if (!e) throw new Error('absent: ' + t); e.click(); }, tid);
const clickTid = async (tid) => { await domClick(tid); await sleep(700); };
const setKind = async (k) => { await page.evaluate((v) => { const s = document.querySelector('.ed [data-testid="sample-marker-kind"]'); s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); }, k); await sleep(300); };
// Lame : clic sur le bord gauche de la règle (mesure la plus basse), puis flèches → jusqu'à la mesure visée.
const setLame = async (bar) => {
  const box = await page.evaluate(() => { const e = document.querySelector('.ed [aria-label^="Règle graduée"]'); const r = e.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), h: Math.round(r.height) }; });
  await page.mouse.click(box.l + 2, box.t + box.h / 2);
  await sleep(300);
  let cur = await bladeNow();
  let n = Math.round((bar - cur) / 4);
  for (let guard = 0; guard < 4 && n !== 0; guard += 1) {
    await page.evaluate((k) => { const e = document.querySelector('.ed [aria-label^="Règle graduée"]'); const key = k > 0 ? 'ArrowRight' : 'ArrowLeft'; for (let i = 0; i < Math.abs(k); i += 1) e.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); }, n);
    await sleep(350);
    const now = await bladeNow();
    if (now === bar) break;
    n = Math.round((bar - now) / 4);
  }
  return bladeNow();
};

// ── État des huit voies : rangée, en-tête, piste ────────────────────────────────────────────────
const laneRects = () => page.evaluate(() => [...document.querySelectorAll('.ed .erow')].map((row) => {
  const h = row.querySelector('.ehcell'); const l = row.querySelector('.elane');
  const rr = row.getBoundingClientRect(); const hr = h?.getBoundingClientRect(); const lr = l?.getBoundingClientRect();
  const r2 = (x) => (x == null ? null : [Math.round(x.left * 100) / 100, Math.round(x.top * 100) / 100, Math.round(x.width * 100) / 100, Math.round(x.height * 100) / 100]);
  return { key: row.getAttribute('data-lane'), vide: row.classList.contains('evide'),
    row: r2(rr), head: r2(hr), lane: r2(lr),
    scrollTop: l?.scrollTop ?? null, scrollHeight: l?.scrollHeight ?? null };
}));
const lanesBox = () => page.evaluate(() => { const e = document.querySelector('.ed .elanes'); const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; });
const headStrip = () => page.evaluate(() => {
  const rows = [...document.querySelectorAll('.ed .erow')];
  if (!rows.length) return null;
  const first = rows[0].querySelector('.ehcell').getBoundingClientRect();
  const last = rows[rows.length - 1].getBoundingClientRect();
  return { x: Math.round(first.left), y: Math.round(first.top), width: Math.round(first.width), height: Math.round(last.bottom - first.top) };
});

// ── Guides (pointillé des repères) ──────────────────────────────────────────────────────────────
const guides = () => page.evaluate(() => [...document.querySelectorAll('.ed .eguide')].map((g) => {
  const r = g.getBoundingClientRect();
  const row = g.closest('.erow');
  const lane = g.closest('.elane');
  const lr = lane.getBoundingClientRect();
  return { laneKey: row?.getAttribute('data-lane') ?? null, label: g.getAttribute('data-guide'),
    x: Math.round(r.left * 100) / 100, w: r.width,
    top: Math.round(r.top * 100) / 100, bottom: Math.round(r.bottom * 100) / 100,
    laneTop: Math.round(lr.top * 100) / 100, laneBottom: Math.round(lr.bottom * 100) / 100,
    bg: getComputedStyle(g).backgroundImage.slice(0, 120),
    after: getComputedStyle(g, '::after').content };
}));
const gridBg = () => page.evaluate(() => { const l = document.querySelector('.ed .erow[data-lane="A:vocals"] .elane'); return l ? getComputedStyle(l).backgroundImage.slice(0, 200) : null; });

// ── 0. Précondition : éditeur ouvert, stems séparés ─────────────────────────────────────────────
if (!(await modalOpen())) {
  log('ÉDITEUR FERMÉ — bootstrap');
  await page.goto('http://localhost:1420/'); await sleep(6000);
  page = ctx.pages().find((p) => (p.url() || '').includes('1420')) || page;
  await viewport(1920, 1080);
  await page.locator('button[aria-label^="LIBRAIRIE"]').first().click(); await sleep(2500);
  const rows = await page.locator('.vz-lib-row').allTextContents();
  log('LIBRAIRIE —', rows.length, 'lignes');
  for (const [t, d] of [['Always the Sun', 'A'], ['No Surprises', 'B']]) {
    const row = page.locator('.vz-lib-row', { hasText: t }).first();
    if (!(await row.count())) { log('LIGNE ABSENTE:', t); continue; }
    const off = row.locator(`button[aria-label="Décharger de la platine ${d}"]`).first();
    if (await off.count()) { await off.click(); await sleep(1200); }
    await row.locator(`button[aria-label="Charger sur la platine ${d}"]`).first().click(); await sleep(2500);
  }
  await sleep(5000);
  await page.locator('button[aria-label^="BEATGRID"]').first().click(); await sleep(2000);
  await page.locator('button[aria-label^="Éditer les samples"]').first().click(); await sleep(3000);
  for (let i = 0; i < 180; i += 1) { if ((await page.locator('[data-testid^="sample-clip-"]').count()) > 0) break; await sleep(1000); }
}
R.etapes.precondition = { modal: await modalOpen(), clips: await page.locator('[data-testid^="sample-clip-"]').count(), markers: await markersText() };
log('PRÉCONDITION —', JSON.stringify(R.etapes.precondition));

// Table rase : retirer d'éventuels repères de calage d'une passe précédente.
await clickTid('sample-tool-select');
for (const [b, k] of [[5, 'start'], [9, 'end'], [13, 'cue']]) { await setLame(b); await setKind(k); await domClick('sample-marker-remove'); await sleep(300); }

// ── 1. Boutons de calage : grisés et infobulle de pré-requis à l'ouverture ─────────────────────
R.etapes.ouverture = {
  aligner: await btnState('sample-align-b-on-marker'),
  cadrer: await btnState('sample-fit-b-in-window'),
  markers: await markersText(),
};
log('1) OUVERTURE — ALIGNER', JSON.stringify(R.etapes.ouverture.aligner));
log('   OUVERTURE — CADRER ', JSON.stringify(R.etapes.ouverture.cadrer));

// 1a. DÉBUT sur la VOIX A
const lame1 = await setLame(5);
await setKind('start');
await clickTid('sample-marker-place');
R.etapes.apresDebut = { lame: lame1, aligner: await btnState('sample-align-b-on-marker'), cadrer: await btnState('sample-fit-b-in-window'), markers: await markersText(), avis: await notice() };
log('1a) DÉBUT M' + lame1 + ' — ALIGNER', JSON.stringify(R.etapes.apresDebut.aligner));
log('    DÉBUT M' + lame1 + ' — CADRER ', JSON.stringify(R.etapes.apresDebut.cadrer));

// 1b. FIN sur la VOIX A
const lame2 = await setLame(9);
await setKind('end');
await clickTid('sample-marker-place');
R.etapes.apresFin = { lame: lame2, aligner: await btnState('sample-align-b-on-marker'), cadrer: await btnState('sample-fit-b-in-window'), markers: await markersText(), avis: await notice() };
log('1b) FIN M' + lame2 + ' — ALIGNER', JSON.stringify(R.etapes.apresFin.aligner));
log('    FIN M' + lame2 + ' — CADRER ', JSON.stringify(R.etapes.apresFin.cadrer));

// ── 2. Sélection d'une plage : les huit voies ne bougent pas ────────────────────────────────────
await clickTid('sample-tool-range');
R.etapes.avantPlage = { rects: await laneRects(), box: await lanesBox(), strip: await headStrip(), rangeLabel: await rangeLabel(), rangeDisabled: await rangeDisabled() };
const stripBefore = await clipShot('alc457-voies-avant-plage', R.etapes.avantPlage.strip);
const boxBefore = await clipShot('alc457-voies-avant-plage-large', R.etapes.avantPlage.box);
// Glisser sur la règle pour tracer la plage.
const rb = await page.evaluate(() => { const e = document.querySelector('.ed [aria-label^="Règle graduée"]'); const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, w: r.width, h: r.height }; });
await page.mouse.move(rb.l + rb.w * 0.30, rb.t + rb.h / 2);
await page.mouse.down();
await page.mouse.move(rb.l + rb.w * 0.55, rb.t + rb.h / 2, { steps: 12 });
await page.mouse.up();
await sleep(900);
R.etapes.apresPlage = { rects: await laneRects(), box: await lanesBox(), strip: await headStrip(), rangeLabel: await rangeLabel(), rangeDisabled: await rangeDisabled() };
const stripAfter = await clipShot('alc457-voies-apres-plage', R.etapes.apresPlage.strip);
const boxAfter = await clipShot('alc457-voies-apres-plage-large', R.etapes.apresPlage.box);
R.etapes.plage = {
  label: R.etapes.apresPlage.rangeLabel,
  stripIdentique: fs.readFileSync(stripBefore).equals(fs.readFileSync(stripAfter)),
  largeIdentique: fs.readFileSync(boxBefore).equals(fs.readFileSync(boxAfter)),
  strip: R.etapes.avantPlage.strip,
  box: R.etapes.avantPlage.box,
  ecarts: R.etapes.avantPlage.rects.map((a, i) => ({ key: a.key, row: JSON.stringify(a.row) === JSON.stringify(R.etapes.apresPlage.rects[i]?.row), head: JSON.stringify(a.head) === JSON.stringify(R.etapes.apresPlage.rects[i]?.head), lane: JSON.stringify(a.lane) === JSON.stringify(R.etapes.apresPlage.rects[i]?.lane) })),
};
log('2) PLAGE —', R.etapes.plage.label, '| pixels en-têtes identiques:', R.etapes.plage.stripIdentique, '| zone large identique:', R.etapes.plage.largeIdentique, '| voies inchangées:', R.etapes.plage.ecarts.every((e) => e.row && e.head && e.lane));

// ── 3. Pointillé des repères : visible et continu de VOIX A à VOIX B ────────────────────────────
await clickTid('sample-guides-toggle');
await sleep(600);
R.etapes.guides = { guides: await guides(), grid: await gridBg(), avis: await notice() };
const gA = R.etapes.guides.guides.filter((g) => g.laneKey === 'A:vocals');
log('3) GUIDES —', R.etapes.guides.guides.length, 'segments | sur A:vocals:', gA.length, '|', JSON.stringify(gA.map((g) => [g.label, g.x])));
if (gA.length) {
  const gx = gA[0].x;
  const laneA = R.etapes.guides.guides.find((g) => g.laneKey === 'A:vocals');
  await clipShot('alc457-guide-voixA', { x: Math.round(gx - 4), y: Math.round(laneA.top + 2), width: 9, height: 30 });
  await clipShot('alc457-guide-etendue', { x: Math.round(gx - 6), y: Math.round(R.etapes.guides.guides.reduce((m, g) => Math.min(m, g.laneTop), Infinity)), width: 13, height: Math.round(R.etapes.guides.guides.reduce((m, g) => Math.max(m, g.laneBottom), 0) - R.etapes.guides.guides.reduce((m, g) => Math.min(m, g.laneTop), Infinity)) });
}

// ── 4. Captures finales aux deux gabarits ───────────────────────────────────────────────────────
await viewport(1920, 1080); await shot('alc457-final');
R.etapes.capture1920 = { inner: await page.evaluate(() => [innerWidth, innerHeight]), rects: await laneRects(), range: await rangeLabel(), rangeDisabled: await rangeDisabled(), box: await lanesBox() };
await viewport(1366, 768); await shot('alc457-final');
R.etapes.capture1366 = { inner: await page.evaluate(() => [innerWidth, innerHeight]), rects: await laneRects(), range: await rangeLabel(), rangeDisabled: await rangeDisabled(), box: await lanesBox() };
log('1920×1080 —', JSON.stringify(R.etapes.capture1920.inner), 'voies:', R.etapes.capture1920.rects.length, 'plage:', R.etapes.capture1920.range);
log('1366×768  —', JSON.stringify(R.etapes.capture1366.inner), 'voies:', R.etapes.capture1366.rects.length, 'plage:', R.etapes.capture1366.range);

fs.writeFileSync(`${OUT}/alc457-resultat.json`, JSON.stringify(R, null, 1));
log('RÉSULTAT', `${OUT}/alc457-resultat.json`);
await sess.detach();
process.exit(0);
