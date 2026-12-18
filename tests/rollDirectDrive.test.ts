// ALC-366 : contrat du défilement « vrai orgue de barbarie » — marge d'amorce, pilotage DIRECT du
// ruban hors réactivité Svelte, juge de fluidité pur, et liaison du voyant PLAY au lancement.
// Lancement : node --import ./tests/loader.mjs --test tests/rollDirectDrive.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  ORGUE_READ_LINE_RATIO,
  orguePaperTransform,
  orguePxPerBar,
  orgueViewStart,
  rollFluidityReport,
} from '$lib/components/orgue/orgueAdapter';

const read = (rel: string) =>
  readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const ORGAN = read('../src/lib/components/BarrelOrganView.svelte');
const DECK_A = read('../src/lib/components/DeckA.svelte');
const DECK_B = read('../src/lib/components/DeckB.svelte');
const MIXER = read('../src/lib/stores/mixer.svelte.ts');

test('ALC-366 §1 — la marge d’amorce vaut fenêtre × ratio : M1 est sous la barre dès t = 0', () => {
  const AXIS = 96, VISIBLE = 18, AXIS_W = 802;
  const per = orguePxPerBar(AXIS_W, VISIBLE);
  const readLine = AXIS_W * ORGUE_READ_LINE_RATIO;
  assert.equal(per, 802 / 18);
  assert.ok(Math.abs(VISIBLE * ORGUE_READ_LINE_RATIO * per - readLine) < 1e-6, 'la marge d’amorce en pixels EST la barre de lecture');
  const s0 = orgueViewStart(1, AXIS, VISIBLE, { follow: true });
  assert.ok(Math.abs(s0 - (1 - VISIBLE * ORGUE_READ_LINE_RATIO)) < 1e-9, 'bord gauche reculé d’une marge');
  assert.ok(Math.abs(orguePaperTransform(s0, per) - readLine) < 1e-6, 'M1 tombe sous la barre fixe');
  const s = orgueViewStart(1.5, AXIS, VISIBLE, { follow: true });
  assert.ok(Math.abs(s - s0 - 0.5) < 1e-9, 'la fenêtre avance d’exactement une demi-mesure');
  assert.ok(orguePaperTransform(s, per) < orguePaperTransform(s0, per), 'aucune immobilité : le ruban défile vers la gauche dès t = 0');
});

test('ALC-366 §2 — le ruban est piloté par une boucle rAF DIRECTE, hors réactivité Svelte', () => {
  assert.ok(ROLL.includes('const paint = () => {'), 'boucle de rendu dédiée');
  assert.ok(ROLL.includes("el.style.setProperty('--roll-shift-direct', `${px}px`)"), 'écriture de style directe, pixels non arrondis');
  assert.ok(!/const start = Math\.max\(1, bar\)[\s\S]{0,240}Math\.round/.test(ROLL), 'aucun arrondi dans le chemin de défilement');
  assert.ok(ROLL.includes('directRaf = requestAnimationFrame(paint);'), 'une trame = une écriture');
  assert.ok(ROLL.includes("el.style.removeProperty('--roll-shift-direct')"), 'surcharge directe retirée à l’arrêt');
  assert.ok(ROLL.includes("cancelAnimationFrame(directRaf);\n      directRaf = 0;"), 'boucle coupée à l’arrêt de lecture');
  assert.ok(ROLL.includes('onDestroy(() => {') && ROLL.includes('if (directRaf) cancelAnimationFrame(directRaf);'), 'annulation au démontage');
  assert.ok(ROLL.includes('translate3d(var(--roll-shift-direct, var(--roll-shift, 0px)), 0, 0)'), 'surcouche GPU, sans reprise de mise en page');
  assert.ok(ROLL.includes('will-change: transform'), 'couche compositeur préparée');
  assert.ok(ROLL.includes('mixerStore.isArrangementRunning') && ROLL.includes('mixerStore.rollClock'), 'états discrets lus du store');
});

test('ALC-366 §4 — juge de fluidité : régulier → CV ~ 0, par à-coups → CV élevé', () => {
  const regular = Array.from({ length: 120 }, (_, i) => ({ tMs: i * (1000 / 60), shiftPx: -i * 3 }));
  const r = rollFluidityReport(regular);
  assert.equal(r.frames, 120);
  assert.ok(r.cv < 0.01, `CV régulier ~ 0 (${r.cv})`);
  assert.ok(Math.abs(r.maxJumpPx - 3) < 1e-9, 'saut max = pas régulier');
  assert.equal(r.stalls, 0, 'aucune trame immobile');
  const bursty = Array.from({ length: 120 }, (_, i) => ({ tMs: i * (1000 / 60), shiftPx: -Math.floor(i / 2) * 6 }));
  const b = rollFluidityReport(bursty);
  assert.ok(b.cv > 0.5, `CV par à-coups > 0.5 (${b.cv.toFixed(2)})`);
  assert.equal(b.stalls, 60, 'la moitié des trames immobiles');
  assert.equal(rollFluidityReport([]).frames, 0, 'passe vide sans division par zéro');
});

test('ALC-366 §3 — le lancement de partition active bien l’état PLAY attendu', () => {
  assert.ok(ORGAN.includes('const arrRunning = $derived(mixerStore.isArrangementRunning);'), 'état dérivé unique de l’Orgue');
  assert.ok(ORGAN.includes('pressed={arrRunning}'), 'voyant PLAY de l’Orgue allumé en lecture de partition');
  assert.ok(MIXER.includes('get isArrangementRunning(): boolean {') && MIXER.includes('return this.arrangementScorePlaying;'), 'une seule vérité pour « partition en cours »');
  assert.ok(DECK_A.includes("aria-pressed={deck.transport === 'playing'}"), 'pavé PLAY A lié au transport');
  assert.ok(DECK_B.includes("aria-pressed={deck.transport === 'playing'}"), 'pavé PLAY B lié au transport');
  const from = MIXER.indexOf('async launchArrangementScore()');
  const to = MIXER.indexOf('private syncArrangementClock');
  assert.ok(from > 0 && to > from, 'bornes du lancement identifiées');
  const launch = MIXER.slice(from, to);
  const playing = launch.indexOf('this.arrangementScorePlaying = true;');
  const arm = launch.indexOf('this._arrangementRaf = requestAnimationFrame');
  const plays = launch.indexOf('await pa.play()');
  assert.ok(playing > 0 && arm > 0 && plays > 0, 'jalons présents dans le lancement');
  assert.ok(playing < arm, 'état PLAY posé avant l’armement de la boucle');
  assert.ok(playing < plays, 'état PLAY posé avant la lecture audio');
  assert.ok(launch.includes("this.setTransport('A', 'playing');"), 'transport A en lecture dès le clic');
});
