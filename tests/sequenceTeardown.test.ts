// ALC-323 : tests `node --test` de la cohérence des chapitres du Rouleau de Partition et du
// nettoyage d'état en fin de séquence (ducking, compléments, réverbération adaptative, overrides DJ).
// Lancement : node --import ./tests/loader.mjs --test tests/sequenceTeardown.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ARRANGEMENT_CHAPTER_LABELS,
  ARRANGEMENT_CHAPTER_MIN_MEASURES,
  buildArrangementChapters,
  modifiedStemGain,
  normalizeArrangementChapters,
  reverbWetForTrack,
  sequenceTeardownReset,
} from '$lib/audio/stemMix';
import { GLUE_REVERB_DEFAULT_WET } from '$lib/audio/player';

test('ALC-323 : chapitres ordonnés, sans doublon parasite ni micro-chapitre aberrant', () => {
  const measureSec = 2; // 120 BPM
  const ch = (id: string, kind: string, start: number, end: number) => ({
    id,
    kind: kind as never,
    label: kind,
    startSeconds: start,
    endSeconds: end,
    bar: 0,
    endBar: 0,
    instrumental: kind !== 'vocal',
  });
  // Entrée volontairement désordonnée et polluée : doublon strict, micro-chapitre (0,4 s), chapitre
  // niché de même nature (doublon parasite), bornes inversées et entrée NaN.
  const messy = [
    ch('b', 'vocal', 16, 60),
    ch('a', 'intro', 0, 16),
    ch('b', 'vocal', 16, 60), // doublon STRICT
    ch('micro', 'respiration', 20, 20.4), // micro-chapitre < 1 mesure
    ch('nested', 'vocal', 20, 40), // niché dans `b`, même nature → parasite
    ch('r', 'respiration', 30, 38), // respiration nichée LÉGITIME (nature différente)
    ch('bad', 'outro', 90, 80), // bornes inversées
    ch('nan', 'chorus', Number.NaN, 10),
    ch('o', 'outro', 180, 200),
  ];
  const out = normalizeArrangementChapters(messy, { measureSec });
  // ① Ordre chronologique strictement croissant.
  for (let i = 1; i < out.length; i++) {
    assert.ok(out[i].startSeconds >= out[i - 1].startSeconds, `chapitres ordonnés (${i})`);
  }
  // ② Aucun doublon (mêmes nature + bornes).
  const keys = out.map((c) => `${c.kind}|${c.startSeconds}|${c.endSeconds}`);
  assert.equal(new Set(keys).size, keys.length, 'aucun doublon');
  assert.equal(out.filter((c) => c.id === 'b').length, 1, 'le doublon strict a été fusionné');
  // ③ Micro-chapitres supprimés.
  assert.ok(!out.some((c) => c.id === 'micro'), `aucun chapitre < ${ARRANGEMENT_CHAPTER_MIN_MEASURES} mesure`);
  assert.ok(out.every((c) => c.endSeconds - c.startSeconds >= measureSec - 1e-6));
  // ④ Doublon parasite niché supprimé, respiration nichée CONSERVÉE (natures différentes).
  assert.ok(!out.some((c) => c.id === 'nested'), 'chapitre niché de même nature supprimé');
  assert.ok(out.some((c) => c.id === 'r'), 'respiration nichée conservée (elle doit être jouée)');
  // ⑤ Bornes jamais inversées, entrées NaN ignorées, mesures cohérentes.
  assert.ok(!out.some((c) => c.id === 'bad' || c.id === 'nan'));
  for (const c of out) {
    assert.ok(c.endBar >= c.bar, `bornes de mesures cohérentes (${c.id})`);
    assert.ok(c.endSeconds > c.startSeconds);
    assert.equal(c.label, ARRANGEMENT_CHAPTER_LABELS[c.kind]);
  }
  // ⑥ Un plan RÉEL passe les mêmes invariants : jamais plus de 6 repères de structure à afficher.
  const plan = buildArrangementChapters({
    ostBpm: 120,
    ostFirstDownbeatSeconds: 0.18,
    ostEntrySeconds: 16.18,
    vocalStartSeconds: 24.18,
    chorusEndSeconds: 120,
    bareOutroStartSeconds: 180,
    ostDurationSeconds: 200,
    breathingWindows: [{ startSeconds: 60, endSeconds: 68 }],
  });
  const normalized = normalizeArrangementChapters(plan, { measureSec, firstDownbeatSeconds: 0.18 });
  for (let i = 1; i < normalized.length; i++) {
    assert.ok(normalized[i].startSeconds >= normalized[i - 1].startSeconds, 'plan ordonné');
  }
  assert.ok(normalized.length <= 6, `ligne STRUCTURE bornable (${normalized.length} repères)`);
  assert.ok(normalized.length === plan.length, 'la normalisation n’altère pas un plan déjà cohérent');
  // Appel idempotent (le Rouleau peut le reboucler).
  assert.deepEqual(normalizeArrangementChapters(normalized, { measureSec }), normalized);
  // Entrées dégénérées.
  assert.deepEqual(normalizeArrangementChapters(null), []);
  assert.deepEqual(normalizeArrangementChapters([]), []);
});

test('ALC-323 : fin de séquence — aucune modulation temporaire ne survit (état résiduel nul)', () => {
  // ① État canonique de fin de séquence : tout est relâché, la réverbération revient au nominal.
  const reset = sequenceTeardownReset({ reverbWet: GLUE_REVERB_DEFAULT_WET });
  assert.equal(reset.contextualDuckActive, false);
  assert.deepEqual(reset.contextualDuckWindows, []);
  assert.deepEqual(reset.respirationComplements, []);
  assert.deepEqual(reset.stemModifiers, { A: {}, B: {} });
  assert.deepEqual(reset.djStemOverride, { A: {}, B: {} });
  assert.equal(reset.reverbWet, GLUE_REVERB_DEFAULT_WET);
  assert.equal(reset.playing, false);
  assert.equal(reset.starting, false);
  // Sans dosage fourni : plancher (jamais 0 → la réverbération partagée reste vivante).
  const bare = sequenceTeardownReset();
  assert.ok(bare.reverbWet > 0);

  // ② Après nettoyage, la loi de gain redonne le MIX NOMINAL pour chaque stem (aucun `other` adouci,
  //    aucun complément encore ouvert, mutes du DJ conservés).
  const deckNominal = { vocals: { muted: false, volume: 1 }, drums: { muted: false, volume: 1 }, bass: { muted: false, volume: 1 }, other: { muted: false, volume: 1 } };
  for (const [stem, st] of Object.entries(deckNominal)) {
    const mod = reset.stemModifiers.A[stem as 'other'] ?? null;
    assert.equal(modifiedStemGain(stem, st.muted, st.volume, mod, { djOverride: !!reset.djStemOverride.A[stem as 'other'] }), 1);
  }
  // Et un stem resté muet par un preset retrouve son silence (aucun complément résiduel).
  assert.equal(modifiedStemGain('other', true, 1, reset.stemModifiers.B.other ?? null), 0);

  // ③ La réverbération adaptative d'une piste chargée était réduite — le nettoyage la ramène au
  //    dosage nominal (jamais de queue restée écourtée).
  const reduced = reverbWetForTrack({ baseWet: GLUE_REVERB_DEFAULT_WET, midCongestionScore: 1, vocalActivityRatio: 1 });
  assert.ok(reduced < GLUE_REVERB_DEFAULT_WET);
  assert.equal(reset.reverbWet, GLUE_REVERB_DEFAULT_WET);
  assert.equal(reverbWetForTrack({ baseWet: reset.reverbWet, midCongestionScore: 0, vocalActivityRatio: 0 }), GLUE_REVERB_DEFAULT_WET);

  // ④ Idempotence : nettoyer deux fois donne le même état (appelé depuis stopDeck ET stopArrangementScore).
  assert.deepEqual(sequenceTeardownReset({ reverbWet: GLUE_REVERB_DEFAULT_WET }), reset);
});
