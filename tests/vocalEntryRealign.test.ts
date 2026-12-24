// ALC-414 : tests `node --test` du CALAGE DE B SUR UN VRAI DÉBUT DE PHRASE à chaque entrée vocale
// (loi PURE `vocalEntryRealignTargetSeconds`, audio/stemMix) — plus d'entrée en plein milieu de phrase
// ni de silence d'attente de plus d'une mesure.
// Lancement : node --import ./tests/loader.mjs --test tests/vocalEntryRealign.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { VOCAL_ENTRY_REALIGN, vocalEntryRealignTargetSeconds } from '$lib/audio/stemMix';

/** bpm 120 → une mesure = 2 s ; strophes : M9-M16 (16 s..32 s) et M25-M32 (48 s..64 s). */
const BAR = 2;
const STANZAS = [
  { start: 16, end: 32 }, // M9  (downbeat)
  { start: 48, end: 64 }, // M25
];

test('ALC-414 : position dans un SILENCE de plus d’une mesure → recalage sur le prochain début de strophe', () => {
  // 20 s : 4 s avant M25 (> 1 mesure de 2 s) → recalage au downbeat M25 = 48 s.
  const target = vocalEntryRealignTargetSeconds({ positionSeconds: 20, barSeconds: BAR, stanzas: STANZAS });
  assert.equal(target, 48);

  // 44 s : 4 s avant M25 → recalage.
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 44, barSeconds: BAR, stanzas: STANZAS }), 48);

  // 47 s : moins d'une mesure d'attente → laisser courir (le prochain temps arrive).
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 47, barSeconds: BAR, stanzas: STANZAS }), null);

  // Dans l'INTRO avant la première strophe (M1) : 12 s → M9 est à 4 s (> 1 mesure) → recalage.
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 12, barSeconds: BAR, stanzas: STANZAS }), 16);
  // Mais 15 s → moins d'une mesure avant M9 → aucune correction.
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 15, barSeconds: BAR, stanzas: STANZAS }), null);
});

test('ALC-414 : position au MILIEU d’une phrase entamée → recalage sur le début de la strophe suivante', () => {
  // 24 s : 8 s après le début de M9 (4 mesures entamées) → on repart à M25 (48 s).
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 24, barSeconds: BAR, stanzas: STANZAS }), 48);
  // 30 s : fin de la phrase M9 → M25.
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 30, barSeconds: BAR, stanzas: STANZAS }), 48);
  // 19 s : 3 s après le début (1,5 mesure > tolérance d'une mesure) → recalage.
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 19, barSeconds: BAR, stanzas: STANZAS }), 48);
  // 17 s : à moins d'une mesure du début de la phrase → on est déjà « sur un début », on ne touche pas.
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 17, barSeconds: BAR, stanzas: STANZAS }), null);
  // 16 s : exactement au downbeat → rien à faire.
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 16, barSeconds: BAR, stanzas: STANZAS }), null);
});

test('ALC-414 : la cible est QUANTIFIÉE au downbeat et ne recule JAMAIS', () => {
  // Début de strophe non calé sur la grille (17,1 s → downbeat le plus proche : 16 s) mais la cible
  // quantifiée (16 s) serait ANTÉRIEURE à la position courante (17,1 s) → aucun recalage arrière.
  const offGrid = [{ start: 17.1, end: 30 }];
  assert.equal(
    vocalEntryRealignTargetSeconds({ positionSeconds: 17.1, barSeconds: BAR, stanzas: offGrid }),
    null,
    'jamais de retour en arrière'
  );
  // Depuis un silence, la quantification ramène au downbeat le plus proche (38,9 s → 38 s), et la loi
  // accepte une cible quantifiée tant qu'elle reste DEVANT la position (ici 34 s → M25 quantifié 48 s).
  const nearly = [{ start: 38.9, end: 50 }];
  assert.equal(
    vocalEntryRealignTargetSeconds({ positionSeconds: 34, barSeconds: BAR, stanzas: nearly }),
    38,
    'début de strophe ramené au downbeat (38,9 → 38 s)'
  );
  // Avec un décalage de grille, la quantification suit l'offset.
  assert.equal(
    vocalEntryRealignTargetSeconds({
      positionSeconds: 34,
      barSeconds: BAR,
      stanzas: nearly,
      gridOffsetSeconds: 0.9,
    }),
    38.9,
    'grille décalée de 0,9 s → downbeat 38,9 s'
  );
});

test('ALC-414 : cas dégénérés — aucune strophe, mesure nulle ou position non finie → aucun recalage', () => {
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 10, barSeconds: BAR, stanzas: [] }), null);
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 10, barSeconds: 0, stanzas: STANZAS }), null);
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 10, barSeconds: Number.NaN, stanzas: STANZAS }), null);
  assert.equal(
    vocalEntryRealignTargetSeconds({ positionSeconds: Number.NaN, barSeconds: BAR, stanzas: STANZAS }),
    16,
    'position non finie → traitée comme 0 (intro)'
  );
  // Après la DERNIÈRE strophe : plus rien à caler.
  assert.equal(vocalEntryRealignTargetSeconds({ positionSeconds: 100, barSeconds: BAR, stanzas: STANZAS }), null);
  assert.equal(VOCAL_ENTRY_REALIGN.maxSilenceBars, 1);
  assert.equal(VOCAL_ENTRY_REALIGN.phraseStartToleranceBars, 1);
  assert.ok(VOCAL_ENTRY_REALIGN.fadeMs > 0 && VOCAL_ENTRY_REALIGN.fadeMs <= 120);
});
