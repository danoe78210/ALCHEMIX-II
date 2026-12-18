// ALC-320 : tests `node --test` de l'entrée vocale PLAFONNÉE (pas d'attente de 30–45 s) et de la
// STRUCTURE de partition (chapitres lisibles + respiration instrumentale garantie).
// Lancement : node --import ./tests/loader.mjs --test tests/vocalEntryRespiration.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ARRANGEMENT_CHAPTER_LABELS,
  OST_ENTRY_MAX_MEASURES,
  RESPIRATION_MIN_MEASURES,
  VOCAL_CONTINUOUS_MAX_MEASURES,
  computeContinuousOstMashupPlan,
  buildArrangementChapters,
} from '$lib/audio/stemMix';

/** Enveloppe vocale synthétique : premier chant à `startSeconds`, jusqu'à `endSeconds`. */
function vocalEnvelope(durationSeconds: number, startSeconds: number, endSeconds: number, bins = 2000): Float32Array {
  const env = new Float32Array(bins);
  const binSec = durationSeconds / bins;
  for (let i = 0; i < bins; i++) {
    const t = i * binSec;
    env[i] = t >= startSeconds && t <= endSeconds ? 0.85 : 0;
  }
  return env;
}

test('ALC-320 : entrée vocale plafonnée à 8 mesures (jamais 30–45 s d’attente sur l’intro)', () => {
  const bpm = 120;
  const measureSec = 4 * (60 / bpm); // 2 s
  const plan = computeContinuousOstMashupPlan({
    ostBpm: bpm,
    vocalBpm: bpm,
    gridOffsetMs: 0,
    ostEntryHintSeconds: 60, // l'OST « proposerait » d'entrer à 1 min (ex-M33)
    vocalStartHintSeconds: 40, // repère d'enveloppe tardif
    ostDurationSeconds: 200,
    vocalDurationSeconds: 200,
    ostFirstDownbeatSeconds: 0.18,
    vocalFirstDownbeatSeconds: 0.42,
  });
  // ① Plafond exprimé en MESURES : l'entrée ne dépasse jamais 8 mesures après le downbeat de A.
  assert.ok(
    plan.ostEntrySeconds - 0.18 <= OST_ENTRY_MAX_MEASURES * measureSec + 1e-6,
    `ostEntry (${plan.ostEntrySeconds} s) ≤ 8 mesures (${OST_ENTRY_MAX_MEASURES * measureSec} s) après fdbA`
  );
  assert.equal(plan.entryDelayMeasures, OST_ENTRY_MAX_MEASURES, 'délai d’entrée annoncé = 8 mesures');
  assert.ok(plan.ostEntrySeconds < 20, `plus d’attente de 30–45 s (entrée à ${plan.ostEntrySeconds} s)`);
  // ② La quantification reste alignée sur les blocs de 4 mesures (2 blocs = 8 mesures).
  const blocks = (plan.ostEntrySeconds - 0.18) / (16 * (60 / bpm));
  assert.equal(blocks, Math.round(blocks), `(entrée − fdbA) reste un multiple entier de 4 mesures (${blocks})`);
  // ③ Sans indice d'entrée, on reste au downbeat (aucun recul).
  const immediate = computeContinuousOstMashupPlan({ ostBpm: bpm, vocalBpm: bpm, ostEntryHintSeconds: 0, ostFirstDownbeatSeconds: 0.18 });
  assert.equal(immediate.ostEntrySeconds, 0.18);
  assert.equal(immediate.entryDelayMeasures, 0);
});

test('ALC-320 : la première PHRASE chantée significative prime sur un repère d’enveloppe tardif', () => {
  const bpm = 120;
  const duration = 200;
  // Le chant commence réellement à 20 s ; le repère d'enveloppe transmis par l'appelant dit 40 s.
  const vocals = vocalEnvelope(duration, 20, 60);
  const plan = computeContinuousOstMashupPlan({
    ostBpm: bpm,
    vocalBpm: bpm,
    gridOffsetMs: 0,
    ostEntryHintSeconds: 0,
    vocalStartHintSeconds: 40,
    ostDurationSeconds: 240,
    vocalDurationSeconds: duration,
    ostFirstDownbeatSeconds: 0,
    vocalFirstDownbeatSeconds: 0,
    vocals,
  });
  // 20 s → quantifié au bloc de 4 mesures (8 s) : 16 s < 40 s → l'intro non chantée est SAUTÉE.
  assert.ok(plan.vocalStartSeconds <= 24, `entrée vocale ramenée à ≤ 24 s, obtenu ${plan.vocalStartSeconds}`);
  assert.ok(plan.vocalStartSeconds < 40, 'le repère tardif de 40 s n’est plus suivi tel quel');
  assert.equal(plan.vocalPhraseSeconds, plan.vocalStartSeconds, 'la phrase retenue est exposée par le plan');
  // Le vocal reste ancré sur SON downbeat et jamais avant.
  assert.ok(plan.vocalStartSeconds >= 0 - 1e-6);
  // Sans signal vocal exploitable, on retombe sur le repère fourni (aucune régression).
  const fallback = computeContinuousOstMashupPlan({
    ostBpm: bpm,
    vocalBpm: bpm,
    ostEntryHintSeconds: 0,
    vocalStartHintSeconds: 40,
    vocalDurationSeconds: duration,
    ostDurationSeconds: 240,
  });
  assert.equal(fallback.vocalStartSeconds, 40, 'repère conservé quand aucune phrase n’est détectable');
});

test('ALC-320 : chapitres lisibles (Intro / Entrée Voix / Refrain / Respiration Instru / Final)', () => {
  const bpm = 120;
  const measureSec = 4 * (60 / bpm); // 2 s
  // Chant continu de 16 s à 180 s (82 mesures) SANS respiration détectée → respiration garantie.
  const chapters = buildArrangementChapters({
    ostBpm: bpm,
    ostFirstDownbeatSeconds: 0,
    ostEntrySeconds: 16,
    vocalStartSeconds: 16,
    chorusEndSeconds: 120,
    bareOutroStartSeconds: 180,
    ostDurationSeconds: 200,
    breathingWindows: [],
  });
  const kinds = chapters.map((c) => c.kind);
  assert.ok(kinds.includes('intro'), 'un chapitre Intro précède l’entrée de la voix');
  assert.ok(kinds.includes('vocal'), 'un chapitre Entrée Voix existe');
  assert.ok(kinds.includes('respiration'), 'une respiration instrumentale est GARANTIE sur un chant long');
  assert.ok(kinds.includes('outro'), 'un chapitre Final clôt la partition');
  // Libellés humains, jamais de sigle cryptique.
  for (const c of chapters) {
    assert.equal(c.label, ARRANGEMENT_CHAPTER_LABELS[c.kind]);
    assert.ok(c.label.length >= 4 && !/^[A-Z]{1,3}$/.test(c.label), `libellé lisible : ${c.label}`);
    assert.ok(c.endSeconds > c.startSeconds, `bornes croissantes pour ${c.id}`);
    assert.ok(c.endBar >= c.bar, `bornes en mesures croissantes pour ${c.id}`);
  }
  // Ordre chronologique + aucun chevauchement des bornes de mesures.
  for (let i = 1; i < chapters.length; i++) {
    assert.ok(chapters[i].startSeconds >= chapters[i - 1].startSeconds - 1e-6, 'chapitres ordonnés');
  }
  const resp = chapters.filter((c) => c.kind === 'respiration');
  for (const r of resp) {
    assert.equal(r.instrumental, true, 'une respiration est instrumentale (voix coupée)');
    assert.ok(
      r.endSeconds - r.startSeconds >= RESPIRATION_MIN_MEASURES * measureSec - 1e-6,
      `respiration ≥ ${RESPIRATION_MIN_MEASURES} mesures (${r.endSeconds - r.startSeconds} s)`
    );
  }
  const vocal = chapters.find((c) => c.kind === 'vocal');
  assert.equal(vocal?.instrumental, false, 'le chapitre Entrée Voix fait chanter la voix');
  // Le chant dépasse bien la limite de continuité ayant déclenché la respiration.
  assert.ok((180 - 16) / measureSec > VOCAL_CONTINUOUS_MAX_MEASURES);
  // Un chant COURT ne fabrique aucun chapitre artificiel.
  const short = buildArrangementChapters({
    ostBpm: bpm,
    ostFirstDownbeatSeconds: 0,
    ostEntrySeconds: 16,
    vocalStartSeconds: 16,
    chorusEndSeconds: 40,
    bareOutroStartSeconds: 44,
    ostDurationSeconds: 48,
    breathingWindows: [],
  });
  assert.ok(!short.some((c) => c.id === 'resp-synth'), 'aucune respiration synthétisée sur un chant court');
  // Les fenêtres de respiration détectées sont reprises telles quelles (jamais dupliquées).
  const withWindows = buildArrangementChapters({
    ostBpm: bpm,
    ostFirstDownbeatSeconds: 0,
    ostEntrySeconds: 16,
    vocalStartSeconds: 16,
    chorusEndSeconds: 120,
    bareOutroStartSeconds: 180,
    ostDurationSeconds: 200,
    breathingWindows: [{ startSeconds: 60, endSeconds: 68 }],
  });
  const detected = withWindows.filter((c) => c.id.startsWith('resp-') && !c.id.includes('synth'));
  assert.equal(detected.length, 1, 'fenêtre détectée reprise');
  assert.equal(detected[0].startSeconds, 60);
  assert.ok(!withWindows.some((c) => c.id === 'resp-synth'), 'aucune respiration artificielle en doublon');
});

test('ALC-320 : la respiration GARANTIE alimente le fondeur de gain (annoncée = entendue)', () => {
  const bpm = 120;
  // OST de 200 s à 120 BPM, entrée de la voix au downbeat : chant continu de l'entrée à l'outro nue
  // (≈ 92 mesures) SANS aucune fenêtre de respiration détectée.
  const plan = computeContinuousOstMashupPlan({
    ostBpm: bpm,
    vocalBpm: bpm,
    gridOffsetMs: 0,
    ostEntryHintSeconds: 0,
    ostDurationSeconds: 200,
    vocalDurationSeconds: 200,
    ostFirstDownbeatSeconds: 0,
    vocalFirstDownbeatSeconds: 0,
  });
  const synth = plan.respirationWindows.filter((w) => w.synthetic);
  assert.equal(synth.length, 1, 'une seule respiration synthétisée (le chant ne respire jamais)');
  assert.equal(synth[0].startSeconds, 92, 'milieu du bloc chanté, quantifié à la mesure');
  assert.equal(synth[0].endSeconds, 100, '4 mesures exactement (aussi longues à l’entrée qu’au retour)');
  // La liste EFFECTIVE est celle consommée par `startOstBreathingFader` : jamais vide sur un chant
  // long sans respiration — sans elle, le Rouleau annoncerait une fenêtre que l'audio ne joue pas.
  assert.ok(plan.respirationWindows.length >= 1, 'le fondeur reçoit au moins la respiration garantie');
  // Les fenêtres DÉTECTÉES gardent leur nature (aucune synthèse ajoutée à tort).
  assert.ok(!plan.breathingWindows.some((w) => (w as { synthetic?: boolean }).synthetic), 'détection intacte');
  // Et la partition affichée lit la MÊME liste : le chapitre Respiration Instru existe, une seule fois.
  const chapters = buildArrangementChapters({
    ostBpm: bpm,
    ostFirstDownbeatSeconds: 0,
    ostEntrySeconds: plan.ostEntrySeconds,
    vocalStartSeconds: plan.vocalStartSeconds,
    bareOutroStartSeconds: plan.bareOutroStartSeconds,
    ostDurationSeconds: 200,
    breathingWindows: plan.respirationWindows,
  });
  const resp = chapters.filter((c) => c.kind === 'respiration');
  assert.equal(resp.length, 1, 'une et une seule respiration affichée (pas de doublon par re-synthèse)');
  assert.equal(resp[0].startSeconds, 92);
  assert.equal(resp[0].instrumental, true, 'voix coupée pendant la respiration');
  // Un chant COURT ne fabrique rien : le fondeur ne reçoit aucune respiration artificielle.
  const short = computeContinuousOstMashupPlan({
    ostBpm: bpm,
    vocalBpm: bpm,
    ostEntryHintSeconds: 0,
    ostDurationSeconds: 48,
    vocalDurationSeconds: 48,
    ostFirstDownbeatSeconds: 0,
    vocalFirstDownbeatSeconds: 0,
  });
  assert.equal(short.respirationWindows.filter((w) => w.synthetic).length, 0, 'aucune respiration sur un chant court');
});

// ALC-320-2 : garantit qu'AUCUNE portion non chantée du stem vocal n'est rejouée par-dessus l'OST,
// quel que soit le repère d'enveloppe fourni par l'appelant (tardif OU précoce/erroné).
// Vérifié sur données réelles (Coldplay « One I Love » : voix à 40,6 s / 1re phrase 47,9 s).
test('ALC-320-2 : le pré-cue vocal ne démarre JAMAIS dans une portion non chantée du stem', () => {
  const bpm = 120;
  const bar4 = 16 * (60 / bpm); // bloc de 4 mesures = 8 s (fdbB = 0)
  // Stem vocal : intro instrumentale jusqu'à 40 s, puis chant continu 40 → 120 s.
  const vocals = vocalEnvelope(200, 40, 120);
  const base = {
    ostBpm: bpm,
    vocalBpm: bpm,
    gridOffsetMs: 0,
    ostEntryHintSeconds: 60,
    ostDurationSeconds: 200,
    vocalDurationSeconds: 200,
    vocals,
    ostFirstDownbeatSeconds: 0,
    vocalFirstDownbeatSeconds: 0,
  };
  // (a) repère d'enveloppe TARDIF (60 s) → suit la phrase réelle (40 s) au lieu du repère.
  const late = computeContinuousOstMashupPlan({ ...base, vocalStartHintSeconds: 60 });
  assert.ok(late.vocalStartSeconds < 60, `repère tardif ramené au chant (${late.vocalStartSeconds} s)`);
  // (b) repère d'enveloppe PRÉCOCE (12 s, dans l'intro NON chantée) → jamais suivi : la voix entre
  //     sur du chant réel, pas sur 28 s d'intro instrumentale du stem vocal.
  const early = computeContinuousOstMashupPlan({ ...base, vocalStartHintSeconds: 12 });
  assert.ok(
    early.vocalStartSeconds >= 40 - 1e-6,
    `vocalStart (${early.vocalStartSeconds} s) ≥ 1re phrase chantée (40 s) — aucune portion non chantée superposée`
  );
  // L'alignement sur le bloc de 4 mesures de A est conservé dans les deux cas.
  for (const p of [late, early]) {
    const k = p.vocalStartSeconds / bar4;
    assert.ok(Math.abs(k - Math.round(k)) < 1e-6, `vocalStart aligné sur le bloc de 4 mesures (${k})`);
  }
});
