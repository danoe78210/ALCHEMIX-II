// ALC-303 : tests `node --test` du calage de PHASE au lancement d'une partition IA.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementPhase.test.ts
// Le store (`mixer.svelte.ts`, runes) n'est pas importable sous Node : on vérifie le CONTRAT exact
// du module pur dont il délègue le calcul des positions de départ (`arrangementPhase.ts`).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  alignArrangementLaunch,
  alignPhaseOnDownbeat,
  entryCatchUpPosition,
  firstBeatSecOf,
  nextBeatOneInstant,
  nudgePhaseSeconds,
  scoreBarAtPosition,
} from '$lib/utils/arrangementPhase';

test('ALC-303 : firstBeatSecOf privilégie la grille ancrée, puis le downbeat, sinon 0', () => {
  // Grille posée par le DJ (« CALER 1 ») : prioritaire, en ms → secondes.
  assert.equal(firstBeatSecOf({ gridOffsetMs: 1_250, firstDownbeatSeconds: 3.4 }), 1.25);
  // Grille non ancrée (0) → repli sur le premier downbeat percussif du stem drums.
  assert.equal(firstBeatSecOf({ gridOffsetMs: 0, firstDownbeatSeconds: 3.4 }), 3.4);
  assert.equal(firstBeatSecOf({ firstDownbeatSeconds: 0.75 }), 0.75);
  // Aucune information exploitable → 0 (jamais NaN, jamais négatif).
  assert.equal(firstBeatSecOf({}), 0);
  assert.equal(firstBeatSecOf({ gridOffsetMs: Number.NaN, firstDownbeatSeconds: null }), 0);
  assert.equal(firstBeatSecOf({ gridOffsetMs: -500, firstDownbeatSeconds: -2 }), 0, 'aucune valeur négative');
});

test('ALC-303 : le Temps 1 de B tombe PILE sur le Temps 1 de A au démarrage', () => {
  // Deux platines ayant un premier temps fort à des endroits différents de leur fichier,
  // même tempo maître (128 BPM → mesure = 1.875 s).
  const barSec = 1.875;
  const firstBeatA = 0.32; // kick détecté tôt côté A
  const firstBeatB = 1.07; // kick détecté plus tard côté B
  const launch = alignArrangementLaunch({
    firstBeatA,
    firstBeatB,
    barSecA: barSec,
    barSecB: barSec,
    startBar: 1,
  });

  assert.equal(launch.posA, firstBeatA, 'bar 1 → A démarre sur son propre premier temps fort');
  assert.equal(launch.posB, firstBeatB, 'bar 1 → B démarre sur son propre premier temps fort');
  assert.equal(launch.phaseDeltaSeconds, 0, 'aucune correction nécessaire à la mesure 1');

  // Preuve du calage : les deux premiers temps forts tombent au MÊME instant après le play().
  const t1A = nextBeatOneInstant(firstBeatA, launch.posA);
  const t1B = nextBeatOneInstant(firstBeatB, launch.posB);
  assert.equal(t1A, t1B, 'T1 de A == T1 de B');
  assert.equal(t1A, 0, 'les deux Temps 1 arrivent exactement au démarrage');

  // Contre-épreuve : l'ancien placement (B posé sur son bar source, grille de B) désalignait la phase.
  const naive = alignArrangementLaunch({
    firstBeatA,
    firstBeatB,
    barSecA: barSec,
    barSecB: barSec,
    startBar: 9,
    sourceStartBar: 1,
  });
  const naiveB = firstBeatB + 0 * barSec; // sourceStartBar = 1 → B restait à son downbeat
  assert.notEqual(
    nextBeatOneInstant(firstBeatB, naiveB),
    nextBeatOneInstant(firstBeatA, naive.posA),
    'l’ancien placement laissait 8 mesures d’écart de phase'
  );
  assert.equal(
    nextBeatOneInstant(firstBeatB, naive.posB),
    nextBeatOneInstant(firstBeatA, naive.posA),
    'le placement corrigé réaligne les Temps 1'
  );
});

test('ALC-303/ALC-311 : grilles de tempo différentes — décalage de source entier, grilles superposables', () => {
  // Même bar de score, mais une octave de tempo distincte (mesure de B deux fois plus longue) : B
  // démarre à sa PROPRE mesure `sourceStartBar` (ALC-311), donc à un multiple entier de ses mesures.
  const launch = alignArrangementLaunch({
    firstBeatA: 0.5,
    firstBeatB: 2.0,
    barSecA: 1.5,
    barSecB: 3.0,
    startBar: 5,
    sourceStartBar: 1,
  });
  assert.equal(launch.posA, 0.5 + 4 * 1.5, 'A : 4 mesures de sa propre grille');
  assert.equal(launch.posB, 2.0 + 4 * 3.0, 'B : 4 mesures de SA grille (bar 5 de son fichier)');
  assert.equal(launch.delayBSec, 0, 'B entre au premier repère joué : aucune attente');
  assert.equal(launch.phaseDeltaSeconds, 0, 'aucune correction vs entrée immédiate');

  // Les deux grilles restent superposables : chaque platine est posée sur une frontière de mesure.
  // (`nextBeatOneInstant` ne modélise que les positions AVANT le premier temps fort : au-delà, ce qui
  // compte est que l'offset soit un nombre entier de mesures, ce que vérifie le modulo.)
  assert.equal((launch.posA - 0.5) % 1.5, 0, 'A posée sur une frontière de mesure');
  assert.equal((launch.posB - 2.0) % 3.0, 0, 'B posée sur une frontière de mesure');
});

test('ALC-311 : sourceStartBar > 1 décale réellement le départ de B dans son fichier', () => {
  const barSec = 2; // 120 BPM, même tempo des deux côtés
  const launch = alignArrangementLaunch({
    firstBeatA: 0.4,
    firstBeatB: 0.9,
    barSecA: barSec,
    barSecB: barSec,
    startBar: 1,
    sourceStartBar: 17, // le refrain de B commence à sa mesure 17 (peakBarB)
  });
  assert.equal(launch.posA, 0.4, 'A au bar 1 de sa grille');
  assert.equal(
    launch.posB,
    0.9 + 16 * barSec,
    'B démarre 16 mesures plus loin dans son fichier (sourceStartBar − 1)'
  );
  assert.equal(launch.delayBSec, 0, 'entrée immédiate : pas d’attente');
  assert.notEqual(launch.posB, 0.9, 'l’ancien placement (bar 1 de B) n’est plus utilisé');
});

test('ALC-311 : entryBar > 1 diffère l’entrée de B et positionne sa mesure d’entrée', () => {
  const barSec = 2;
  const launch = alignArrangementLaunch({
    firstBeatA: 0.4,
    firstBeatB: 0.9,
    barSecA: barSec,
    barSecB: barSec,
    startBar: 1,
    sourceStartBar: 17,
    entryBar: 9, // B n’est audible qu’au bar 9 du score
  });
  assert.equal(launch.delayBSec, 8 * barSec, '8 mesures d’intro de A avant l’entrée de B');
  assert.equal(
    launch.posB,
    0.9 + (17 + 9 - 2) * barSec,
    'B démarre à sa mesure 17 + 8 = bar 25 du score = son bar 25 de fichier'
  );
});

test('ALC-311 : sourceStartBar et entryBar combinés (> 1 tous les deux)', () => {
  const barSec = 2;
  const launch = alignArrangementLaunch({
    firstBeatA: 0.5,
    firstBeatB: 0.25,
    barSecA: barSec,
    barSecB: barSec,
    startBar: 1,
    sourceStartBar: 33, // refrain de B
    entryBar: 17, // 16 mesures d’intro instrumentale de A
  });
  assert.equal(launch.delayBSec, 16 * barSec, 'delayBSec = (entryBar − startBar) · barSecA');
  assert.equal(
    launch.posB,
    0.25 + (33 + 17 - 2) * barSec,
    'offset de départ de B = (sourceStartBar + entryBar − 2) mesures de B'
  );
  assert.equal(
    launch.phaseDeltaSeconds,
    launch.delayBSec,
    'à tempo égal, la correction vs entrée immédiate vaut exactement l’attente'
  );
  // Grilles superposables : le décalage reste un nombre entier de mesures des deux côtés.
  assert.equal((launch.posB - 0.25) % barSec, 0);
  assert.equal((launch.posA - 0.5) % barSec, 0);

  // Bornes : un `entryBar` antérieur au `startBar` ne remonte jamais B avant son entrée propre.
  const prior = alignArrangementLaunch({
    firstBeatA: 0.5,
    firstBeatB: 0.25,
    barSecA: barSec,
    barSecB: barSec,
    startBar: 9,
    sourceStartBar: 1,
    entryBar: 2,
  });
  assert.equal(prior.delayBSec, 0, 'entryBar < startBar → aucune attente');
  assert.equal(prior.posB, 0.25 + 8 * barSec, 'B démarre au bar de score demandé (9)');
});

test('ALC-303 : bornes défensives (startBar, barSec, valeurs non finies)', () => {
  const base = { firstBeatA: 1, firstBeatB: 1, barSecA: 2, barSecB: 2, startBar: 1 };
  assert.equal(alignArrangementLaunch({ ...base, startBar: 0 }).posA, 1, 'startBar < 1 → ramené à 1');
  assert.equal(alignArrangementLaunch({ ...base, startBar: -7 }).posB, 1);
  assert.equal(alignArrangementLaunch({ ...base, startBar: 3.9 }).posA, 1 + 2 * 2, 'startBar décimal tronqué');

  const safe = alignArrangementLaunch({
    firstBeatA: Number.NaN,
    firstBeatB: -3,
    barSecA: Number.NaN,
    barSecB: 0,
    startBar: Number.NaN,
  });
  assert.equal(safe.posA, 0, 'NaN → 0, barSec par défaut 2, startBar par défaut 1');
  assert.equal(safe.posB, 0);

  assert.equal(scoreBarAtPosition(1 + 4 * 2, 1, 2), 5, 'position à 4 mesures → bar 5 du score');
  assert.equal(scoreBarAtPosition(0, 1, 2), 1, 'avant le premier temps fort → bar 1');
  assert.equal(scoreBarAtPosition(Number.NaN, Number.NaN, 0), 1, 'jamais < 1');
});

test('ALC-318 : origine de mesure = downbeat RÉEL (jamais 0,000 s) et alignement ±1 temps', () => {
  // 1) Le downbeat réel (après un silence d'encodage de 80 ms) est bien l'origine de la mesure 1 :
  //    `firstBeatSecOf` préfère l'ancrage de grille s'il existe, sinon `firstDownbeatSeconds`.
  assert.equal(firstBeatSecOf({ gridOffsetMs: 0, firstDownbeatSeconds: 0.08 }), 0.08);
  assert.equal(firstBeatSecOf({ gridOffsetMs: null, firstDownbeatSeconds: 0.08 }), 0.08);
  assert.equal(firstBeatSecOf({ gridOffsetMs: 120, firstDownbeatSeconds: 0.08 }), 0.12);
  assert.equal(firstBeatSecOf({ gridOffsetMs: 0, firstDownbeatSeconds: null }), 0);
  assert.equal(firstBeatSecOf({ gridOffsetMs: null, firstDownbeatSeconds: null }), 0);

  // 2) Alignement de phase sur le downbeat : le Temps 1 de B tombe sur celui de A. Avec les deux
  //    downbeats à 0,08 s et un temps de B de 0,5 s (120 BPM), B se cale au temps ENTIER le plus
  //    proche depuis SON downbeat — jamais sur 0,000 s (ce qui décalait tout le duo de 80 ms).
  const aligned = alignPhaseOnDownbeat({ positionA: 20.6, firstBeatA: 0.08, firstBeatB: 0.08, beatSecB: 0.5 });
  assert.equal(aligned, 20.58);
  const aligned2 = alignPhaseOnDownbeat({ positionA: 20.59, firstBeatA: 0.08, firstBeatB: 0.08, beatSecB: 0.5 });
  assert.equal(aligned2, 20.58, 'résidu de phase absorbé par l’arrondi au temps entier');
  // Le downbeat réel de B peut différer de celui de A (silences d’encodage distincts) : la formule
  // part TOUJOURS des DOWNBEATS respectifs, jamais de la position brute.
  const shifted = alignPhaseOnDownbeat({ positionA: 20.6, firstBeatA: 0.08, firstBeatB: 0.32, beatSecB: 0.5 });
  assert.equal(shifted, 20.82, 'B reste ancré sur SA mesure 1 (0,32 s)');
  // Résidu non nul sur la grille : la position obtenue reste un multiple entier du temps depuis le
  // downbeat de B — c’est la définition du calage « Temps 1 sur Temps 1 ».
  for (const [posA, firstA] of [[10.3, 0.08], [42.41, 0.08], [7.9, 0.32]] as Array<[number, number]>) {
    const p = alignPhaseOnDownbeat({ positionA: posA, firstBeatA: firstA, firstBeatB: 0.32, beatSecB: 0.5 });
    const onGrid = Math.abs(((p - 0.32) / 0.5) - Math.round((p - 0.32) / 0.5)) < 1e-9;
    assert.ok(onGrid, `position ${p} alignée sur la grille de B (temps entier depuis son downbeat)`);
    assert.ok(Math.abs(p - posA) <= 0.5, 'aucun décalage supérieur à un demi-temps');
  }
  // Entrées dégénérées : jamais NaN, jamais négatif.
  assert.equal(alignPhaseOnDownbeat({ positionA: Number.NaN, firstBeatA: 0.08, firstBeatB: 0.08, beatSecB: 0.5 }), 0.08);
  assert.equal(alignPhaseOnDownbeat({ positionA: 1, firstBeatA: 0.08, firstBeatB: 0.08, beatSecB: Number.NaN }), 1.08, 'temps de repli 0,5 s → 2 temps depuis le downbeat');

  // 3) Beat Nudge ±1 temps : décalage exact de `60/BPM` secondes, borné, sans casser la grille.
  const beat = 60 / 120;
  assert.equal(nudgePhaseSeconds(10, 1, beat, 100), 10.5, '+1 temps = +0,5 s à 120 BPM');
  assert.equal(nudgePhaseSeconds(10, -1, beat, 100), 9.5, '-1 temps = -0,5 s');
  assert.equal(nudgePhaseSeconds(0.2, -1, beat, 100), 0, 'borné à 0 (jamais négatif)');
  assert.equal(nudgePhaseSeconds(99.9, 1, beat, 100), 100, 'borné à la durée du morceau');
  assert.equal(nudgePhaseSeconds(10, 0, beat, 100), 10, 'nudge nul = position inchangée');
  assert.equal(nudgePhaseSeconds(10, Number.NaN, beat, 100), 10, 'nudge non fini ignoré');
  // Un nudge d’UN temps conserve la phase sur la grille (même résidu modulo le temps).
  const before = alignPhaseOnDownbeat({ positionA: 20.6, firstBeatA: 0.08, firstBeatB: 0.08, beatSecB: 0.5 });
  const after = nudgePhaseSeconds(before, 1, 0.5, 300);
  assert.equal(((after - 0.08) % 0.5).toFixed(6), ((before - 0.08) % 0.5).toFixed(6));
  assert.equal(after - before, 0.5, 'décalage d’exactement un temps');
});

test('ALC-318 : Beat Nudge SYMÉTRIQUE — +1 puis −1 ramène exactement la même position', () => {
  // Round-trip sur des tempos non entiers (60/BPM irrationnel en base 10) : le décalage d'un temps
  // puis son opposé doit restituer la position d'origine au 6ᵉ décimale près, sans dérive cumulée.
  for (const bpm of [91, 96, 118, 121, 123, 128.4, 137]) {
    const beat = 60 / bpm;
    const pos = 42.345678;
    const plus = nudgePhaseSeconds(pos, 1, beat, 400);
    const back = nudgePhaseSeconds(plus, -1, beat, 400);
    assert.equal(back, pos, `retour exact à ${bpm} BPM`);
    assert.ok(Math.abs(plus - pos - beat) < 1e-6, `+1 temps = +${beat.toFixed(6)} s à ${bpm} BPM`);
  }
  // L'asymétrie ne se produit QU'aux bornes (comportement voulu : jamais de position négative ni
  // au-delà de la durée du morceau).
  assert.equal(nudgePhaseSeconds(nudgePhaseSeconds(0.2, -1, 0.5, 100), 1, 0.5, 100), 0.5, '−1 borné à 0');
  assert.equal(nudgePhaseSeconds(nudgePhaseSeconds(99.8, 1, 0.5, 100), -1, 0.5, 100), 99.5, '+1 borné à la durée');
});

test('ALC-352 : l’entrée DIFFÉRÉE de B rattrape le jitter du minuteur (aucun flottement permanent)', () => {
  // Cas réel : Greensleeves (A, 96 BPM) — B entre 8 mesures plus tard, `posB` figée au lancement.
  const posA = 0.08;
  const posB = 0.12;
  // ① Le minuteur tire à l'heure : aucune correction.
  assert.equal(entryCatchUpPosition({ posA, posB, positionNow: posA, maxLeadSec: 20 }), posB);
  // ② Le minuteur tire 24 ms trop tard : B entre 24 ms plus loin dans SON fichier — le Temps 1 de B
  //    retombe pile sur celui de A. Sans cela, ces 24 ms restaient pour toute la partition.
  const late = entryCatchUpPosition({ posA, posB, positionNow: posA + 0.024, maxLeadSec: 20 });
  assert.equal(late, Number((posB + 0.024).toFixed(6)), 'B rattrape exactement l’avance de A');
  assert.equal(Number((late - posB).toFixed(6)), 0.024);
  // ③ Le jitter ne change pas la position pour la MÊME avance réelle, quelle que soit l'heure du clic.
  for (const pos of [0, 0.5, 12.345]) {
    const r = entryCatchUpPosition({ posA: pos, posB: 3, positionNow: pos + 0.05, maxLeadSec: 30 });
    assert.equal(Number((r - 3).toFixed(6)), 0.05, `avance constante à posA=${pos}`);
  }
  // ④ Horloge en arrière / corrompue : aucune correction (jamais de position négative inventée).
  assert.equal(entryCatchUpPosition({ posA: 10, posB: 4, positionNow: 9.5, maxLeadSec: 20 }), 4);
  assert.equal(entryCatchUpPosition({ posA: 10, posB: 4, positionNow: Number.NaN, maxLeadSec: 20 }), 4);
  assert.equal(entryCatchUpPosition({ posA: 10, posB: 4, positionNow: Number.POSITIVE_INFINITY, maxLeadSec: 20 }), 4);
  // ⑤ Borné : une horloge aberrante (onglet déchargé 3 s) ne projette pas B hors de sa fenêtre
  //    d'entrée — plafond = attente prévue + une mesure.
  const capped = entryCatchUpPosition({ posA: 0, posB: 2, positionNow: 30, maxLeadSec: 16 });
  assert.equal(capped, 18, 'plafond respecté');
  // ⑥ Entrées non finies : repli sûr, jamais `NaN`.
  assert.ok(Number.isFinite(entryCatchUpPosition({ posA: Number.NaN, posB: 1, positionNow: 5, maxLeadSec: Number.NaN })));
  assert.equal(entryCatchUpPosition({ posA: 0, posB: Number.NaN, positionNow: 0, maxLeadSec: 10 }), 0, 'posB illisible → 0, aucune avance');
});
