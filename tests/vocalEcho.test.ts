// ALC-336 : tests `node --test` de l'Écho Vocal A → B (décision pure, profil spatial,
// ouverture/fermeture des créneaux, priorité DJ et libération en fin de séquence).
// Lancement : node --import ./tests/loader.mjs --test tests/vocalEcho.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  VOCAL_ECHO_ATTENUATION_DB,
  VOCAL_ECHO_GAIN,
  VOCAL_ECHO_HIGHPASS_HZ,
  VOCAL_ECHO_LOWPASS_HZ,
  VOCAL_ECHO_NOMINAL_HIGHPASS_HZ,
  VOCAL_ECHO_NOMINAL_LOWPASS_HZ,
  VOCAL_ECHO_REVERB_SEND_FACTOR,
  VOCAL_ECHO_RAMP_MS,
  VOCAL_ECHO_CLOSE_RAMP_MS,
  evaluateVocalEchoOpportunity,
  vocalEchoProfileSpec,
  vocalEchoSlotAt,
  modifiedStemGain,
  sequenceTeardownReset,
} from '$lib/audio/stemMix';

test('ALC-336 : décision positive d’écho vocal A → B sur duo compatible avec respirations de B', () => {
  // Même clé (8A×8A), tempo maîtrisé (120 vs 122 BPM), deux respirations de B (4 temps chacune = 2 s)
  const plan = evaluateVocalEchoOpportunity({
    vocalsReadyA: true,
    vocalsReadyB: true,
    vocalActivityA: 0.32,
    camelotA: '8A',
    camelotB: '8A',
    effectiveBpmA: 120,
    effectiveBpmB: 122,
    masterBpm: 120,
    firstDownbeatSeconds: 0,
    durationSeconds: 180,
    bBreathWindows: [
      { startSeconds: 16, endSeconds: 20 },
      { startSeconds: 48, endSeconds: 52 },
    ],
  });

  assert.equal(plan.eligible, true, 'duo compatible + respirations B → éligible');
  assert.equal(plan.slots.length, 2, '2 créneaux d’écho planifiés');
  assert.ok([0.5, 1, 2].includes(plan.offsetBeats), `offset quantifié (${plan.offsetBeats} tps)`);
  assert.equal(plan.profile.enabled, true);
  assert.equal(plan.profile.attenuationDb, VOCAL_ECHO_ATTENUATION_DB);
  assert.ok(plan.profile.attenuationDb <= -4 && plan.profile.attenuationDb >= -6, 'atténuation dans [−6 ; −4] dB');
  assert.equal(plan.profile.gainLinear, VOCAL_ECHO_GAIN);
  assert.equal(plan.profile.highPassHz, VOCAL_ECHO_HIGHPASS_HZ);
  assert.equal(plan.profile.lowPassHz, VOCAL_ECHO_LOWPASS_HZ);
  assert.equal(plan.profile.reverbSendFactor, VOCAL_ECHO_REVERB_SEND_FACTOR);
  assert.ok(plan.profile.rampMs >= 60 && plan.profile.rampMs <= 90, 'rampe douce 60–90 ms');
  // Vérifier que les créneaux démarrent bien APRÈS l'offset rythmique dans chaque respiration
  assert.ok(plan.slots[0].startSeconds > 16 && plan.slots[0].endSeconds === 20);
  assert.ok(plan.slots[1].startSeconds > 48 && plan.slots[1].endSeconds === 52);
  assert.ok(plan.slots[0].startBar >= 1 && plan.slots[0].endBar >= plan.slots[0].startBar);

  // Relatif A↔B (8A×8B) et voisin ±1 (8A×9A) + tempo à l'octave (120 vs 240) → acceptés aussi
  const rel = evaluateVocalEchoOpportunity({
    vocalsReadyA: true,
    vocalsReadyB: true,
    camelotA: '8A',
    camelotB: '8B',
    effectiveBpmA: 120,
    effectiveBpmB: 240,
    masterBpm: 120,
    bPhraseEnds: [{ endSeconds: 24, nextStartSeconds: 26 }],
  });
  assert.equal(rel.eligible, true, 'relatif 8A×8B + octave 120/240 → éligible');
  assert.equal(rel.slots.length, 1);

  const neighbor = evaluateVocalEchoOpportunity({
    vocalsReadyA: true,
    vocalsReadyB: true,
    camelotA: '8A',
    camelotB: '9A',
    effectiveBpmA: 120,
    effectiveBpmB: 124,
    masterBpm: 120,
    bBreathWindows: [{ startSeconds: 32, endSeconds: 34 }],
  });
  assert.equal(neighbor.eligible, true, 'voisin ±1 quinte (8A×9A) → éligible');
});

test('ALC-336 : refus automatique sur conflit harmonique, écart tempo, stems absents ou mute manuel DJ', () => {
  const base = {
    vocalsReadyA: true,
    vocalsReadyB: true,
    vocalActivityA: 0.3,
    camelotA: '8A',
    camelotB: '8A',
    effectiveBpmA: 120,
    effectiveBpmB: 120,
    masterBpm: 120,
    bBreathWindows: [{ startSeconds: 16, endSeconds: 20 }],
  };

  // ① Conflit harmonique fort (8A vs 11B ou 8A vs 3A)
  const clashKey = evaluateVocalEchoOpportunity({ ...base, camelotB: '11B' });
  assert.equal(clashKey.eligible, false, '8A vs 11B refusé');
  assert.equal(clashKey.slots.length, 0);
  assert.equal(clashKey.profile.enabled, false);

  const clashKey2 = evaluateVocalEchoOpportunity({ ...base, camelotB: '3A' });
  assert.equal(clashKey2.eligible, false, '8A vs 3A refusé');

  // ② Écart de tempo trop marqué (> 12 %)
  const clashTempo = evaluateVocalEchoOpportunity({ ...base, effectiveBpmB: 145 });
  assert.equal(clashTempo.eligible, false, '120 vs 145 BPM refusé');

  // ③ Coupure manuelle du stem `vocals` par le DJ (`_djStemOverride`)
  const djCutA = evaluateVocalEchoOpportunity({ ...base, djCutVocalsA: true });
  assert.equal(djCutA.eligible, false, 'mute manuel DJ sur A.vocals → refus absolu');
  const djCutB = evaluateVocalEchoOpportunity({ ...base, djCutVocalsB: true });
  assert.equal(djCutB.eligible, false, 'mute manuel DJ sur B.vocals → refus absolu');

  // ④ Stems indisponibles ou activité vocale A quasi nulle
  assert.equal(evaluateVocalEchoOpportunity({ ...base, vocalsReadyA: false }).eligible, false);
  assert.equal(evaluateVocalEchoOpportunity({ ...base, vocalsReadyB: false }).eligible, false);
  assert.equal(evaluateVocalEchoOpportunity({ ...base, vocalActivityA: 0.01 }).eligible, false);

  // ⑤ Aucune respiration ou respiration trop courte (< 1 temps = 0,5 s à 120 BPM)
  assert.equal(evaluateVocalEchoOpportunity({ ...base, bBreathWindows: [] }).eligible, false);
  assert.equal(
    evaluateVocalEchoOpportunity({ ...base, bBreathWindows: [{ startSeconds: 16, endSeconds: 16.2 }] }).eligible,
    false
  );
});

test('ALC-336 : ouverture/fermeture des créneaux, anti-collision B, priorité DJ et fin de séquence propre', () => {
  const plan = evaluateVocalEchoOpportunity({
    vocalsReadyA: true,
    vocalsReadyB: true,
    camelotA: '8A',
    camelotB: '8A',
    effectiveBpmA: 120,
    effectiveBpmB: 120,
    masterBpm: 120,
    bBreathWindows: [{ startSeconds: 16, endSeconds: 20 }],
  });
  assert.equal(plan.eligible, true);
  const slot = plan.slots[0];

  // ① Hors créneau → fermé
  assert.equal(vocalEchoSlotAt(plan, 10, false, false), null, 'avant le créneau → fermé');
  assert.equal(vocalEchoSlotAt(plan, 21, false, false), null, 'après le créneau → fermé');

  // ② Dans le créneau, B en respiration, DJ n'a pas coupé → ouvert avec gain atténué (~−5 dB)
  const mid = (slot.startSeconds + slot.endSeconds) / 2;
  const open = vocalEchoSlotAt(plan, mid, false, false);
  assert.ok(open != null, 'ouvert pendant le créneau d’écho');
  assert.equal(open.gain, VOCAL_ECHO_GAIN);

  // ③ Si B reprend une phrase dense hors respiration → fermeture immédiate
  assert.equal(vocalEchoSlotAt(plan, mid, true, false), null, 'reprise dense de B → fermeture immédiate');

  // ④ Si le DJ coupe manuellement A.vocals → fermeture immédiate + modifiedStemGain reste à 0
  assert.equal(vocalEchoSlotAt(plan, mid, false, true), null, 'mute manuel DJ → fermeture immédiate');
  assert.equal(
    modifiedStemGain('vocals', true, 1, { openGain: open.gain }, { djOverride: true }),
    0,
    'le geste manuel du DJ prime toujours sur openGain'
  );
  // Hors override DJ, un mute de preset (`instrumental` coupe A.vocals) autorise bien l'ouverture en écho
  assert.equal(
    modifiedStemGain('vocals', true, 1, { openGain: open.gain }, { djOverride: false }),
    VOCAL_ECHO_GAIN,
    'mute de preset autorise l’ouverture en écho au gain atténué'
  );

  // ⑤ Spec spatiale nominal → cible → retour EXACT au nominal (rampes ≥ 60 ms)
  const on = vocalEchoProfileSpec(true);
  const off = vocalEchoProfileSpec(false);
  assert.equal(off.enabled, false);
  assert.equal(off.gainLinear, 1);
  assert.equal(off.highPassHz, VOCAL_ECHO_NOMINAL_HIGHPASS_HZ);
  assert.equal(off.lowPassHz, VOCAL_ECHO_NOMINAL_LOWPASS_HZ);
  assert.equal(off.reverbSendFactor, 1);
  assert.ok(on.highPassHz > off.highPassHz && on.lowPassHz < off.lowPassHz, 'filtrage espace lointain actif');
  assert.ok(VOCAL_ECHO_RAMP_MS >= 60 && VOCAL_ECHO_CLOSE_RAMP_MS >= 60, 'rampes sans clic ≥ 60 ms');

  // ⑥ Fin de séquence canonique (`sequenceTeardownReset` consommé par `releaseSequenceModulations`)
  const reset = sequenceTeardownReset({ reverbWet: 0.1 });
  assert.equal(reset.vocalEchoPlan, null, 'plan d’écho effacé en fin de séquence');
  assert.equal(reset.vocalEchoActive, false, 'état actif remis à faux');
  assert.deepEqual(reset.stemModifiers, { A: {}, B: {} });
  assert.deepEqual(reset.djStemOverride, { A: {}, B: {} });
});
