// ALC-337 : attribution vocale A/B sur les occurrences répétées, override DJ et teardown canonique.
// Lancement : node --import ./tests/loader.mjs --test tests/sequenceVocalDouble.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSequenceVocalDoublePlan,
  sequenceVocalDoubleAt,
  sequenceVocalDoubleGains,
  sequenceTeardownReset,
  SEQUENCE_SOFT_RAMP_MS,
  modifiedStemGain,
} from '$lib/audio/stemMix';

const ready = {
  vocalsReadyA: true,
  vocalsReadyB: true,
  vocalActivityA: 0.4,
  vocalActivityB: 0.55,
};

test('ALC-337 : 1re occurrence A, 2e B, puis alternance continue sur le refrain répété', () => {
  const plan = buildSequenceVocalDoublePlan({
    ...ready,
    occurrences: [
      { label: 'Refrain 1', startBar: 9 },
      { label: 'Couplet 2', startBar: 25 },
      { label: 'Refrain 2', startBar: 41 },
      { label: 'Refrain 3', startBar: 57 },
      { label: 'Final', startBar: 73 },
    ],
  });

  assert.equal(plan.enabled, true);
  assert.equal(plan.mode, 'cycle');
  assert.equal(plan.windows.length, 3);
  assert.deepEqual(plan.windows.map((w) => w.speaker), ['A', 'B', 'A']);
  assert.deepEqual(plan.windows.map((w) => [w.startBar, w.endBar]), [[9, 24], [41, 56], [57, 72]]);
  assert.deepEqual(plan.windows.map((w) => w.occurrence), [1, 2, 3]);
  assert.ok(plan.windows.every((w) => w.endBar < (plan.windows.find((n) => n.startBar > w.startBar)?.startBar ?? Infinity)), 'fenêtres non chevauchantes');
  assert.equal(sequenceVocalDoubleAt(plan, 9)?.speaker, 'A');
  assert.equal(sequenceVocalDoubleAt(plan, 40), null, 'hors refrain, les voix ne sont pas forcées');
  assert.equal(sequenceVocalDoubleAt(plan, 41)?.speaker, 'B');
  assert.equal(sequenceVocalDoubleAt(plan, 57)?.speaker, 'A');
  assert.equal(sequenceVocalDoubleAt(plan, 74), null);
  // Le même pas pur qui est consommé par le store ne laisse jamais deux voix principales ouvertes.
  const gainA = sequenceVocalDoubleGains(plan, 9);
  const gainB = sequenceVocalDoubleGains(plan, 41);
  assert.deepEqual(gainA && [gainA.speaker, gainA.gainA, gainA.gainB], ['A', 1, 0]);
  assert.deepEqual(gainB && [gainB.speaker, gainB.gainA, gainB.gainB], ['B', 0, 1]);
  assert.equal(sequenceVocalDoubleGains(plan, 41, true, false), null, 'geste manuel coupe la séquence');
  // Option déterministe : occurrence 1 A puis B conservé pour les répétitions suivantes.
  const hold = buildSequenceVocalDoublePlan({
    ...ready,
    mode: 'hold-second',
    occurrences: [
      { label: 'Chorus 1', startBar: 1 },
      { label: 'Chorus 2', startBar: 17 },
      { label: 'Chorus 3', startBar: 33 },
    ],
  });
  assert.deepEqual(hold.windows.map((w) => w.speaker), ['A', 'B', 'B']);
});

test('ALC-337 : `_djStemOverride` bloque le doublage et la loi de gain interdit tout chevauchement', () => {
  const occurrences = [
    { label: 'Hook 1', startBar: 1 },
    { label: 'Hook 2', startBar: 17 },
  ];
  const cutA = buildSequenceVocalDoublePlan({ ...ready, occurrences, djCutVocalsA: true });
  const cutB = buildSequenceVocalDoublePlan({ ...ready, occurrences, djCutVocalsB: true });
  assert.equal(cutA.enabled, false);
  assert.equal(cutB.enabled, false);
  assert.equal(sequenceVocalDoubleAt(cutA, 1), null);
  const plan = buildSequenceVocalDoublePlan({ ...ready, occurrences });
  assert.equal(sequenceVocalDoubleAt(plan, 1, true, false), null, 'cut A interrompt');
  assert.equal(sequenceVocalDoubleAt(plan, 17, false, true), null, 'cut B interrompt');

  // Le gain du non-locuteur est à zéro via `allowZero` : aucune superposition de deux voix principales.
  const speakerA = { openGain: 1 };
  assert.equal(modifiedStemGain('vocals', true, 1, speakerA, { djOverride: false }), 1);
  assert.equal(modifiedStemGain('vocals', false, 1, { openGain: 0 }, { djOverride: false }), 0);
  assert.equal(modifiedStemGain('vocals', true, 1, speakerA, { djOverride: true }), 0, 'override DJ toujours roi');
  assert.ok(SEQUENCE_SOFT_RAMP_MS >= 90, 'fondu croisé ≥ 90 ms');
});

test('ALC-337 : le plan est refusé sans répétition, voix prête/active ou avec une fenêtre aberrante', () => {
  assert.equal(buildSequenceVocalDoublePlan({ ...ready, occurrences: [{ label: 'Refrain', startBar: 1 }] }).enabled, false);
  assert.equal(buildSequenceVocalDoublePlan({ ...ready, vocalsReadyB: false, occurrences: [{ label: 'Hook', startBar: 1 }, { label: 'Hook 2', startBar: 9 }] }).enabled, false);
  assert.equal(buildSequenceVocalDoublePlan({ ...ready, vocalActivityA: 0.01, occurrences: [{ label: 'Hook 1', startBar: 1 }, { label: 'Hook 2', startBar: 9 }] }).enabled, false);
  const plan = buildSequenceVocalDoublePlan({
    ...ready,
    occurrences: [{ label: 'Refrain 1', startBar: 8, endBar: 7 }, { label: 'Refrain 2', startBar: 24 }],
  });
  assert.equal(plan.enabled, true);
  assert.ok(plan.windows.every((w) => w.endBar >= w.startBar), 'bornes invalides ignorées ou bornées, jamais de recouvrement négatif');
});

test('ALC-337 : releaseSequenceModulations efface le plan, l’occurrence et les modificateurs', () => {
  const reset = sequenceTeardownReset({ reverbWet: 0.1 });
  assert.equal(reset.sequenceVocalDoublePlan, null);
  assert.equal(reset.sequenceVocalDoubleSpeaker, null);
  assert.deepEqual(reset.stemModifiers, { A: {}, B: {} });
  assert.deepEqual(reset.djStemOverride, { A: {}, B: {} });
  assert.equal(reset.playing, false);
});
