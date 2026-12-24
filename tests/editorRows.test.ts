// ALC-385 — LOIS DE L'ÉDITEUR « 1 ligne = 1 bloc » : cycle de filtre, respiration vs silence,
// et nature des segments de la mini-carte. Ces lois sont pures : elles décident de l'apparence
// de la rangée ET de la carte, donc une divergence entre les deux devient impossible.
// Lancement : node --import ./tests/loader.mjs --test tests/editorRows.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blockContent,
  cycleFilterValue,
  filterGlyph,
  filterName,
  MAP_LEGEND,
  mapSegmentKind,
  type FilterValue,
} from '$lib/utils/editorRows';

test('ALC-385 : le micro-bouton de filtre fait Ø → HPF → LPF → Ø, jamais autre chose', () => {
  // Un clic = un cran. Le cycle est fermé : aucun état ne peut être « perdu ».
  let value: FilterValue = 'none';
  const suite: FilterValue[] = [value];
  for (let i = 0; i < 3; i += 1) {
    value = cycleFilterValue(value);
    suite.push(value);
  }
  assert.deepEqual(suite, ['none', 'hpf', 'lpf', 'none'], 'cycle complet en trois clics');
  // Idempotence du retour : repartir du milieu ne casse pas la loi.
  assert.equal(cycleFilterValue('lpf'), 'none');
  assert.equal(cycleFilterValue('hpf'), 'lpf');
});

test('ALC-385 : le glyphe et le nom du filtre disent la même chose', () => {
  assert.equal(filterGlyph('none'), 'Ø');
  assert.equal(filterGlyph('hpf'), '↗ HPF');
  assert.equal(filterGlyph('lpf'), '↘ LPF');
  // Le glyphe ne doit jamais être la seule explication : un nom complet existe pour chaque état.
  assert.match(filterName('hpf'), /passe-haut/);
  assert.match(filterName('lpf'), /passe-bas/);
  assert.match(filterName('none'), /aucun/);
  for (const v of ['none', 'hpf', 'lpf'] as FilterValue[]) {
    assert.ok(filterGlyph(v).length > 0 && filterName(v).length > 6, `état ${v} décrit`);
  }
});

test('ALC-385 : silence, respiration instrumentale et voix sont trois états distincts', () => {
  // Les huit stems éteints : SILENCE (la rangée affiche la trame, mais les pastilles restent cliquables).
  assert.equal(blockContent([], []), 'silence');
  // Aucune voix mais des instruments : RESPIRATION — les pastilles restent éditables.
  assert.equal(blockContent(['drums', 'bass', 'other'], []), 'instrumental');
  assert.equal(blockContent([], ['drums']), 'instrumental');
  // Au moins une voix : ce n'est plus une respiration.
  assert.equal(blockContent(['vocals'], []), 'voices');
  assert.equal(blockContent(['drums'], ['vocals']), 'voices');
  // Une batterie seule n'est PAS une respiration (elle porte un instrument) et pas une voix.
  assert.notEqual(blockContent(['drums'], []), 'silence');
  assert.notEqual(blockContent(['drums'], []), 'voices');
});

test('ALC-385 : la mini-carte a cinq états et sa légende les nomme tous', () => {
  // Silence : aucun stem sur les deux platines.
  assert.equal(
    mapSegmentKind({ breath: false, vocalsA: false, vocalsB: false, deckA: [], deckB: [] }),
    'sil'
  );
  // Respiration : pas de voix, mais des instruments.
  assert.equal(
    mapSegmentKind({ breath: true, vocalsA: false, vocalsB: false }),
    'x'
  );
  // Voix A seule, voix B seule, les deux.
  assert.equal(mapSegmentKind({ breath: false, vocalsA: true, vocalsB: false }), 'a');
  assert.equal(mapSegmentKind({ breath: false, vocalsA: false, vocalsB: true }), 'b');
  assert.equal(mapSegmentKind({ breath: false, vocalsA: true, vocalsB: true }), 'ab');
  // ALC-422 — la légende couvre désormais TOUS les états rendus : les quatre voix/rôles et le duo,
  // qui était dessiné (dégradé émeraude/bleu) sans être nommé.
  const kinds = MAP_LEGEND.map((item) => item.kind).sort();
  assert.deepEqual(kinds, ['a', 'ab', 'b', 'sil', 'x'], 'cinq entrées de légende pour cinq valeurs rendues');
  for (const item of MAP_LEGEND) assert.ok(item.label.length > 3, `libellé présent pour ${item.kind}`);
});

test('ALC-385 : un bloc sans stem n’est jamais confondu avec une respiration', () => {
  // Le bug d'origine : la trame SILENCE s'affichait sur une respiration, et l'utilisateur
  // ne pouvait plus réactiver une voix. Les deux états sont désormais disjoints par la loi.
  const vide = blockContent([], []);
  const respire = blockContent(['other'], []);
  assert.notEqual(vide, respire);
  assert.equal(vide === 'silence', respire === 'instrumental');
});
