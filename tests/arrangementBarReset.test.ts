// ALC-343 : « STOP & M1 » remet réellement le COMPTEUR DE MESURE et la SECTION ACTIVE au début de la
// partition — la mesure affichée vient de l'axe de la partition, plus de l'axe de la platine cible
// (c'était la cause du « M31 figé » après un STOP & M1).
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementBarReset.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scoreBarAtPosition } from '$lib/utils/arrangementPhase';
import { arrangementFirstSectionLabel, arrangementRewindBar } from '$lib/utils/arrangementLaunch';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const MIXER = read('../src/lib/stores/mixer.svelte.ts');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
// ALC-351 : le bandeau de partition et son compteur ont migré du Beatgrid vers 03 • ORGUE.
const VIEW = read('../src/lib/components/BarrelOrganView.svelte');

test('l’ancre de retour tombe EXACTEMENT sur la mesure de retour de la partition', () => {
  // Le lancement pose `_arrDownbeatA = posA − (startBar − 1) × barSec` : la loi de mesure doit donc
  // renvoyer `startBar` (M1 si la partition démarre à M1) pour la position de départ — c'est la
  // preuve que « STOP & M1 » replace la tête sur la 1re section et pas « quelque part ».
  const barSec = 2.5; // 96 BPM
  for (const startBar of [1, 9, 17, 33]) {
    const downbeatA = 0.08; // calibrage downbeat réel (ALC-318)
    const posA = downbeatA + (startBar - 1) * barSec;
    assert.equal(scoreBarAtPosition(posA, downbeatA, barSec), startBar, `M${startBar} retrouvé à l'arrêt`);
    assert.equal(arrangementRewindBar({ deckA: { startBar } }), startBar, 'mesure de retour cohérente');
  }
  // Une tête replacée à M1 reste mesurée à M1 (jamais M0, jamais une mesure négative).
  assert.equal(scoreBarAtPosition(0, 0, barSec), 1);
  assert.equal(scoreBarAtPosition(0.08, 0.08, barSec), 1);
  assert.equal(scoreBarAtPosition(2.4, 0, barSec), 1, 'toujours dans la première mesure');
  assert.equal(scoreBarAtPosition(2.6, 0, barSec), 2, 'la mesure suivante est franchie à la borne');
});

test('section active : la 1re section de la timeline est celle annoncée après remise à zéro', () => {
  assert.equal(arrangementFirstSectionLabel({ timeline: [{ label: 'Intro Groove Funky MIB (8 mes)' }] }), 'Intro Groove Funky MIB (8 mes)');
  assert.equal(arrangementFirstSectionLabel({ timeline: [{ label: '  Ouverture  ' }] }), 'Ouverture', 'libellé nettoyé');
  assert.equal(arrangementFirstSectionLabel({ timeline: [{}] }), null, 'repère non nommé → aucune section annoncée');
  assert.equal(arrangementFirstSectionLabel({ timeline: [] }), null);
  assert.equal(arrangementFirstSectionLabel(null), null);
});

test('store : la mesure courante est publiée sur l’axe de la partition et remise à M1', () => {
  // 1) État unique exposé, nullable (aucune partition → l'affichage retombe sur l'axe platine).
  assert.ok(MIXER.includes('arrangementBarNow = $state<number | null>(null);'), 'état réactif nullable');
  // 2) Le tick de partition lit la loi PURE et publie la mesure affichée.
  const tick = MIXER.slice(MIXER.indexOf('private arrangementTick() {'), MIXER.indexOf('private _applyArrangementDuck()'));
  assert.ok(tick.includes('const bar = scoreBarAtPosition(posA, this._arrDownbeatA, barDur);'), 'mesure lue sur l’axe de la partition');
  assert.ok(tick.includes('this.arrangementBarNow = bar;'), 'mesure publiée à chaque tick');
  assert.ok(!tick.includes('Math.floor(Math.max(0, posA - this._arrDownbeatA) / barDur)'), 'plus de calcul inline divergent');
  // 3) Remise à zéro : la mesure revient à la 1re section, avec le libellé de section effacé.
  const rewind = MIXER.slice(MIXER.indexOf('private rewindArrangementToStart()'), MIXER.indexOf('traceArrangement(step: string', MIXER.indexOf('private rewindArrangementToStart()')));
  // ALC-345 : la remise à zéro passe par l'état résolu de la mesure de retour (loi du moteur), donc
  // le compteur ET la section affichée viennent de la même source que les stems réellement appliqués.
  assert.ok(rewind.includes('const returnBar = this.arrangementReturnBar;'), 'mesure de retour lue une seule fois');
  assert.ok(rewind.includes('this.arrangementBarNow = returnBar;'), 'compteur remis à la mesure de retour');
  assert.ok(rewind.includes('this.arrangementCurrentCueLabel = initState.cue?.label ?? arrangementFirstSectionLabel(score);'), 'section affichée = 1re section de la timeline');
  assert.ok(rewind.includes('this.resetGlobalMixClock();'), 'chrono global remis à zéro');
  assert.ok(rewind.includes('this._arrAppliedKey = \'\';'), 'clé d’application invalidée');
  // 4) Chargement / effacement d'une partition : axe cohérent dès le premier affichage.
  const importFn = MIXER.slice(MIXER.indexOf('importArrangementScoreText(rawText: string)'), MIXER.indexOf('private applyArrangementStems'));
  assert.ok(importFn.includes('this.arrangementBarNow = this.arrangementReturnBar;'), 'partition chargée → 1re section affichée');
  const clearFn = MIXER.slice(MIXER.indexOf('clearArrangementScore() {'), MIXER.indexOf('setCrossfader(value: number)'));
  assert.ok(clearFn.includes('this.arrangementBarNow = null;'), 'partition effacée → plus d’axe de partition');
  // 5) L'arrêt continue de tout relâcher et la partition reste chargée.
  const stop = MIXER.slice(MIXER.indexOf('stopArrangementScore(rewind = false) {'), MIXER.indexOf('private rewindArrangementToStart()'));
  assert.ok(stop.includes('this.arrangementScorePlaying = false;') && stop.includes('this.startingArrangement = false;'), 'états de lecture et de démarrage à false');
  assert.ok(stop.includes('this.releaseSequenceModulations();'), 'modulations libérées');
  assert.ok(stop.includes('if (rewind) this.rewindArrangementToStart();'), 'remise à zéro enchaînée par le drapeau');
  assert.ok(!stop.includes('activeArrangementScore = null'), 'partition conservée pour la relance');
});

test('bandeau : le compteur M<n> / M<axe> lit l’axe de la partition quand elle est chargée', () => {
  const counter = VIEW.slice(VIEW.indexOf('const rollMeasure = $derived.by'), VIEW.indexOf('// ALC-231 : repères visuels OST'));
  assert.ok(counter.includes('const axisBar = mixerStore.arrangementBarNow;'), 'axe de partition prioritaire');
  assert.ok(counter.includes('if (axisBar != null) return Math.max(1, axisBar);'), 'mesure de partition utilisée telle quelle');
  assert.ok(counter.includes('measureIndexForTime(d.elapsedSeconds ?? 0, bs)'), 'repli inchangé sur l’axe de la platine cible');
  assert.ok(VIEW.includes('M{rollMeasure} / M{rollAxis}</span>'), 'compteur unique affiché');
  assert.ok(VIEW.includes('Mesure courante de la partition (axe maître) / étendue du Rouleau'), 'infobulle explicite quand une partition est chargée');
});

test('rouleau : tête, section active et commentaire suivent la même mesure de partition', () => {
  assert.ok(ROLL.includes('const axisBar = mixerStore.arrangementBarNow;'), 'mesure de partition lue par le rouleau');
  assert.ok(ROLL.includes('if (axisBar != null && score) return Math.max(1, axisBar);'), 'priorité à l’axe de partition');
  // ALC-360 : la tête de lecture ne recalcule plus sa propre fraction sur la platine — elle lit la
  // position FRACTIONNAIRE du store (`arrangementPlayheadBar`), posée par la MÊME loi que le compteur.
  assert.ok(ROLL.includes('mixerStore.arrangementPlayheadBar ?? playMeasure'), 'position de tête lue au store quand une partition existe');
  assert.ok(MIXER.includes('this.arrangementBarNow = bar;') && MIXER.includes('scorePositionBar(posA, this._arrDownbeatA, barDur)'), 'compteur et tête partagent la même origine');
  // `chapterActive` (section en surbrillance) et le commentaire dérivent de `playMeasure`, donc de M1.
  const chapterActive = ROLL.slice(ROLL.indexOf('const chapterActive = $derived.by'), ROLL.indexOf('const chapterActive = $derived.by') + 200);
  assert.ok(chapterActive.includes('const m = playMeasure;'), 'section active dérivée de la mesure affichée');
  assert.ok(chapterActive.includes('chapters.findIndex((c) => m >= c.bar && m <= c.endBar)'), '1re section retrouvée à M1');
});
