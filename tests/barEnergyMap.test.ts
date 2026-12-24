// ALC-XXX : tests `node --test` de la carte énergétique par blocs de 8 mesures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeBarEnergyMap,
  computeVocalSpans,
  DEFAULT_BLOCK_BARS,
  MAX_BLOCKS,
  MAX_VOCAL_SPANS,
  VOCAL_ACTIVITY_THRESHOLD,
  type BarEnergyBlock,
  type VocalSpan,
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

// ═══════════════════════════════════════════════════════════════════════════════════════════════════
// ALC-412 — plages chantées réelles (`computeVocalSpans`), résolution d'UNE mesure.
// L'enveloppe est construite à un échantillon par mesure : `durationSec = mesures × barSec` et
// `env.length = mesures`, donc chaque fenêtre de mesure tombe exactement sur un échantillon.
// bpm 120 → barSec = 2 s.
// ═══════════════════════════════════════════════════════════════════════════════════════════════════

/** Enveloppe « une valeur par mesure » (bpm 120 → 2 s la mesure). */
function envPerBar(values: number[]): { bpm: number; durationSec: number; stemEnvelopes: { vocals: Float32Array } } {
  return {
    bpm: 120,
    durationSec: values.length * 2,
    stemEnvelopes: { vocals: Float32Array.from(values) },
  };
}

function assertSpansShape(spans: VocalSpan[]): void {
  for (const s of spans) {
    assert.ok(Number.isInteger(s.startBar), `startBar non entier: ${s.startBar}`);
    assert.ok(Number.isInteger(s.endBar), `endBar non entier: ${s.endBar}`);
    assert.ok(s.startBar >= 1, `startBar < 1: ${s.startBar}`);
    assert.ok(s.endBar >= s.startBar, `endBar < startBar: ${s.endBar} < ${s.startBar}`);
  }
  for (let i = 1; i < spans.length; i++) {
    assert.ok(spans[i].startBar > spans[i - 1].endBar, 'plages triées et disjointes');
  }
}

test('ALC-412 : deux strophes séparées par un silence de 4 mesures → exactement 2 plages', () => {
  // Mesures 1..4 chantées, 5..8 muettes, 9..16 chantées.
  const spans = computeVocalSpans(envPerBar([1, 1, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1]));
  assert.deepEqual(spans, [
    { startBar: 1, endBar: 4 },
    { startBar: 9, endBar: 16 },
  ]);
  assertSpansShape(spans);
  assert.ok(VOCAL_ACTIVITY_THRESHOLD >= 1 && VOCAL_ACTIVITY_THRESHOLD < 100);
});

test('ALC-412 : une micro-respiration de 1 mesure ne coupe pas la phrase (fusion)', () => {
  // Une seule mesure muette en 5 : la phrase reste 1..8.
  const merged = computeVocalSpans(envPerBar([1, 1, 1, 1, 0, 1, 1, 1, 1, 1]));
  assert.deepEqual(merged, [{ startBar: 1, endBar: 10 }]);
  // Deux mesures muettes en revanche séparent bien deux plages (respiration réelle).
  const split = computeVocalSpans(envPerBar([1, 1, 1, 1, 0, 0, 1, 1, 1, 1]));
  assert.deepEqual(split, [
    { startBar: 1, endBar: 4 },
    { startBar: 7, endBar: 10 },
  ]);
  assertSpansShape(split);
});

test('ALC-412 : seuil d’activité — sous 18 % du pic, une mesure n’est pas chantée', () => {
  // Pic à 1 → une mesure à 0,17 du pic est sous le seuil ; à 0,19 elle est au-dessus.
  const below = computeVocalSpans(envPerBar([1, 0.17, 0.17, 1]));
  assert.deepEqual(below, [
    { startBar: 1, endBar: 1 },
    { startBar: 4, endBar: 4 },
  ]);
  const above = computeVocalSpans(envPerBar([1, 0.19, 0.19, 1]));
  assert.deepEqual(above, [{ startBar: 1, endBar: 4 }]);
});

test('ALC-412 : signal silencieux, enveloppe absente, vide ou nulle → tableau vide (jamais d’erreur)', () => {
  assert.deepEqual(computeVocalSpans(envPerBar([0, 0, 0, 0, 0, 0, 0, 0])), []);
  assert.deepEqual(computeVocalSpans({ bpm: 120, durationSec: 32 }), []);
  assert.deepEqual(computeVocalSpans({ bpm: 120, durationSec: 32, stemEnvelopes: { vocals: [] } }), []);
  assert.deepEqual(computeVocalSpans({ bpm: 120, durationSec: 0, stemEnvelopes: { vocals: [1, 1] } }), []);
  assert.deepEqual(computeVocalSpans({ bpm: 120, durationSec: -3, stemEnvelopes: { vocals: [1, 1] } }), []);
  // Le repli `fallbackEnvelope` (waveform globale) n'est JAMAIS utilisé : il ne dit rien de la voix.
  assert.deepEqual(
    computeVocalSpans({ bpm: 120, durationSec: 32, fallbackEnvelope: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] }),
    []
  );
});

test('ALC-412 : mesures ENTIÈRES >= 1 et plafond de 32 plages sur un signal tout chanté', () => {
  const long = computeVocalSpans(envPerBar(Array.from({ length: 4000 }, () => 1)));
  assert.equal(long.length, 1, 'un seul bloc chanté continu');
  assert.deepEqual(long, [{ startBar: 1, endBar: 4000 }]);
  assertSpansShape(long);

  // 40 plages disjointes (1 mesure chantée / 3 muettes) → plafonné à 32, premières conservées.
  const stutter = Array.from({ length: 160 }, (_, i) => (i % 4 === 0 ? 1 : 0));
  const capped = computeVocalSpans(envPerBar(stutter));
  assert.equal(capped.length, MAX_VOCAL_SPANS);
  assert.equal(MAX_VOCAL_SPANS, 32);
  assert.deepEqual(capped[0], { startBar: 1, endBar: 1 });
  assert.equal(capped[31].startBar, 125);
  assertSpansShape(capped);

  // bpm non fini ou nul → repli 120 sans division par zéro.
  const fallbackBpm = computeVocalSpans({
    bpm: Number.NaN,
    durationSec: 16,
    stemEnvelopes: { vocals: [1, 1, 1, 1, 1, 1, 1, 1] },
  });
  assert.deepEqual(fallbackBpm, [{ startBar: 1, endBar: 8 }]);
  assertSpansShape(fallbackBpm);
});
