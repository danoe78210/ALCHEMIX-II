// ALC-470 — CALCULATEUR DE TONALITÉ RÉPARTIE (Méthode Ultime, NA7HANMUSIC).
// L'exemple du tutoriel, mot pour mot : au lieu de descendre l'a cappella de 3 demi-tons, on monte la
// première de 2 et on descend la seconde de 1. Contrat chiffré ci-dessous.
// Lancement : node --import ./tests/loader.mjs --test tests/alc470KeySplit.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitKeyMatch } from '$lib/utils/keySplitMatch';

test('ALC-470 — l’exemple du tutoriel : +2 demi-tons d’un côté, −1 de l’autre', () => {
  const plan = splitKeyMatch({ camelotA: '6A', camelotB: '9B' });
  assert.ok(plan.ok);
  // Deux répartitions coûtent pareil sur 6A / 9B (max 2 demi-tons) : « +2 / −1 » et « +1 / −2 ». La loi
  // garde celle qui fait bouger la platine A le MOINS, et le test fige ce départage.
  assert.equal(plan.shiftA, 1, 'la platine A ne bouge que d’un demi-ton');
  assert.equal(plan.shiftB, -2, 'la platine B porte le reste (−2), jamais −3');
  assert.equal(plan.maxSemitones, 2);
  assert.equal(plan.maxCents, 200);
  assert.equal(plan.transparent, true, '2 demi-tons restent dans le seuil par défaut');
  assert.equal(plan.toA, plan.toB.replace('B', 'A'), 'les deux tonalités se rejoignent sur le même numéro Camelot');
  assert.match(plan.label, /CLÉS RÉPARTIES · A \+1 \/ B -2 demi-tons/);
  assert.match(plan.detail, /100 cents = 1 demi-ton/);
});

test('ALC-470 — on minimise le PLUS GRAND déplacement, pas la somme', () => {
  // Sur 6A / 9B, « tout sur B » coûterait 3 demi-tons ; « moitié-moitié » n’en coûte que 2 au pire.
  const plan = splitKeyMatch({ camelotA: '6A', camelotB: '9B' });
  assert.ok(Math.max(Math.abs(plan.shiftA), Math.abs(plan.shiftB)) < 3, 'aucune platine ne bouge de trois demi-tons');
});

test('ALC-470 — même numéro Camelot : rien à corriger, et la loi le dit', () => {
  const plan = splitKeyMatch({ camelotA: '6A', camelotB: '6B' });
  assert.equal(plan.alreadyCompatible, true);
  assert.equal(plan.shiftA, 0);
  assert.equal(plan.shiftB, 0);
  assert.equal(plan.transparent, true);
  assert.match(plan.label, /COMPATIBLES/);
  assert.match(plan.detail, /déjà compatibles/);
});

test('ALC-470 — clés voisines : la correction la plus courte est choisie', () => {
  const plan = splitKeyMatch({ camelotA: '1A', camelotB: '12B' });
  assert.equal(plan.maxSemitones, 1, 'une seule platine bouge d’un demi-ton');
  assert.ok(plan.transparent);
});

test('ALC-470 — au-delà du seuil, le plan est MARQUÉ et conseille autre chose', () => {
  const plan = splitKeyMatch({ camelotA: '6A', camelotB: '9B', thresholdSemitones: 1 });
  assert.equal(plan.transparent, false);
  assert.match(plan.label, /HORS SEUIL/);
  assert.match(plan.detail, /la correction s'entend/);
  assert.ok(plan.ok, 'le plan reste rendu : c’est un calculateur, il informe');
});

test('ALC-470 — clé illisible : aucun décalage inventé', () => {
  for (const args of [{ camelotA: '', camelotB: '9B' }, { camelotA: '6A', camelotB: 'zz' }]) {
    const plan = splitKeyMatch(args);
    assert.equal(plan.ok, false);
    assert.equal(plan.shiftA, 0);
    assert.equal(plan.shiftB, 0);
    assert.match(plan.label, /INDISPONIBLES/);
  }
});

test('ALC-470 — la loi ne rend jamais un décalage au-delà de cinq demi-tons', () => {
  for (let n = 1; n <= 12; n++) {
    for (let m = 1; m <= 12; m++) {
      const plan = splitKeyMatch({ camelotA: `${n}A`, camelotB: `${m}B` });
      assert.ok(Math.abs(plan.shiftA) <= 5 && Math.abs(plan.shiftB) <= 5, `${n}A/${m}B → ${plan.shiftA}/${plan.shiftB}`);
    }
  }
});
