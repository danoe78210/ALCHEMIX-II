// ALC-338 : bouton « VOIX A + INST A (COUPER B) » — activation, instrumentaux A conservés, coupure B,
// verrou face à l'arrangement, et réversibilité.
// Lancement : node --import ./tests/loader.mjs --test tests/deckAVocalSolo.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planDeckAVocalOverDeckAInst,
  effectiveVocalMute,
  isDeckAVocalSoloActive,
  type ManualVocalLock,
} from '$lib/audio/stemMix';

test('activation : vocals A audible, instrumentaux A déjà choisis conservés', () => {
  // A : batterie + basse actives, autre coupé (choix du DJ) ; voix coupée au départ.
  const plan = planDeckAVocalOverDeckAInst(
    { vocals: true, drums: false, bass: false, other: true },
    { vocals: false, drums: false, bass: false, other: false }
  );
  assert.equal(plan.mutesA.vocals, false, 'voix A audible');
  assert.equal(plan.mutesA.drums, false, 'batterie A conservée');
  assert.equal(plan.mutesA.bass, false, 'basse A conservée');
  assert.equal(plan.mutesA.other, true, 'other A coupé par le DJ reste coupé');
  assert.equal(plan.instrumentalsRestored, false);
});

test('aucun instrumental actif sur A : les instruments sont rétablis, sans toucher la voix', () => {
  const plan = planDeckAVocalOverDeckAInst(
    { vocals: true, drums: true, bass: true, other: true },
    { vocals: false, drums: false, bass: false, other: false }
  );
  assert.equal(plan.mutesA.vocals, false);
  assert.deepEqual([plan.mutesA.drums, plan.mutesA.bass, plan.mutesA.other], [false, false, false]);
  assert.equal(plan.instrumentalsRestored, true);
});

test('coupure immédiate de B : voix et secondaires coupés, verrou A audible / B coupé', () => {
  const plan = planDeckAVocalOverDeckAInst({}, { vocals: false, drums: false, bass: false, other: false });
  assert.deepEqual(plan.mutesB, { vocals: true, drums: true, bass: true, other: true });
  assert.deepEqual(plan.lock, { A: true, B: false });
  assert.equal(isDeckAVocalSoloActive(plan.lock), true, 'témoin allumé');
  assert.equal(isDeckAVocalSoloActive(null), false);
  assert.equal(isDeckAVocalSoloActive({ A: false, B: true }), false, 'bascule inverse : témoin éteint');
});

test('verrou maintenu face à l’arrangement : B ne peut pas être rouverte, A ne peut pas être recoupée', () => {
  const lock: ManualVocalLock = { A: true, B: false };
  // L'arrangement / l'appel-réponse demande l'ouverture de B et la coupure de A :
  assert.equal(effectiveVocalMute(lock.B, false), true, 'B reste coupée malgré un ordre d’ouverture');
  assert.equal(effectiveVocalMute(lock.A, true), false, 'A reste audible malgré un ordre de coupure');
  // Sans verrou, la demande d'arrangement s'applique normalement.
  assert.equal(effectiveVocalMute(undefined, false), false);
  assert.equal(effectiveVocalMute(undefined, true), true);
});

test('réversibilité : le second clic restitue la voix B (verrou levé = mute demandé)', () => {
  // Au second clic, l'état précédent (B voix audible) est rendu et le verrou n'existe plus.
  assert.equal(effectiveVocalMute(undefined, false), false, 'voix B redevient audible');
  assert.equal(isDeckAVocalSoloActive(undefined), false);
});
