// ALC-392 — une silhouette doit montrer le PHRASÉ du fichier, pas une bande pleine.
//
// Défaut constaté à l'écran : la courbe de B · VOIX restait un ruban saturé, identique sur toutes les
// mesures, alors que la voix respire, entre en silence et module. Deux causes, toutes deux dans
// l'échantillonnage de l'enveloppe :
//
// 1. l'indice de bin était ENTIER : sur un bloc de 8 mesures et une enveloppe de pics grossière,
//    plusieurs points de dessin tombaient dans le même bin et répétaient la même valeur (escalier) ;
// 2. on demandait plus de points que la fenêtre ne contient de bins : le surplus ne pouvait être que
//    du remplissage ;
// 3. la normalisation se faisait sur le 95ᵉ centile de la PISTE, qui vaut ~le maximum du fichier pour
//    une enveloppe de PICS : toute la courbe écrasait contre le plafond.
//
// Lois retenues : position FRACTIONNAIRE + interpolation linéaire, nombre de points borné par les bins
// réellement couverts, normalisation du bloc pour une enveloppe de REPLI (jamais sous 35 % du centile
// de piste, pour que « plus fort » reste « plus fort »).
// Lancement : node --import ./tests/loader.mjs --test tests/rollWaveShape.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  sourceSecToBinPosition,
  envelopeValueAt,
  waveformPointsForWindow,
  sampleBlockWaveform,
} from '$lib/utils/rollWaveform';

const ROLL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/ArrangementRoll.svelte', import.meta.url)),
  'utf8'
);

const PARAMS = { masterBpm: 96.2, effectivePlaybackRate: 1, anchorSec: 0 };

test('ALC-392 : la position dans l’enveloppe est fractionnaire, pas un indice entier', () => {
  // 251 s, 264 bins : une seconde vaut 1,052 bin.
  assert.ok(Math.abs(sourceSecToBinPosition(0, 251, 264) - 0.0) < 1e-9, 't=0 → position 0');
  const p = sourceSecToBinPosition(100, 251, 264);
  assert.ok(p > 104 && p < 107, `100 s → ${p.toFixed(2)} bin`);
  assert.ok(!Number.isInteger(p), 'la position n’est pas arrondie à l’entier');
  assert.equal(sourceSecToBinPosition(-1, 251, 264), -1, 'hors plage → -1');
  assert.equal(sourceSecToBinPosition(252, 251, 264), -1);
  assert.equal(sourceSecToBinPosition(10, 0, 264), -1, 'durée inconnue → -1');
});

test('ALC-392 : une valeur interpolée ne saute plus d’un bin à l’autre', () => {
  const env = [0, 1, 0, 1];
  assert.equal(envelopeValueAt(env, 0), 0);
  assert.equal(envelopeValueAt(env, 1), 1);
  assert.ok(Math.abs(envelopeValueAt(env, 0.5) - 0.5) < 1e-9, 'mi-chemin → 0,5');
  assert.ok(Math.abs(envelopeValueAt(env, 2.25) - 0.25) < 1e-9, 'quart de bin');
  assert.equal(envelopeValueAt(env, 99), 1, 'position au-delà : bornée au dernier bin');
  assert.equal(envelopeValueAt([], 0.3), 0, 'enveloppe vide → 0, jamais NaN');
});

test('ALC-392 : on ne dessine jamais plus de points que la fenêtre ne contient de bins', () => {
  assert.equal(waveformPointsForWindow(120, 200), 120, 'assez de bins : demande honorée');
  assert.equal(waveformPointsForWindow(120, 20), 40, 'peu de bins : plafond = 2 × bins');
  assert.equal(waveformPointsForWindow(120, 1), 2, 'plancher absolu : 2 points');
  assert.equal(waveformPointsForWindow(Number.NaN, Number.NaN), 2, 'entrées absurdes : valeurs sûres, jamais NaN');
});

test('ALC-392 : une enveloppe grossière rend une COURBE, plus une bande plate', () => {
  // 264 bins sur 251 s ; bloc de 8 mesures à 96,2 BPM ≈ 20 s → ~21 bins couverts.
  const env = new Float32Array(264);
  // Le bloc 1..9 ne couvre que les ~21 premiers bins : la variation doit tomber LÀ-DEDANS.
  for (let i = 0; i < env.length; i++) {
    env[i] = i < 4 ? 0.05 : i < 7 ? 1 : i < 11 ? 0.55 : i < 15 ? 0.25 : i < 19 ? 0.85 : 0.4;
  } // silence, attaque, corps, retrait, relance, fin
  // On reproduit l'appel RÉEL du rouleau : les points sont d'abord bornés par les bins de la fenêtre.
  const binsInWindow = ((8 * 2.495) / 251) * 264; // ≈ 21 bins
  const pts = sampleBlockWaveform({
    ...PARAMS,
    startBar: 1,
    endBar: 9,
    sampleCount: waveformPointsForWindow(120, binsInWindow),
    envelope: env,
    nativeDurationSeconds: 251,
  });
  const distinct = new Set(pts.map((v) => v.toFixed(3)));
  assert.ok(distinct.size >= 8, `la courbe doit varier (${distinct.size} valeurs distinctes)`);
  assert.ok(Math.min(...pts) < 0.2 && Math.max(...pts) > 0.9, 'le silence et le pic sont tous deux visibles');
  // Sans interpolation, l'escalier ne produirait que ~21 valeurs ; on en attend davantage grâce aux
  // transitions, mais jamais 120 valeurs « inventées » au-delà de 2 × bins.
  assert.ok(pts.length <= 42, `points bornés par la fenêtre (${pts.length})`);
});

test('ALC-392 : le rouleau borne les points et normalise le bloc pour une enveloppe de repli', () => {
  // ALC-428 : la résolution n'est plus écrite dans la vue — elle sort de la loi unique
  // (`arrangementPhase.waveformSampleCount`), qui délègue elle-même à `rollWaveform`.
  const PHASE_SRC = readFileSync(fileURLToPath(new URL('../src/lib/utils/arrangementPhase.ts', import.meta.url)), 'utf8');
  assert.ok(
    PHASE_SRC.includes('waveformPointsForWindow(wanted, binsInWindow') && ROLL.includes('sampleReadoutWindow('),
    'points bornés'
  );
  assert.ok(!/waveformPointsForWindow|waveformPointCount/.test(ROLL), 'la vue ne borne plus les points elle-même');
  assert.ok(PHASE_SRC.includes('binsInWindow') && !/binsInWindow/.test(ROLL), 'bins de la fenêtre calculés par la loi, jamais dans la vue');
  // ALC-373 : aucune échelle PAR BLOC — la courbe ne doit pas sauter d'un bloc à l'autre.
  assert.ok(!ROLL.includes('blockP95'), 'aucune normalisation par bloc');
  assert.ok(ROLL.includes('lane.proxy ? points.map((v) => Math.pow('), 'gamma unique appliquée à la piste de repli');
  assert.ok(ROLL.includes('scaleLaneSamples(shaped, lane.p95)'), 'une seule échelle : le centile de la piste');
});
