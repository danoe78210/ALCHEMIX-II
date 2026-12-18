// ALC-XXX : tests `node --test` de la carte énergétique par blocs de 8 mesures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBarEnergyMap,
  DEFAULT_BLOCK_BARS,
  MAX_BLOCKS,
  type BarEnergyBlock,
} from '$lib/utils/barEnergyMap';

/** Construit une enveloppe d'un échantillon par bloc (valeur constante par bloc). */
function envPerBlock(values: number[]): Float32Array {
  return Float32Array.from(values);
}

function assertFiniteInRange(blocks: BarEnergyBlock[]): void {
  for (const b of blocks) {
    // ALC-298 : l'IPC Rust attend des entiers (`u8` pour les niveaux, `u32` pour les mesures).
    for (const v of [b.drums, b.bass, b.other, b.vocals]) {
      assert.ok(Number.isFinite(v), `niveau non fini: ${v}`);
      assert.ok(Number.isInteger(v), `niveau non entier: ${v}`);
      assert.ok(v >= 0 && v <= 100, `niveau hors 0..100: ${v}`);
    }
    assert.ok(Number.isInteger(b.barStart), `barStart non entier: ${b.barStart}`);
    assert.ok(Number.isInteger(b.barEnd), `barEnd non entier: ${b.barEnd}`);
    assert.ok(b.barStart >= 1, `barStart < 1: ${b.barStart}`);
    assert.ok(b.barEnd >= 1, `barEnd < 1: ${b.barEnd}`);
  }
}

test('ALC-XXX : piste vide ou plus courte qu une mesure → tableau vide', () => {
  assert.deepEqual(computeBarEnergyMap({ bpm: 120, durationSec: 0 }), []);
  assert.deepEqual(computeBarEnergyMap({ bpm: 120, durationSec: -5 }), []);
  // bpm 120 → barSec = 2 s ; 1 s < une mesure.
  assert.deepEqual(computeBarEnergyMap({ bpm: 120, durationSec: 1 }), []);
});

test('ALC-XXX : découpage exact par 8 mesures (barStart/barEnd des deux premiers blocs)', () => {
  // bpm 120 → barSec = 2 s ; 32 s = 16 mesures → 2 blocs de 8.
  const blocks = computeBarEnergyMap({ bpm: 120, durationSec: 32 });
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].barStart, 1);
  assert.equal(blocks[0].barEnd, 8);
  assert.equal(blocks[1].barStart, 9);
  assert.equal(blocks[1].barEnd, 16);
  assert.equal(DEFAULT_BLOCK_BARS, 8);
});

test('ALC-XXX : plafond de 24 blocs sur piste longue', () => {
  // bpm 120 → barSec = 2 s ; 2000 s = 1000 mesures → 125 blocs théoriques → plafonné à 24.
  const blocks = computeBarEnergyMap({ bpm: 120, durationSec: 2000 });
  assert.equal(blocks.length, MAX_BLOCKS);
  assert.equal(blocks.length, 24);
  assert.equal(blocks[23].barStart, 23 * 8 + 1);
  assert.equal(blocks[23].barEnd, 24 * 8);
});

test('ALC-XXX : normalisation 0..100 sans NaN (enveloppes absentes ou vides → 0)', () => {
  // Sans aucune enveloppe → tous les niveaux à 0, jamais NaN.
  const empty = computeBarEnergyMap({ bpm: 120, durationSec: 64 });
  assert.ok(empty.length > 0);
  assertFiniteInRange(empty);
  for (const b of empty) {
    assert.equal(b.drums, 0);
    assert.equal(b.bass, 0);
    assert.equal(b.other, 0);
    assert.equal(b.vocals, 0);
  }

  // Enveloppes réelles → niveaux bornés 0..100, max du stem = 100.
  const blocks = computeBarEnergyMap({
    bpm: 120,
    durationSec: 64,
    stemEnvelopes: {
      vocals: envPerBlock([0.2, 0.9, 0.1, 0.4]),
      drums: envPerBlock([0.2, 0.3, 0.9, 0.6]),
      bass: envPerBlock([0.2, 0.3, 0.9, 0.6]),
      other: envPerBlock([0.2, 0.3, 0.9, 0.6]),
    },
  });
  assert.equal(blocks.length, 4);
  assertFiniteInRange(blocks);
  assert.equal(blocks[1].vocals, 100, 'max du stem vocals → 100');
  assert.equal(blocks[2].drums, 100, 'max du stem drums → 100');

  // bpm invalide (<= 0) → repli 120 (même découpage qu'avec bpm 120).
  const fallbackBpm = computeBarEnergyMap({ bpm: 0, durationSec: 32 });
  assert.equal(fallbackBpm.length, 2);
  assert.equal(fallbackBpm[1].barStart, 9);
});

test('ALC-XXX : distinction vocal-nu vs climax', () => {
  const blocks = computeBarEnergyMap({
    bpm: 120,
    durationSec: 64,
    stemEnvelopes: {
      vocals: envPerBlock([0.2, 0.9, 0.1, 0.4]),
      drums: envPerBlock([0.2, 0.3, 0.9, 0.6]),
      bass: envPerBlock([0.2, 0.3, 0.9, 0.6]),
      other: envPerBlock([0.2, 0.3, 0.9, 0.6]),
    },
  });
  // Bloc 1 : voix forte (100) mais instruments faibles → vocal-nu.
  assert.equal(blocks[1].tag, 'vocal-nu');
  // Bloc 2 : énergie globale maximale (instruments forts) → climax.
  assert.equal(blocks[2].tag, 'climax');
  assert.notEqual(blocks[1].tag, blocks[2].tag);
  // Bloc 0 : premier bloc calme → intro-calme.
  assert.equal(blocks[0].tag, 'intro-calme');
});

test('ALC-298 : tous les champs IPC sortent en entiers (bug `expected u8`, flottant 2.18276)', () => {
  const blocks = computeBarEnergyMap({
    bpm: 120,
    durationSec: 64,
    stemEnvelopes: {
      // Valeurs volontairement non entières après normalisation (0.0218276/1 * 100 = 2.18276).
      vocals: envPerBlock([0.0218276, 1, 0.3, 0.5]),
      drums: envPerBlock([0.1, 0.45, 0.999, 0.2]),
      bass: envPerBlock([0.15, 0.6, 0.75, 0.05]),
      other: envPerBlock([0.4, 0.55, 0.65, 0.35]),
    },
  });

  assert.ok(blocks.length > 0, 'la carte doit produire des blocs');
  for (const b of blocks) {
    assert.ok(Number.isInteger(b.barStart), `barStart non entier: ${b.barStart}`);
    assert.ok(Number.isInteger(b.barEnd), `barEnd non entier: ${b.barEnd}`);
    assert.ok(Number.isInteger(b.drums), `drums non entier: ${b.drums}`);
    assert.ok(Number.isInteger(b.bass), `bass non entier: ${b.bass}`);
    assert.ok(Number.isInteger(b.other), `other non entier: ${b.other}`);
    assert.ok(Number.isInteger(b.vocals), `vocals non entier: ${b.vocals}`);
  }

  // Aucun niveau flottant ne doit subsister : le backend Rust attend un u8.
  const floats = blocks.filter((b) =>
    [b.drums, b.bass, b.other, b.vocals].some((v) => !Number.isInteger(v))
  );
  assert.deepEqual(floats, []);
  assertFiniteInRange(blocks);

  // La valeur produite pour le premier bloc du stem `vocals` (2.18276 avant arrondi) vaut 2.
  assert.equal(blocks[0].vocals, 2);
});
