// ALC-273-3 : adoucissement spectral du stem VOIX SEULE — spec de dé-dureté (`de-harsh`) fournie
// par `stemMix.ts` pour une platine en rôle 'vocal' (VOIX SEULE) du mashup.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VOCAL_DEHARSH, vocalRoleFilterFor } from '$lib/audio/stemMix';

test('ALC-273-3 : rôle vocal → de-harsh -2,0 dB @ 2 800 Hz (Q 1.4) + passe-haut 115 Hz', () => {
  const spec = vocalRoleFilterFor('vocal');
  assert.ok(spec, 'rôle vocal doit fournir la spec d\'adoucissement');
  assert.equal(spec.highpassHz, 115);
  assert.equal(spec.deHarshHz, 2800);
  assert.equal(spec.deHarshGainDb, -2.0);
  assert.equal(spec.deHarshQ, 1.4);
  assert.equal(VOCAL_DEHARSH.deHarshQ, 1.4);
  assert.equal(VOCAL_DEHARSH.highpassHz, 115);
});

test('ALC-273-3 : rôle non vocal → null (aucun adoucissement)', () => {
  assert.equal(vocalRoleFilterFor('ost-instrumental'), null);
  assert.equal(vocalRoleFilterFor('instrumental'), null);
  assert.equal(vocalRoleFilterFor('rhythm'), null);
  assert.equal(vocalRoleFilterFor('theme'), null);
  assert.equal(vocalRoleFilterFor(undefined), null);
});