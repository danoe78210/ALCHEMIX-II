// ALC-324 : tests `node --test` des galvanomètres VU-mètres (mesure RMS/crête réelle, balistique,
// retour en butée gauche) et de l'allègement harmonique / tempo des mashups.
// Lancement : node --import ./tests/loader.mjs --test tests/meterAndClash.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  METER_ATTACK_MS,
  METER_CEIL_DB,
  METER_FLOOR_DB,
  METER_REST_DB,
  NEEDLE_MAX_DEG,
  NEEDLE_MIN_DEG,
  amplitudeFromDb,
  dbFromAmplitude,
  easeMeterValue,
  meterRestState,
  needleAngleForDb,
  nextPeakState,
  peakStateRest,
  readMeterSamples,
} from '$lib/utils/meterLevels';
import {
  HARMONIC_CLASH_FACTOR,
  HARMONIC_TENSION_FACTOR,
  OTHER_COST_MIN_FACTOR,
  combineOtherFactors,
  mashupClashVerdict,
  modifiedStemGain,
} from '$lib/audio/stemMix';

/** Signal sinusoïdal échantillonné (amplitude linéaire `a`). */
function sine(amplitude: number, n = 1024, freqCycles = 8): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amplitude * Math.sin((2 * Math.PI * freqCycles * i) / n);
  return out;
}
/** Même signal en octets signés (voie de repli de WebAudio). */
function bytes(amplitude: number, n = 1024, freqCycles = 8): Uint8Array {
  const s = sine(amplitude, n, freqCycles);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.max(0, Math.min(255, Math.round(128 + s[i] * 128)));
  return out;
}

test('ALC-324 : mesure réelle RMS / crête / saturation, plancher et plafond bornés', () => {
  // ① Signal pleine échelle : RMS ≈ −3 dBFS (sinus), crête ≈ 0 dBFS, saturation détectée.
  const full = readMeterSamples(sine(1));
  assert.ok(Math.abs(full.rms - (-3.01)) < 0.4, `RMS ≈ −3 dBFS, obtenu ${full.rms}`);
  assert.ok(Math.abs(full.peak) < 0.3, `crête ≈ 0 dBFS, obtenu ${full.peak}`);
  assert.equal(full.clipped, true, 'crête pleine échelle → témoin PEAK');
  // ② Signal à −20 dB : la crête suit l'amplitude, sans saturation.
  const quiet = readMeterSamples(sine(0.1));
  assert.ok(Math.abs(quiet.peak - (-20)) < 0.4, `crête ≈ −20 dBFS, obtenu ${quiet.peak}`);
  assert.equal(quiet.clipped, false);
  // ③ Silence : plancher, jamais -Infinity ni NaN.
  const silent = readMeterSamples(new Float32Array(1024));
  assert.equal(silent.rms, METER_FLOOR_DB);
  assert.equal(silent.peak, METER_FLOOR_DB);
  assert.equal(silent.clipped, false);
  // ④ Voie octets (repli) : mesure équivalente à la voie flottante à la quantification près.
  const viaByte = readMeterSamples(bytes(0.5));
  const viaFloat = readMeterSamples(sine(0.5));
  assert.ok(Math.abs(viaByte.peak - viaFloat.peak) < 0.5, `voie octets ≈ voie flottante (${viaByte.peak} vs ${viaFloat.peak})`);
  // ⑤ Conversions symétriques et bornées.
  assert.ok(Math.abs(dbFromAmplitude(amplitudeFromDb(-6)) - (-6)) < 1e-6);
  assert.equal(dbFromAmplitude(0), METER_FLOOR_DB);
  assert.equal(dbFromAmplitude(Number.NaN), METER_FLOOR_DB);
  assert.equal(dbFromAmplitude(10), METER_CEIL_DB);
  assert.equal(amplitudeFromDb(METER_FLOOR_DB - 10), 0);
  assert.equal(readMeterSamples(new Float32Array(0)).rms, METER_FLOOR_DB);
});

test('ALC-324 : balistique d’aiguille — attaque rapide, relâchement amorti, butée gauche à l’arrêt', () => {
  const dt = 1 / 60;
  // ① Attaque : après 2 trames (33 ms), l'aiguille a parcouru l'essentiel de l'écart (τ = 30 ms).
  // ALC-326 : les valeurs sont relatives à l'ÉCHELLE (`METER_REST_DB` = butée gauche, -40 dBFS) et non
  // plus à un plancher fixe : τ = 30 ms, dt = 16,7 ms → 1 − e^(−0,556) ≈ 42,6 % de l'écart par trame.
  const span = 0 - METER_REST_DB; // amplitude totale de la consigne (dB)
  let v = METER_REST_DB;
  v = easeMeterValue(v, 0, dt);
  const attack1 = Math.abs(v - METER_REST_DB) / span;
  assert.ok(attack1 > 0.38 && attack1 < 0.48, `attaque franche ≈ 43 % de l'écart en une trame (${(attack1 * 100).toFixed(0)} %)`);
  const afterTwo = easeMeterValue(v, 0, dt);
  const attack2 = Math.abs(afterTwo - METER_REST_DB) / span;
  assert.ok(attack2 > 0.6 && attack2 < 0.72, `≈ 2 trames → 67 % de l'écart parcouru (${(attack2 * 100).toFixed(0)} %)`);
  // ② Relâchement : bien plus lent que l'attaque (τ = 300 ms), donc la descente est graduelle.
  const release1 = easeMeterValue(0, METER_REST_DB, dt);
  const dec1 = Math.abs(release1 - 0) / span;
  assert.ok(dec1 > 0.02 && dec1 < 0.1, `relâchement amorti : ~5 % de l'écart par trame (${(dec1 * 100).toFixed(1)} %)`);
  const release2 = easeMeterValue(release1, METER_REST_DB, dt);
  assert.ok(release2 > release1 - 5, 'descente progressive, jamais un saut');
  // La montée couvre en une trame nettement plus de terrain que la descente.
  assert.ok(
    Math.abs(easeMeterValue(METER_REST_DB, 0, dt) - METER_REST_DB) >
      Math.abs(easeMeterValue(0, METER_REST_DB, dt) - 0),
    'attaque plus rapide que le relâchement'
  );
  // ③ Bornes : aucune trame ne sort de l'échelle, et une consigne hors échelle converge vers la butée.
  let hot = 0;
  for (let i = 0; i < 200; i++) {
    hot = easeMeterValue(hot, 99, dt);
    assert.ok(hot <= METER_CEIL_DB, 'jamais au-delà du plafond');
  }
  assert.ok(Math.abs(hot - METER_CEIL_DB) < 0.01, `consigne 99 dBFS → butée haute (${hot.toFixed(3)})`);
  let cold = 0;
  for (let i = 0; i < 200; i++) {
    cold = easeMeterValue(cold, -999, dt);
    assert.ok(cold >= METER_FLOOR_DB, 'jamais sous le plancher');
  }
  assert.ok(Math.abs(cold - METER_FLOOR_DB) < 0.01, `butée basse approchée asymptotiquement (${cold.toFixed(4)})`);
  assert.ok(Number.isFinite(easeMeterValue(Number.NaN, Number.NaN, Number.NaN)));
  // ④ Arrêt de lecture : la cible devient le repos et l'aiguille y revient (butée gauche).
  let stopped = -2;
  for (let i = 0; i < 60; i++) stopped = easeMeterValue(stopped, METER_REST_DB, dt);
  // ALC-326 : 1 s = 3,3 τ (τ = 300 ms) → il reste ~4 % de l'écart, soit ~1,5 dB sur une échelle de
  // 40 dB : l'aiguille est bien « en butée » au bout d'une seconde, sans y sauter.
  assert.ok(Math.abs(stopped - METER_REST_DB) < 2, `retour en butée gauche (${stopped.toFixed(2)} dBFS)`);
  const rest = meterRestState();
  assert.equal(rest.displayDb, METER_REST_DB);
  assert.equal(rest.lit, false);
  assert.equal(rest.angle, needleAngleForDb(METER_REST_DB));
  // ⑤ Angle : butée gauche au repos et moins, butée haute bornée, jamais de rotation invalide.
  assert.equal(needleAngleForDb(METER_REST_DB), NEEDLE_MIN_DEG);
  assert.equal(needleAngleForDb(-120), NEEDLE_MIN_DEG);
  assert.equal(needleAngleForDb(5), NEEDLE_MAX_DEG);
  assert.equal(needleAngleForDb(99), NEEDLE_MAX_DEG);
  assert.ok(Number.isFinite(needleAngleForDb(Number.NaN)));
  assert.ok(needleAngleForDb(0) > needleAngleForDb(-10), 'l’angle croît avec le niveau');
});

test('ALC-324 : témoin PEAK — relève au pic, maintien puis décroissance, extinction sous le seuil', () => {
  const dt = 1 / 60;
  // ① Un pic à −1 dB (sous le seuil 0 dBFS) n'allume rien.
  let st = nextPeakState(peakStateRest(), -1, dt);
  assert.equal(st.lit, false);
  assert.equal(st.holdLeftSeconds, 0);
  // ② Un pic à 0 dBFS allume le témoin ET arme un maintien de 1,2 s.
  st = nextPeakState(st, 0, dt);
  assert.equal(st.lit, true);
  assert.equal(st.holdDb, 0);
  assert.ok(Math.abs(st.holdLeftSeconds - 1.2) < 1e-6, `maintien armé 1,2 s (${st.holdLeftSeconds})`);
  // ③ Sans nouveau pic, le témoin RESTE allumé pendant tout le maintien (~1,2 s) — c'est l'intérêt du
  //    témoin de crête — puis s'éteint, pendant que le niveau de maintien décroît à 18,75 dB/s.
  let steps = 0;
  let s2 = st;
  while (s2.lit && steps < 600) {
    s2 = nextPeakState(s2, METER_FLOOR_DB, dt);
    steps++;
  }
  assert.ok(steps > 50 && steps < 90, `extinction après ~1,2 s (${(steps / 60).toFixed(2)} s)`);
  assert.ok(s2.holdDb < 0 && s2.holdDb >= METER_FLOOR_DB, 'niveau de maintien retombé, borné au plancher');
  // ④ Un nouveau pic pendant le maintien le rallume et réarme la durée.
  const relit = nextPeakState(st, 0.5, dt);
  assert.equal(relit.lit, true);
  assert.ok(relit.holdLeftSeconds > 1.19);
  // ⑤ Passé à l'arrêt, l'état de repos éteint le témoin sans attendre.
  assert.equal(meterRestState().lit, false);
  assert.equal(peakStateRest().lit, false);
  // ⑥ Entrées corrompues : aucune exception, état borné.
  const bad = nextPeakState({ holdDb: Number.NaN, lit: true, holdLeftSeconds: Number.NaN }, Number.NaN, Number.NaN);
  assert.ok(Number.isFinite(bad.holdDb) && bad.lit === false);
});

test('ALC-324 : allègement harmonique / tempo — clés voisines inchangées, écarts marqués allégés', () => {
  // ① Clés voisines ou relatives + tempos alignés : aucun allègement (dense autorisé).
  const ok = mashupClashVerdict({ camelotA: '8A', camelotB: '8B', bpmA: 120, bpmB: 122 });
  assert.equal(ok.severity, 'none');
  assert.equal(ok.factor, 1);
  const adj = mashupClashVerdict({ camelotA: '8A', camelotB: '9A', bpmA: 120, bpmB: 123 });
  assert.equal(adj.factor, 1, 'quinte voisine = mix harmonique optimal');
  // ② Écart ≥ 3 quintes (hors relatif) : allègement franc de `other` sous le chant.
  const clash = mashupClashVerdict({ camelotA: '8A', camelotB: '3A', bpmA: 120, bpmB: 122 });
  assert.equal(clash.severity, 'clash');
  assert.equal(clash.factor, HARMONIC_CLASH_FACTOR);
  assert.equal(clash.ring, 5);
  assert.match(clash.reason, /écart harmonique/);
  // ③ +2 quintes : tension (facteur intermédiaire, pas une coupure).
  const tension = mashupClashVerdict({ camelotA: '8A', camelotB: '10A', bpmA: 120, bpmB: 124 });
  assert.equal(tension.severity, 'tension');
  assert.equal(tension.factor, HARMONIC_TENSION_FACTOR);
  // ④ Tempo très décalé (malgré clés voisines) : allègement — comparé aux tempos EFFECTIFS.
  const tempo = mashupClashVerdict({ camelotA: '8A', camelotB: '8A', effectiveBpmA: 120, effectiveBpmB: 148 });
  assert.equal(tempo.severity, 'clash');
  // 148 vs 120 BPM = ×1,2333 → écart symétrique de 23,3 % (accélérer ou ralentir, même écart).
  assert.ok(tempo.tempoDelta > 0.23 && tempo.tempoDelta < 0.24, `écart de tempo symétrique (${tempo.tempoDelta})`);
  assert.equal(tempo.factor, HARMONIC_CLASH_FACTOR);
  // ⑤ Clash double (harmonique ET tempo) : allègement maximal, plancher jamais franchi.
  const both = mashupClashVerdict({ camelotA: '8A', camelotB: '3A', effectiveBpmA: 120, effectiveBpmB: 150 });
  assert.equal(both.factor, OTHER_COST_MIN_FACTOR);
  assert.ok(both.factor >= OTHER_COST_MIN_FACTOR && both.factor <= 1);
  // ⑥ Clés inconnues : aucune conclusion hasardeuse (aucun allègement inventé), mais le tempo compte.
  const unknown = mashupClashVerdict({ camelotA: '', camelotB: '', bpmA: 0, bpmB: 0 });
  assert.equal(unknown.severity, 'none');
  assert.equal(unknown.factor, 1);
  // ⑦ Combinaison avec le ducking contextuel : le PLUS FORT allègement gagne, jamais la somme.
  assert.equal(combineOtherFactors(0.4, 0.8), 0.4);
  assert.equal(combineOtherFactors(null, 0.65), 0.65);
  assert.equal(combineOtherFactors(0.01, 0.3), OTHER_COST_MIN_FACTOR, 'plancher respecté');
  assert.equal(combineOtherFactors(undefined, Number.NaN), 1, 'entrées absentes → aucun allègement');
  // ⑧ Application à la loi de gain : drums/bass/voix intacts, mutes du DJ préservés.
  const f = both.factor;
  assert.equal(modifiedStemGain('drums', false, 1, { factor: f }), 1);
  assert.equal(modifiedStemGain('bass', false, 1, { factor: f }), 1);
  assert.equal(modifiedStemGain('vocals', false, 1, { factor: f }), 1);
  assert.equal(modifiedStemGain('other', false, 1, { factor: f }), f);
  assert.equal(modifiedStemGain('other', true, 1, { factor: f }), 0, 'mute manuel du DJ conservé');
  assert.ok(modifiedStemGain('other', false, 1, { factor: f }) > 0, 'jamais une coupure');
});
