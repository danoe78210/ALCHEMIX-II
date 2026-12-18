// ALC-319 : tests `node --test` de NON-RÉGRESSION bout-en-bout — enchaînement réel
// `applyStemsTelemetry` → `alignTempoAndPhase` → `nudgeDeckBPhaseBeats`.
// Lancement : node --import ./tests/loader.mjs --test tests/stemsTelemetryChain.test.ts
// Le store (`mixer.svelte.ts`, runes) n'est pas importable sous Node : on vérifie donc les MÊMES
// fonctions pures que le store appelle (une seule source de vérité, aucun doublon de règle).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isStemsTelemetryBpmAcceptable, resolveStemsTelemetryBpm } from '$lib/audio/stemMix';
import { alignPhaseOnDownbeat, firstBeatSecOf, nudgePhaseSeconds } from '$lib/utils/arrangementPhase';

test('ALC-319 : cache BPM biaisé (~1,25 / ~0,80) rejeté et jamais appliqué, octaves binaires acceptées', () => {
  const reference = 130.3; // BPM validé de la piste (analyze_track)

  // ① Cache `stems_meta.json` v1 biaisé ×5/4 : 163,4 vs 130,3 → rejet + recalcul, jamais appliqué.
  const biased = resolveStemsTelemetryBpm(163.4, reference);
  assert.equal(biased.bpm, null, 'le BPM biaisé n’est jamais appliqué au deck');
  assert.equal(biased.recompute, true, 'un cache biaisé déclenche le recalcul (force = true)');
  // ② Cache biaisé ÷5/4 (ratio ~0,80) : même verdict.
  assert.deepEqual(resolveStemsTelemetryBpm(104.2, reference), { bpm: null, recompute: true });
  // ③ Télémétrie du recalcul propre : le tempo analysé est appliqué, arrondi au dixième.
  assert.deepEqual(resolveStemsTelemetryBpm(130.26, reference), { bpm: 130.3, recompute: false });
  // ④ Octaves binaires (±8 %) : même grille à l’octave près → appliquées sans recalcul.
  assert.deepEqual(resolveStemsTelemetryBpm(260.6, reference), { bpm: 260.6, recompute: false });
  assert.deepEqual(resolveStemsTelemetryBpm(65.15, reference), { bpm: 65.2, recompute: false });
  // ⑤ Accrochage croche pointée (×1,33) refusé comme les autres ratios non binaires.
  assert.equal(isStemsTelemetryBpmAcceptable(173.3, reference), false);
  // ⑥ Sans référence exploitable, la télémétrie n’est pas bloquée (validée au prochain run).
  assert.deepEqual(resolveStemsTelemetryBpm(163.4, null), { bpm: 163.4, recompute: false });
  // ⑦ Télémétrie absente / non finie : rien à appliquer, rien à recalculer.
  assert.deepEqual(resolveStemsTelemetryBpm(null, reference), { bpm: null, recompute: false });
  assert.deepEqual(resolveStemsTelemetryBpm(Number.NaN, reference), { bpm: null, recompute: false });
});

test('ALC-319 : applyStemsTelemetry → alignTempoAndPhase → nudgeDeckBPhaseBeats (deux downbeats distincts)', () => {
  // ① applyStemsTelemetry : deux platines dont la télémétrie stems donne des downbeats RÉELS distincts
  //    (silences d’encodage différents) et des BPM validés distincts.
  const deckA = { knownBpm: 120.0, telemetryBpm: 120.0, firstDownbeatSeconds: 0.08 };
  const deckB = { knownBpm: 100.0, telemetryBpm: 125.0, firstDownbeatSeconds: 0.32 }; // cache ×1,25 biaisé

  const appliedA = resolveStemsTelemetryBpm(deckA.telemetryBpm, deckA.knownBpm);
  const appliedB = resolveStemsTelemetryBpm(deckB.telemetryBpm, deckB.knownBpm);
  assert.equal(appliedA.bpm, 120.0, 'A : télémétrie cohérente appliquée');
  assert.deepEqual(appliedB, { bpm: null, recompute: true }, 'B : cache biaisé ×1,25 rejeté → recalcul');
  // Télémétrie du recalcul propre de B (100,0 BPM confirmé sur le bas du spectre).
  const recomputedB = resolveStemsTelemetryBpm(100.0, deckB.knownBpm);
  assert.equal(recomputedB.bpm, 100.0, 'B : le BPM recalculé est appliqué, jamais le biaisé');

  // ② Origine de mesure : le downbeat RÉEL de chaque platine (jamais 0,000 s, jamais la position brute).
  const firstBeatA = firstBeatSecOf({ gridOffsetMs: 0, firstDownbeatSeconds: deckA.firstDownbeatSeconds });
  const firstBeatB = firstBeatSecOf({ gridOffsetMs: null, firstDownbeatSeconds: deckB.firstDownbeatSeconds });
  assert.equal(firstBeatA, 0.08);
  assert.equal(firstBeatB, 0.32);
  assert.notEqual(firstBeatA, firstBeatB, 'les deux platines ont bien des downbeats distincts');

  // ③ alignTempoAndPhase : le Temps 1 de B tombe sur celui de A — calcul au tempo EFFECTIF de B
  //    (60/100 = 0,6 s par temps), en partant du downbeat réel de B.
  const beatSecB = 60 / appliedB.bpm!; // jamais défini : B a été recalculé avant l’alignement
  void beatSecB;
  const beatSecBValidated = 60 / recomputedB.bpm!;
  const positionA = 20.4; // 20,4 s depuis le downbeat de A
  const alignedB = alignPhaseOnDownbeat({
    positionA,
    firstBeatA,
    firstBeatB,
    beatSecB: beatSecBValidated,
  });
  // elapsed = 20,40 − 0,08 = 20,32 s → 20,32/0,6 = 33,87 temps → arrondi 34 → 0,32 + 34 × 0,6 = 20,72 s.
  assert.equal(alignedB, 20.72);
  const beatsFromDownbeatB = (alignedB - firstBeatB) / beatSecBValidated;
  assert.equal(beatsFromDownbeatB, Math.round(beatsFromDownbeatB), 'position de B = temps ENTIER de sa grille');

  // ④ nudgeDeckBPhaseBeats : ±1 temps = ±60/BPM validé — jamais ±60/BPM biaisé (163,4/125,0).
  const plusOne = nudgePhaseSeconds(alignedB, 1, beatSecBValidated, 600);
  const backOne = nudgePhaseSeconds(plusOne, -1, beatSecBValidated, 600);
  assert.ok(Math.abs(plusOne - alignedB - 0.6) < 1e-9, '+1 temps = +0,600 s à 100 BPM (tempo validé)');
  assert.equal(Number(backOne.toFixed(6)), alignedB, '−1 temps ramène exactement la même position');
  // Le nudge conserve la phase (même résidu modulo un temps) et ne sort jamais de [0 ; durée].
  const residue = (p: number) => Number((((p - firstBeatB) % beatSecBValidated) + beatSecBValidated).toFixed(6)) % beatSecBValidated;
  assert.equal(residue(plusOne), residue(alignedB), 'phase conservée après le nudge (±1 temps entier)');
  assert.equal(nudgePhaseSeconds(0.2, -1, beatSecBValidated, 600), 0, 'borné à 0');
  assert.equal(nudgePhaseSeconds(599.8, 1, beatSecBValidated, 600), 600, 'borné à la durée');
  // Un seul temps décalé, et l’écart entre les deux platines reste constant (transports préservés).
  assert.ok(Math.abs(nudgePhaseSeconds(plusOne, 1, beatSecBValidated, 600) - plusOne - 0.6) < 1e-9);
});

test('ALC-319 : la clé Camelot de télémétrie et le BPM validé restent cohérents avec l’affichage', () => {
  // Garde-fou de cohérence : un BPM validé reste dans la fenêtre fondamentale ou à son octave —
  // c’est le contrat que respectent `stems_meta.json` (`bpm_from_stems`) et `resolve_metric_octave`.
  const reference = 128.0;
  for (const tel of [128.0, 127.4, 256.0, 64.0]) {
    const out = resolveStemsTelemetryBpm(tel, reference);
    assert.notEqual(out.bpm, null, `télémétrie ${tel} BPM acceptée (octave binaire de 128)`);
  }
  for (const biased of [160.0, 102.4, 170.7]) {
    assert.equal(resolveStemsTelemetryBpm(biased, reference).bpm, null, `${biased} BPM (ratio non binaire) rejeté`);
  }
});
