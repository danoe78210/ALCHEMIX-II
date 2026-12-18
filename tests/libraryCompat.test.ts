// ALC-275-1 : tests `node --test` de la logique PURE de référence & tri COMPATIBLE B de la Librairie.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveReferenceSide, affinityForSide, sortLibraryRows } from '$lib/utils/libraryCompat';

test('ALC-275-1 : resolveReferenceSide — COMPATIBLE B prend TOUJOURS la platine B (jamais deckA)', () => {
  assert.equal(resolveReferenceSide('compatB', true, true), 'B', 'filtre B + B chargée → B, même si A chargée');
  assert.equal(resolveReferenceSide('compatB', false, true), 'B');
  assert.equal(resolveReferenceSide('compatB', true, false), 'A', 'repli A si B non chargée');
  assert.equal(resolveReferenceSide('compatA', true, true), 'A', 'filtre A → A');
  assert.equal(resolveReferenceSide('all', true, true), 'A', 'TOUS → A par défaut');
  assert.equal(resolveReferenceSide('all', false, true), 'B', 'repli B si A non chargée');
  assert.equal(resolveReferenceSide('duos', false, false), 'B', 'aucune platine → B (ordre de repli stable)');
});

test('ALC-275-1 : affinityForSide — le tri d affinité COMPATIBLE B passe par affB, jamais affA', () => {
  assert.equal(affinityForSide(90, 30, 'B'), 30);
  assert.equal(affinityForSide(90, null, 'B'), 90, 'repli affA si affB absent');
  assert.equal(affinityForSide(90, 30, 'A'), 90);
  assert.equal(affinityForSide(null, 30, 'A'), 30, 'repli affB si affA absent');
});

test('ALC-275-1 : sortLibraryRows — le tri suit la platine de référence du filtre, les chargées descendent', () => {
  const rows = [
    { affA: 95, affB: 10, loaded: false, id: 1 },
    { affA: 20, affB: 88, loaded: false, id: 2 },
    { affA: 99, affB: 99, loaded: true, id: 3 },
  ];
  // Filtre COMPATIBLE B → classement par affB (88 > 10), piste chargée (id 3) en bas de liste.
  const sortedB = sortLibraryRows(rows, 'compatB', true, true, -1);
  assert.deepEqual(sortedB.map((r) => r.id), [2, 1, 3], 'affB 88 > 10, chargée en bas');
  // Filtre COMPATIBLE A → classement par affA (95 > 20), chargée (id 3) en bas.
  const sortedA = sortLibraryRows(rows, 'compatA', true, true, -1);
  assert.deepEqual(sortedA.map((r) => r.id), [1, 2, 3], 'affA 95 > 20');
  // Montée : ascendant par affB quand filtre B.
  const ascB = sortLibraryRows(rows, 'compatB', true, true, 1);
  assert.deepEqual(ascB.map((r) => r.id), [1, 2, 3], 'asc affB 10 < 88');
});