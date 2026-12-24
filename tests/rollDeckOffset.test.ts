// ALC-391 — la silhouette d'une platine se dessine sur une mesure de FICHIER, pas sur une mesure de
// SCORE.
//
// Défaut constaté à l'écran : la forme d'onde de B · VOIX ne correspondait pas à l'audio réellement
// entendu. Cause : `segWave` échantillonnait l'enveloppe de B à `seg.bar` (mesure du SCORE) alors que
// la loi d'ALC-311 décale la platine B dans son fichier : `barB(s) = sourceStartBar + (s − 1)`.
// Avec `sourceStartBar = 17`, la mesure 25 du score est la mesure 41 du fichier — le rouleau montrait
// donc un autre passage du morceau que celui qui sonnait.
// Lancement : node --import ./tests/loader.mjs --test tests/rollDeckOffset.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deckBarForScoreBar } from '$lib/utils/arrangementPhase';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');

test('ALC-391 : loi de conversion mesure de score → mesure de fichier', () => {
  assert.equal(deckBarForScoreBar(1, 1), 1, 'décalage de 1 : identité');
  assert.equal(deckBarForScoreBar(25, 1), 25);
  assert.equal(deckBarForScoreBar(25, 17), 41, 'sourceStartBar 17 : M25 du score = M41 du fichier');
  assert.equal(deckBarForScoreBar(9, 33), 41);
  assert.equal(deckBarForScoreBar(25, undefined), 25, 'sans décalage déclaré, identité');
  assert.equal(deckBarForScoreBar(25, null), 25);
  // Entrées absurdes : bornées, jamais NaN ni 0.
  assert.equal(deckBarForScoreBar(0, 1), 1);
  assert.equal(deckBarForScoreBar(25, 0), 25, 'un décalage 0 est traité comme absent');
  assert.equal(deckBarForScoreBar(25.7, 2.9), 26, 'mesures entières uniquement (2 + 25 − 1)');
  assert.equal(deckBarForScoreBar(Number.NaN, 4), 4);
});

test('ALC-391 : le rouleau passe par la loi au lieu d’échantillonner à la mesure du score', () => {
  assert.ok(
    ROLL.includes('scorePositionBar, sampleReadoutWindow, scoreWaveReadout'),
    'la vue importe la loi partagée avec le moteur'
  );
  assert.ok(!/startBar:\s*seg\.bar\b/.test(ROLL), 'plus aucun échantillonnage à la mesure brute du score');
  // ALC-428 : la fenêtre n'est plus recomposée dans la vue — elle SORT du relevé, partagé par toutes
  // les couches (travées, couche Phrase & Souffle, bande supérieure).
  // ALC-429 : les travées lisent par le relevé, ET passent par le cache de fenêtres (même clé).
  assert.ok(ROLL.includes('waveCache.set(cacheKey, sampleReadoutWindow(readout, env))'), 'les travées lisent par le relevé');
  assert.ok(ROLL.includes('waveCache.get(cacheKey)') && ROLL.includes('waveWindowKey('), 'fenêtres remémorées');
  assert.ok(!/barSecFile/.test(ROLL), 'aucune durée de mesure recalculée à la main');
});

test('ALC-428 : le relevé porte la fenêtre, le décalage de source et la résolution', async () => {
  const { scoreWaveReadout, waveformSampleCount, sampleReadoutWindow } = await import('$lib/utils/arrangementPhase');
  const clock = { masterBpm: 91.6, playbackRate: 1, downbeatSeconds: 12.5 };
  const a = scoreWaveReadout({ deck: 'A', scoreBar: 9, bars: 8, clock, nativeDurationSeconds: 240, sourceStartBar: 8 });
  const b = scoreWaveReadout({ deck: 'B', scoreBar: 9, bars: 8, clock, nativeDurationSeconds: 240, sourceStartBar: 8 });
  assert.equal(a?.startBar, 9, 'la platine A est indexée sur le score');
  assert.equal(b?.startBar, 16, 'la platine B est décalée de sourceStartBar (8 + 9 − 1)');
  assert.equal(b?.endBar, 24, 'la fenêtre fait bien huit mesures');
  assert.equal(a?.anchorSec, 12.5, 'l’ancre vient de l’horloge réelle de la platine');
  assert.equal(a?.playbackRate, 1, 'le ratio appliqué est porté par le relevé');
  assert.equal(a?.sampleCount, waveformSampleCount(8, undefined, ((8 * (60 / 91.6) * 4) / 240) * 1000), 'résolution par la même loi');
  assert.ok((a?.sampleCount ?? 0) >= 16 && (a?.sampleCount ?? 0) <= 240, 'résolution bornée');
  // Une platine non lue (aucune horloge, aucune durée) ne rend AUCUN relevé : rien n'est inventé.
  assert.equal(scoreWaveReadout({ deck: 'A', scoreBar: 1, bars: 4, clock: null, nativeDurationSeconds: 240 }), null);
  assert.equal(scoreWaveReadout({ deck: 'A', scoreBar: 1, bars: 4, clock, nativeDurationSeconds: 0 }), null);
  // L'échantillonnage par le relevé lit bien la fenêtre annoncée.
  const env = Array.from({ length: 100 }, (_, i) => i / 100);
  const pts = sampleReadoutWindow(a!, env);
  assert.ok(pts.length > 0 && pts.length <= 240, 'points produits par la loi');
  assert.ok(pts.every((v) => Number.isFinite(v)), 'aucun point non fini');
  // ALC-392 : au plus DEUX points par bin couvert (la loi interpole, elle ne remplit pas) ; sans
  // contrainte de bins, la résolution reste bornée à la plage du rouleau.
  assert.equal(waveformSampleCount(4, 1200, 2), 4, 'au plus deux points par bin');
  assert.equal(waveformSampleCount(4, 1200), 120, 'résolution bornée à la plage du rouleau');
  assert.equal(waveformSampleCount(4), 24, 'sans largeur connue : six points par mesure, plancher 16');
});
