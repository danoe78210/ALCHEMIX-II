// ALC-327 : tests `node --test` de la FACE du galvanomètre (graduations alignées sur l'échelle réelle
// de l'aiguille) et du mouvement de l'aiguille sur signal ACTIF vs REPOS, mesuré sur de vrais
// échantillons (RMS/crête → angle). Aucun DOM, aucun navigateur : la loi pure est partagée avec les
// façades DeckA/DeckB.
// Lancement : node --import ./tests/loader.mjs --test tests/gaugeScale.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GAUGE_TICK_MARKS,
  METER_FLOOR_DB,
  METER_REST_DB,
  NEEDLE_MAX_DB,
  NEEDLE_MAX_DEG,
  NEEDLE_MIN_DEG,
  dbFromAmplitude,
  meterRestState,
  meterZoneForDb,
  needleAngleForDb,
  needleSweepPct,
  readMeterSamples,
} from '$lib/utils/meterLevels';

/** Tampon sinusoïdal synthétique à amplitude donnée (48 kHz, 1024 trames comme l'analyser). */
function sineBuffer(amplitude: number, n = 1024): Float32Array {
  const buf = new Float32Array(n);
  for (let i = 0; i < n; i++) buf[i] = amplitude * Math.sin((2 * Math.PI * i) / 32);
  return buf;
}

test('ALC-327 : les graduations de la face couvrent TOUTE l’échelle de l’aiguille', () => {
  // La butée gauche (-40) est graduée : avant ALC-327 la face restait figée sur `-20 … +5`, donc la
  // butée n'avait AUCUNE marque et la marque « -20 » collait au bord.
  assert.equal(GAUGE_TICK_MARKS[0].db, METER_REST_DB, 'première graduation = butée gauche');
  assert.equal(GAUGE_TICK_MARKS.at(-1)!.db, NEEDLE_MAX_DB, 'dernière graduation = plafond de l’échelle');
  // Croissantes (posées de gauche à droite) et libellées.
  for (let i = 1; i < GAUGE_TICK_MARKS.length; i++) {
    assert.ok(GAUGE_TICK_MARKS[i].db > GAUGE_TICK_MARKS[i - 1].db, 'graduations strictement croissantes');
    assert.ok(GAUGE_TICK_MARKS[i].label.trim().length > 0, 'libellé non vide');
  }
  // Extrémités de la face : 0 % à la butée, 100 % au plafond.
  assert.equal(needleSweepPct(METER_REST_DB), 0);
  assert.equal(needleSweepPct(NEEDLE_MAX_DB), 100);
  assert.equal(needleSweepPct(GAUGE_TICK_MARKS.at(-1)!.db), 100);
});

test('ALC-327 : une graduation et l’aiguille tombent au MÊME endroit pour un même niveau', () => {
  // La position d'une marque (`needleSweepPct`) et l'angle de l'aiguille (`needleAngleForDb`) suivent
  // la MÊME loi linéaire : la face ne peut plus diverger de l'aiguille.
  const span = NEEDLE_MAX_DB - METER_REST_DB;
  for (const t of GAUGE_TICK_MARKS) {
    const pct = needleSweepPct(t.db);
    const expected = ((t.db - METER_REST_DB) / span) * 100;
    assert.ok(Math.abs(pct - expected) < 1e-9, `graduation ${t.label} : ${pct} % ≠ ${expected} %`);
    const angle = needleAngleForDb(t.db);
    const anglePct = ((angle - NEEDLE_MIN_DEG) / (NEEDLE_MAX_DEG - NEEDLE_MIN_DEG)) * 100;
    assert.ok(Math.abs(anglePct - pct) < 1e-6, `angle ${angle.toFixed(2)}° ≠ position ${pct.toFixed(1)} %`);
  }
  // Entrées corrompues : jamais d'exception, on retombe sur la butée.
  assert.equal(needleSweepPct(Number.NaN), 0);
  assert.equal(needleSweepPct(-999), 0);
  assert.equal(needleSweepPct(999), 100);
});

test('ALC-327 : signal ACTIF vs REPOS — l’aiguille quitte vraiment la butée et y revient', () => {
  // Signal ACTIF : un tampon sinusoïdal d'amplitude 0,4 (≈ -11 dBFS RMS) doit engager nettement
  // l'aiguille, pas la laisser dans les premiers degrés de la butée.
  const active = readMeterSamples(sineBuffer(0.4));
  assert.ok(Number.isFinite(active.rms) && active.rms > METER_REST_DB, 'niveau mesuré au-dessus du plancher');
  assert.ok(Math.abs(active.rms - dbFromAmplitude(0.4 / Math.SQRT2)) < 0.05, 'RMS conforme à la loi dB');
  const travel = needleAngleForDb(active.rms) - needleAngleForDb(METER_REST_DB);
  assert.ok(travel > 20, `mouvement visible sur signal actif (${travel.toFixed(1)}°)`);

  // Signal FORT : la zone chaude est atteinte (couleur d'aiguille différente du calme).
  const hot = readMeterSamples(sineBuffer(0.85));
  assert.equal(meterZoneForDb(hot.rms), 'hot', 'signal fort → zone chaude');
  assert.equal(meterZoneForDb(active.rms), 'nominal', 'signal modéré → zone nominale');
  assert.ok(needleAngleForDb(hot.rms) > needleAngleForDb(active.rms), 'le fort va plus loin que le modéré');

  // REPOS : un tampon silencieux ramène l'aiguille en butée EXACTE (arrêt / fin de séquence).
  const silent = readMeterSamples(new Float32Array(1024));
  assert.equal(silent.rms, METER_FLOOR_DB, 'silence = plancher d’affichage');
  assert.equal(silent.clipped, false);
  assert.equal(needleAngleForDb(silent.rms), NEEDLE_MIN_DEG, 'silence → butée gauche');
  const rest = meterRestState();
  assert.equal(rest.angle, NEEDLE_MIN_DEG, 'état de repos = butée gauche exacte');
  assert.equal(rest.displayDb, METER_REST_DB);
  // Un tampon vide ne lève jamais d'exception et reste au repos.
  assert.equal(readMeterSamples(new Float32Array(0)).rms, METER_FLOOR_DB);
});
