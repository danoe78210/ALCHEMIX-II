// ALC-455-7 — passe de vérification à l'écran (app réelle, WebView2 via CDP).
//   Tous les clics sont des clics DOM ; la lame est posée par un clic sur la règle (calibré) puis
//   quelques flèches — jamais 600 frappes (le renderer WebView2 rechargeait sous la rafale).
//   1) repère DÉBUT sur la Voix A   2) ALIGNER B SUR A-DÉBUT (clip B avant/après, sample-clip-seed-B-vocals)
//   3) ANNULER (retour EXACT)       4) nature via le select DÉBUT→FIN→REPÈRE (drapeau rendu)
//   5) captures 1366×768 et 1920×1080
import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = 'renders/alc455';
fs.mkdirSync(OUT, { recursive: true });
const R = { genere: new Date().toISOString(), etapes: {}, captures: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const ctx = browser.contexts()[0];
let page = ctx.pages().find((p) => p.url().includes('1420'));
const sess = await ctx.newCDPSession(page);
async function viewport(w, h) { await sess.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(1200); }
async function shot(name, w, h) { const p = `${OUT}/${name}-${w}x${h}.png`; await page.screenshot({ path: p }); R.captures.push(p); log('SHOT', p); }

const clipB = () => page.evaluate(() => {
  const c = document.querySelector('[data-testid="sample-clip-seed-B-vocals"]');
  if (!c) return null;
  const r = c.getBoundingClientRect();
  return { testid: 'sample-clip-seed-B-vocals', styleLeft: c.style.left, bar: c.getAttribute('aria-label'), rectLeft: Math.round(r.left), rectW: Math.round(r.width) };
});
const markers = () => page.evaluate(() => [...document.querySelectorAll('.ed .emarker')].map((m) => {
  const f = m.querySelector('.emflag');
  return { testid: m.getAttribute('data-testid'), kind: m.getAttribute('data-kind'), flag: f?.textContent.trim() ?? null, left: m.style.left, markerBg: getComputedStyle(m).backgroundColor, flagBg: f ? getComputedStyle(f).backgroundColor : null };
}));
const markersText = () => page.evaluate(() => document.querySelector('[data-testid="sample-markers"]')?.textContent?.trim() ?? null);
const notice = () => page.evaluate(() => document.querySelector('.ed .eavis')?.textContent?.trim() ?? null);
const undoState = () => page.evaluate(() => { const b = document.querySelector('[data-testid="sample-undo"]'); return { titre: b?.getAttribute('title') ?? null, actif: !b?.hasAttribute('disabled') }; });
const bladeNow = async () => Number(await page.evaluate(() => document.querySelector('.ed [aria-label^="Règle graduée"]')?.getAttribute('aria-valuenow')));
const modalOpen = () => page.evaluate(() => !!document.querySelector('.ed[role="dialog"]') && !!document.querySelector('[data-testid="sample-markers"]'));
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

// ── 0. État : éditeur ouvert, pistes chargées ; sinon bootstrap ────────────────────────────────
if (!(await modalOpen())) {
  log('ÉDITEUR FERMÉ — bootstrap');
  await page.goto('http://localhost:1420/'); await sleep(6000);
  page = ctx.pages().find((p) => p.url().includes('1420')) || page;
  await viewport(1920, 1080);
  await page.locator('button[aria-label^="LIBRAIRIE"]').first().click(); await sleep(2500);
  for (const [t, d] of [['Always the Sun', 'A'], ['No Surprises', 'B']]) {
    const row = page.locator('.vz-lib-row', { hasText: t }).first();
    const off = row.locator(`button[aria-label="Décharger de la platine ${d}"]`).first();
    if (await off.count()) { await off.click(); await sleep(1200); }
    await row.locator(`button[aria-label="Charger sur la platine ${d}"]`).first().click(); await sleep(2500);
  }
  await sleep(5000);
  await page.locator('button[aria-label^="BEATGRID"]').first().click(); await sleep(2000);
  await page.locator('button[aria-label^="Éditer les samples"]').first().click(); await sleep(3000);
  for (let i = 0; i < 30; i += 1) { if ((await page.locator('[data-testid^="sample-clip-"]').count()) > 0) break; await sleep(1000); }
}
R.etapes.precondition = { modal: await modalOpen(), clipB: await clipB(), markers: await markersText() };
log('PRÉCONDITION —', JSON.stringify(R.etapes.precondition));

// Voix B : 8 mesures à partir de M1 (une voix plus courte que la séquence peut se décaler).
await clickTid('sample-tool-select');
await domClick('sample-clip-seed-B-vocals'); await sleep(400);
await page.locator('.ed input[aria-label="Durée du clip en mesures"]').fill('8'); await sleep(500);
await page.locator('.ed input[aria-label="Position du clip sur la séquence, en mesures"]').fill('1'); await sleep(700);
// Table rase : retirer les repères de calage laissés par une passe précédente.
for (const [b, k] of [[8, 'start'], [12, 'end'], [16, 'cue'], [5, 'start'], [9, 'end'], [13, 'cue']]) {
  await setLame(b); await setKind(k); await domClick('sample-marker-remove'); await sleep(300);
}
R.etapes.etatInitial = { clipB: await clipB(), markers: await markersText() };
log('ÉTAT INITIAL —', JSON.stringify(R.etapes.etatInitial));

// ── 1. Repère DÉBUT sur la Voix A (M5) ─────────────────────────────────────────────────────────
const lame1 = await setLame(5);
await setKind('start');
await clickTid('sample-marker-place');
R.etapes.repereDebut = { lame: lame1, texte: await markersText(), markers: await markers(), avis: await notice(), clipB: await clipB() };
log('1) DÉBUT — lame M' + lame1, '|', R.etapes.repereDebut.texte, '| drapeau', JSON.stringify(R.etapes.repereDebut.markers.map((m) => [m.flag, m.kind, m.markerBg])), '| avis:', R.etapes.repereDebut.avis);
await shot('alc455-03-repere-debut', 1920, 1080);

// ── 2. ALIGNER B SUR A-DÉBUT ───────────────────────────────────────────────────────────────────
const avant = await clipB();
await clickTid('sample-align-b-on-marker');
const apres = await clipB();
R.etapes.aligner = { avant, apres, avis: await notice(), undo: await undoState() };
log('2) ALIGNER —', R.etapes.aligner.avis);
log('   clip Voix B', avant.rectLeft, 'px (', avant.bar, ') →', apres.rectLeft, 'px (', apres.bar, ')');
await shot('alc455-04-aligner-b', 1920, 1080);

// ── 3. ANNULER — retour EXACT ──────────────────────────────────────────────────────────────────
await clickTid('sample-undo');
const apresUndo = await clipB();
R.etapes.annuler = { apres: apresUndo, avis: await notice(), undo: await undoState(),
  retourExact: apresUndo.rectLeft === avant.rectLeft && apresUndo.styleLeft === avant.styleLeft && apresUndo.bar === avant.bar };
log('3) ANNULER — retour exact:', R.etapes.annuler.retourExact, '| clip Voix B', apresUndo.rectLeft, 'px (', apresUndo.bar, ')');
await shot('alc455-05-annuler', 1920, 1080);

// ── 4. Nature du repère via le select : DÉBUT → FIN → REPÈRE (même mesure M5) ──────────────────
const natures = {};
for (const k of ['end', 'cue', 'start']) {
  await setLame(5);
  await setKind(k);
  await clickTid('sample-marker-remove');
  await clickTid('sample-marker-place');
  natures[k] = { texte: await markersText(), markers: await markers(), avis: await notice() };
  log(`4) « ${k} » —`, natures[k].texte, '|', JSON.stringify(natures[k].markers.map((m) => [m.flag, m.markerBg])));
}
R.etapes.natures = natures;

// Trois natures, trois mesures distinctes, pour la preuve visuelle finale.
await setLame(5); await setKind('start'); await clickTid('sample-marker-place');
await setLame(9); await setKind('end'); await clickTid('sample-marker-place');
await setLame(13); await setKind('cue'); await clickTid('sample-marker-place');
R.etapes.troisNatures = { texte: await markersText(), markers: await markers() };
log('4b) trois natures —', R.etapes.troisNatures.texte);

// ── 5. Captures aux deux gabarits ──────────────────────────────────────────────────────────────
await viewport(1920, 1080);
await shot('alc455-final', 1920, 1080);
R.etapes.capture1920 = { markers: await markers(), clipB: await clipB(), texte: await markersText() };
await viewport(1366, 768);
await shot('alc455-final', 1366, 768);
R.etapes.capture1366 = { markers: await markers(), clipB: await clipB(), texte: await markersText() };
log('1920×1080 —', JSON.stringify(R.etapes.capture1920.markers.map((m) => [m.flag, m.left])));
log('1366×768 —', JSON.stringify(R.etapes.capture1366.markers.map((m) => [m.flag, m.left])));

fs.writeFileSync(`${OUT}/alc455-resultat.json`, JSON.stringify(R, null, 1));
log('RÉSULTAT', `${OUT}/alc455-resultat.json`);
await browser.close();
