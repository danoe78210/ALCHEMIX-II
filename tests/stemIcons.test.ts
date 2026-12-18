// ALC-356 : CONFIGURATION CENTRALISÉE DES REGISTRES (STEMS).
// Elle remplace trois tables qui divergeaient (`REGISTER_LEGEND` dans rollDisplay, le Record de noms de
// consoleDisplay, les tableaux écrits en dur dans DeckA/DeckB) : ce test fixe la table et vérifie que
// les surfaces qui la consomment ne réintroduisent pas leur propre vocabulaire.
// Lancement : node --import ./tests/loader.mjs --test tests/stemIcons.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STEM_CONFIG,
  stemAriaLabel,
  stemConfig,
  stemKeyRows,
  stemLabel,
  stemShort,
  stemSymbol,
} from '$lib/utils/stemIcons';
import { REGISTER_LEGEND, STEM_LABELS } from '$lib/utils/rollDisplay';
import { stemControlLabel, stemDisplayName } from '$lib/utils/consoleDisplay';

test('ALC-356 : la table des registres est complète, unique et typée', () => {
  assert.equal(STEM_CONFIG.length, 4, 'quatre registres par carton');
  assert.deepEqual(STEM_CONFIG.map((c) => c.id), ['voix', 'batt', 'basse', 'instru'], 'identités internes');
  assert.deepEqual(STEM_CONFIG.map((c) => c.stem), ['vocals', 'drums', 'bass', 'other'], 'clés du store');
  assert.deepEqual(STEM_CONFIG.map((c) => c.label), ['Voix', 'Batterie', 'Basse', 'Instrumental'], 'noms complets (accessibilité)');
  assert.deepEqual(STEM_CONFIG.map((c) => c.short), ['VOIX', 'BATT', 'BASSE', 'INSTRU'], 'étiquettes du carton');
  assert.deepEqual(STEM_CONFIG.map((c) => c.deckShort), ['VOIX', 'BATT', 'BASSE', 'AUTRE'], 'étiquettes des touches de platine');
  assert.deepEqual(STEM_CONFIG.map((c) => c.symbol), ['mic', 'graphic_eq', 'waves', 'piano'], 'glyphes Material Symbols');
  // Les identités et les glyphes ne se répètent pas : deux registres confondus seraient indistinguables.
  assert.equal(new Set(STEM_CONFIG.map((c) => c.id)).size, 4, 'identités distinctes');
  assert.equal(new Set(STEM_CONFIG.map((c) => c.symbol)).size, 4, 'glyphes distincts');
  for (const c of STEM_CONFIG) {
    assert.match(c.accent, /^#[0-9a-f]{6}$/, `accent hexadécimal pour ${c.id} (${c.accent})`);
  }
  assert.equal(stemConfig('drums').symbol, 'graphic_eq', 'accès par clé de store');
  assert.equal(stemSymbol('other'), 'piano', 'glyphe par clé');
  assert.equal(stemLabel('vocals'), 'Voix', 'nom complet par clé');
  assert.equal(stemShort('bass'), 'BASSE', 'étiquette courte par clé');
});

test('ALC-356 : noms accessibles — jamais un sigle seul', () => {
  assert.equal(stemAriaLabel('vocals'), 'Voix', 'nom seul sans contexte');
  assert.equal(stemAriaLabel('vocals', { deck: 'A' }), 'Voix — Platine A', 'nom + platine');
  assert.equal(stemAriaLabel('drums', { deck: 'B' }), 'Batterie — Platine B', 'nom + platine (B)');
  assert.equal(stemAriaLabel('other', { surface: 'carton' }), 'Instrumental · carton perforé', 'nom + surface');
  // La loi des registres de la console rend le même vocabulaire (aucune variante locale).
  assert.equal(stemControlLabel('vocals', 'audible'), 'Voix — audible');
  assert.equal(stemControlLabel('drums', 'muted'), 'Batterie — muette');
  assert.equal(stemDisplayName('other'), 'Instrumental');
});

test('ALC-356 : les surfaces qui consomment la table ne divergent plus', () => {
  // Carton perforé : mêmes clés, mêmes glyphes, noms complets issus de la table.
  assert.deepEqual(REGISTER_LEGEND.map((l) => l.stem), STEM_CONFIG.map((c) => c.stem), 'mêmes registres');
  assert.deepEqual(REGISTER_LEGEND.map((l) => l.icon), STEM_CONFIG.map((c) => c.symbol), 'mêmes glyphes');
  assert.deepEqual(REGISTER_LEGEND.map((l) => l.full), STEM_CONFIG.map((c) => c.label), 'mêmes noms complets');
  assert.deepEqual(REGISTER_LEGEND.map((l) => l.short), STEM_CONFIG.map((c) => c.short), 'mêmes étiquettes de carton');
  // Lignes de rôle du Rouleau : formes compactes issues de la même table.
  for (const c of STEM_CONFIG) {
    assert.equal(STEM_LABELS[c.stem], c.roleLabel, `ligne de rôle pour ${c.stem}`);
  }
  // Touches de platine : [clé, étiquette, glyphe] dans l'ordre du carton.
  assert.deepEqual(stemKeyRows(), [
    ['vocals', 'VOIX', 'mic'],
    ['drums', 'BATT', 'graphic_eq'],
    ['bass', 'BASSE', 'waves'],
    ['other', 'AUTRE', 'piano'],
  ]);
});
