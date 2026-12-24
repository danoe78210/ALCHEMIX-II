// ALC-469 — PITCH-MATCHING RÉPARTI (Méthode Ultime : NA7HANMUSIC).
// Corriger 5 % de tempo sur une seule platine transposé la voix de près d'un demi-ton ; réparti, chaque
// platine bouge de la moitié. Contrat chiffré sur le duo de référence de la capture du 22 déc.
// Lancement : node --import ./tests/loader.mjs --test tests/alc469PitchSplit.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitPitchMatch } from '$lib/utils/tempo';

test('ALC-469 — le duo de référence : −5,07 % sur B seule devient ±2,60 % réparti', () => {
  const plan = splitPitchMatch({ bpmA: 81.7, bpmB: 129.1 });
  assert.equal(plan.ratio, '3:2', 'la relation visée est celle du verdict de tempo');
  assert.equal(plan.factor, 1.5);
  assert.equal(plan.pitchBAlone, -5.07, 'sur B seule, la correction serait de −5,07 %');
  assert.equal(plan.pitchA, 2.6);
  assert.equal(plan.pitchB, -2.6);
  assert.ok(plan.transparent, '±2,6 % reste dans le seuil de transparence');
  // Et le rapport visé est atteint EXACTEMENT après correction.
  assert.ok(Math.abs(plan.bpmBAfter / plan.bpmAAfter - 1.5) < 0.002, `${plan.bpmAAfter} / ${plan.bpmBAfter}`);
  assert.match(plan.label, /PITCH RÉPARTI · A \+2,60 % \/ B -2,60 %/);
  assert.match(plan.detail, /divise la transposition par deux/);
});

test('ALC-469 — la moitié de la correction, la même transposition partagée', () => {
  // A 100 / B 112 : la relation retenue est 1:1, donc B doit descendre à 100 BPM → −10,71 % sur B seule.
  const split = splitPitchMatch({ bpmA: 100, bpmB: 112 });
  const bOnly = splitPitchMatch({ bpmA: 100, bpmB: 112, strategy: 'b-only' });
  assert.equal(bOnly.pitchBAlone, -10.71);
  assert.equal(bOnly.pitchB, -10.71, 'en stratégie « B seule », toute la correction est sur B');
  assert.equal(bOnly.pitchA, 0, 'et A ne bouge pas');
  assert.equal(split.pitchA, 5.66, 'la répartition donne +5,66 % à A');
  assert.equal(split.pitchB, -5.66, 'et −5,66 % à B');
  assert.ok(Math.abs(split.pitchA + split.pitchB) < 0.01, 'les deux corrections s’équilibrent en tempo');
  assert.ok(Math.abs(split.pitchA) < Math.abs(split.pitchBAlone), 'chaque platine bouge MOINS que B seule');
  assert.ok(Math.abs(split.bpmAAfter - split.bpmBAfter) < 0.05, 'les deux platines se rejoignent en tempo');
});

test('ALC-469 — au-delà du seuil, le plan est MARQUÉ, jamais refusé', () => {
  const plan = splitPitchMatch({ bpmA: 100, bpmB: 112 });
  assert.equal(plan.transparent, false);
  assert.match(plan.label, /HORS SEUIL/);
  assert.match(plan.detail, /transparence dépassés/);
  assert.ok(plan.pitchA > 0 && plan.pitchB < 0, 'le plan reste applicable : c’est une alerte, pas un refus');
});

test('ALC-469 — la transposition est chiffrée en cents, et son seuil est un paramètre', () => {
  const serre = splitPitchMatch({ bpmA: 100, bpmB: 112, transparencyPct: 6 });
  assert.ok(serre.transparent, 'avec 6 % de marge, ±5,66 % passe');
  assert.equal(serre.transparencyPct, 6);
  const plan = splitPitchMatch({ bpmA: 81.7, bpmB: 129.1 });
  assert.ok(Math.abs(plan.centsA - 44.4) < 1, `cents A : ${plan.centsA}`);
  // ±2,60 % en POURCENTAGE n'est pas symétrique en cents (un ratio ne l'est pas) : les deux restent du
  // même ordre, de signes opposés, et sous le demi-ton.
  assert.ok(plan.centsA > 0 && plan.centsB < 0, `${plan.centsA} / ${plan.centsB}`);
  assert.ok(Math.abs(plan.centsA) < 50 && Math.abs(plan.centsB) < 50, 'moins d’un demi-ton de chaque côté');
});

test('ALC-469 — même tempo : aucune correction, et le plan le dit', () => {
  const plan = splitPitchMatch({ bpmA: 120, bpmB: 120 });
  assert.equal(plan.ratio, '1:1');
  assert.equal(plan.pitchA, 0);
  assert.equal(plan.pitchB, 0);
  assert.ok(plan.transparent);
});

test('ALC-469 — une platine absente ne produit pas de correction inventée', () => {
  for (const args of [{ bpmA: 0, bpmB: 128 }, { bpmA: 128, bpmB: NaN }]) {
    const plan = splitPitchMatch(args);
    assert.equal(plan.ratio, '—');
    assert.equal(plan.pitchA, 0);
    assert.equal(plan.pitchB, 0);
    assert.equal(plan.transparent, false);
    assert.match(plan.detail, /Charger les platines/);
  }
});

test('ALC-469 — le demi-temps passe aussi par la répartition (ZahraneSound : 162 ÷2 = 81)', () => {
  // A 81,7 et B 163,4 : rapport 2:1 → aucune correction de tempo, mais la relation est NOMMÉE.
  const plan = splitPitchMatch({ bpmA: 81.7, bpmB: 163.4 });
  assert.equal(plan.ratio, '2:1');
  assert.equal(plan.factor, 2);
  assert.ok(Math.abs(plan.pitchBAlone) < 0.2, 'le demi-temps exact ne demande presque rien');
  assert.ok(plan.transparent);
});