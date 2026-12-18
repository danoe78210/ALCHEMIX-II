// ALC-345 : « STOP & M1 » doit remettre la partition INTÉGRALEMENT à zéro — pas seulement à l'écran.
// Le test prouve les quatre volets du contrat : lecture arrêtée, chrono à 0, mesure/section de retour
// à la première section (compteur du bandeau, tête du Rouleau ET stems réellement appliqués), et
// partition conservée pour une nouvelle écoute.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementRewindComplete.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveArrangementStateAtBar, type MashupArrangementScore } from '$lib/audio/stemMix';
import { scoreBarAtPosition } from '$lib/utils/arrangementPhase';
import { arrangementRewindBar } from '$lib/utils/arrangementLaunch';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const MIXER = read('../src/lib/stores/mixer.svelte.ts');
// ALC-351 : compteur de partition + ARRÊT M1 ont migré du Beatgrid vers 03 • ORGUE.
const VIEW = read('../src/lib/components/BarrelOrganView.svelte');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');

/** Partition de type dialogue : la 1re section est A qui chante, la dernière est le silence. */
const SCORE: MashupArrangementScore = {
  version: '1.0',
  title: 'Duo test (8A × 11B)',
  masterBpm: 96,
  crossfader: 0.5,
  deckA: { role: 'rhythm', startBar: 1 },
  deckB: { role: 'vocal', startBar: 1, entryBar: 13, sourceStartBar: 1 },
  timeline: [
    { bar: 1, deckA: ['drums', 'bass', 'other', 'vocals'], deckB: [], crossfader: 0.5, label: 'Tour 1 — voix A' },
    { bar: 9, deckA: ['drums', 'bass', 'other'], deckB: [], crossfader: 0.5, label: 'Respiration A' },
    { bar: 13, deckA: ['drums', 'bass', 'other'], deckB: ['vocals'], crossfader: 0.5, label: 'Réponse — voix B' },
    { bar: 45, deckA: [], deckB: [], crossfader: 0.5, label: 'Sortie propre' },
  ],
};

/** Partition décalée : elle démarre à M17 — la « mesure de retour » suit `deckA.startBar`. */
const SHIFTED: MashupArrangementScore = {
  ...SCORE,
  deckA: { role: 'rhythm', startBar: 17 },
  timeline: [
    { bar: 17, deckA: ['drums', 'bass', 'other'], deckB: ['vocals'], crossfader: 0.5, label: 'Intro décalée' },
    { bar: 33, deckA: ['drums', 'bass', 'other', 'vocals'], deckB: [], crossfader: 0.5, label: 'Tour A' },
  ],
};

test('la position de retour retombe sur la PREMIÈRE section de la timeline', () => {
  for (const score of [SCORE, SHIFTED]) {
    const returnBar = arrangementRewindBar(score);
    const state = resolveArrangementStateAtBar(score, returnBar);
    assert.equal(state.cue?.bar, score.timeline[0].bar, 'repère actif = 1re section');
    assert.deepEqual(state.stemsA, score.timeline[0].deckA, 'stems A de la 1re section');
    assert.deepEqual(state.stemsB, score.timeline[0].deckB, 'stems B de la 1re section');
    assert.equal(state.nextCueIndex, 1, 'la suite de la partition reste annoncée');
    // Et la tête de lecture, replacée sur l'ancre de départ, est bien mesurée à cette même mesure.
    const barSec = 4 * (60 / 96); // 96 BPM
    const downbeatA = 0.08;
    const posA = downbeatA + (returnBar - 1) * barSec;
    assert.equal(scoreBarAtPosition(posA, downbeatA, barSec), returnBar, 'compteur de mesure = mesure de retour');
  }
  // Le dernier repère joué (silence) n'est jamais celui que l'on retrouve après remise à zéro.
  const last = resolveArrangementStateAtBar(SCORE, 45);
  const back = resolveArrangementStateAtBar(SCORE, arrangementRewindBar(SCORE));
  assert.notDeepEqual(back.stemsA, last.stemsA, 'l’état de la dernière mesure n’est pas celui de M1');
  assert.deepEqual(back.stemsA, ['drums', 'bass', 'other', 'vocals'], 'retour aux stems chantés de M1');
});

test('store : la remise à zéro arrête la lecture, vide le chrono et rétablit l’état de M1', () => {
  // 1) Lecture et lancement interrompus, automatisations libérées, boucle et entrée différée annulées.
  const stop = MIXER.slice(MIXER.indexOf('stopArrangementScore(rewind = false) {'), MIXER.indexOf('private rewindArrangementToStart()'));
  assert.ok(stop.includes('this.startingArrangement = false;'), 'lancement en vol relâché');
  assert.ok(stop.includes('this.arrangementScorePlaying = false;'), 'lecture de partition arrêtée');
  assert.ok(stop.includes('cancelAnimationFrame(this._arrangementRaf)'), 'boucle de partition annulée');
  assert.ok(stop.includes('window.clearTimeout(this._arrBEntryTimer)'), 'entrée différée de B annulée');
  assert.ok(stop.includes('this.releaseSequenceModulations();'), 'modulations de séquence libérées');
  assert.ok(stop.includes('this.clearArrangementFilters();'), 'filtres levés');
  assert.ok(stop.includes('if (rewind) this.rewindArrangementToStart();'), 'remise à zéro enchaînée');

  const rewind = MIXER.slice(MIXER.indexOf('private rewindArrangementToStart()'), MIXER.indexOf('traceArrangement(step: string', MIXER.indexOf('private rewindArrangementToStart()')));
  assert.ok(rewind.length > 400, 'corps de remise à zéro présent');
  // 2) Positions : pause des deux platines, transport à l'arrêt, compteurs et têtes replacés.
  assert.ok(rewind.includes("this.getPlayer(id)?.pause();"), 'pause propre (contexte audio gardé chaud)');
  assert.ok(rewind.includes("this.setTransport(id, 'stopped');"), 'transports à l’arrêt');
  assert.ok(rewind.includes('this.getDeck(id).elapsedSeconds = t;'), 'compteurs de platine replacés');
  assert.ok(rewind.includes('this.getPlayer(id)?.seek(t);'), 'têtes de lecture réellement déplacées');
  assert.ok(rewind.includes('this.arrangementStartPosA') && rewind.includes('this.arrangementStartPosB'), 'ancres de départ A et B utilisées');
  // 3) État de partition : mesure de retour, section de retour, chrono à zéro, stems de M1 rétablis.
  assert.ok(rewind.includes('this.arrangementBarNow = returnBar;'), 'mesure courante ramenée à la mesure de retour');
  assert.ok(rewind.includes('resolveArrangementStateAtBar(score, returnBar)'), 'état résolu à la mesure de retour (loi du moteur)');
  assert.ok(rewind.includes('this.applyArrangementStems(initState, SEQUENCE_SOFT_RAMP_MS);'), 'stems de la 1re section réellement appliqués, en rampe douce');
  assert.ok(rewind.includes('this.arrangementCurrentCueLabel = initState.cue?.label'), 'section affichée = 1re section');
  assert.ok(rewind.includes('this.crossfader ='), 'crossfader du repère de retour rétabli');
  assert.ok(rewind.includes('this.resetGlobalMixClock();'), 'chrono global du mix remis à 00:00');
  assert.ok(rewind.includes('this._arrAppliedKey = \'\';'), 'clé d’application invalidée');
  // 4) Partition conservée : jamais effacée par l'arrêt ni par la remise à zéro.
  assert.ok(!stop.includes('activeArrangementScore = null') && !rewind.includes('activeArrangementScore = null'), 'partition prête pour une nouvelle écoute');
  assert.equal(MIXER.split('activeArrangementScore = null').length - 1, 1, 'un seul point d’effacement (clearArrangementScore)');
  // 5) L'action du bouton reste la seule porte, gardée par la présence de la partition.
  const action = MIXER.slice(MIXER.indexOf('stopAndRewindToM1() {'), MIXER.indexOf('traceArrangement(step: string'));
  assert.ok(action.includes('if (!this.activeArrangementScore) return;') && action.includes('this.stopArrangementScore(true)'));
});

test('affichage : compteur du bandeau et tête du Rouleau lisent la mesure de retour', () => {
  // Bandeau : axe de la partition prioritaire (M1 de la partition, pas la mesure de la platine cible).
  const counter = VIEW.slice(VIEW.indexOf('const rollMeasure = $derived.by'), VIEW.indexOf('// ALC-231 : repères visuels OST'));
  assert.ok(counter.includes('const axisBar = mixerStore.arrangementBarNow;'), 'mesure de partition lue par le bandeau');
  assert.ok(counter.includes('if (axisBar != null) return Math.max(1, axisBar);'), 'aucun repli sur la platine quand la partition est là');
  assert.ok(VIEW.includes('M{rollMeasure} / M{rollAxis}</span>'), 'compteur unique affiché');
  // Rouleau : tête, fraction (platine maître A) et section active sur la même mesure.
  assert.ok(ROLL.includes('const axisBar = mixerStore.arrangementBarNow;'), 'mesure de partition lue par le rouleau');
  // ALC-360 : la tête lit la position fractionnaire du store (même origine que le compteur `M<n>`).
  assert.ok(ROLL.includes('mixerStore.arrangementPlayheadBar ?? playMeasure'), 'position de tête lue au store');
  assert.ok(MIXER.includes('this.arrangementPlayheadBar = scorePositionBar(posA, this._arrDownbeatA, barDur)'), 'tête fractionnaire posée par la boucle du moteur');
  assert.ok(ROLL.includes('const m = playMeasure;'), 'section active dérivée de la mesure affichée');
  assert.ok(VIEW.includes('title={mixerStore.arrangementBarNow != null ? `Mesure courante de la partition (axe maître)'), 'infobulle cohérente après remise à zéro');
  // Le bouton reste accessible et son libellé porte la mesure de retour de la partition chargée.
  assert.ok(VIEW.includes('>ARRÊT M1</VzKey>'), 'libellé ARRÊT M1 (ALC-350)');
  assert.ok(VIEW.includes('onclick={() => mixerStore.stopAndRewindToM1()}'), 'action branchée');
});
