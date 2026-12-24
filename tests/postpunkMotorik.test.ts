// ALC-396 : règle métier POST-PUNK MOTORIK × VOIX HOUSE / POP MÉLANCOLIQUE (126–134 BPM, mineur).
// Décisions PURES : compatibilité (harmonie mineure stricte + tempo, écart ≤ 5 %) → plan mesuré
// (prologue 8 · installation 8 · cycles 24/24/32 en continu · outro 8 plein + 8 basse seule).
// Lancement : node --import ./tests/loader.mjs --test tests/postpunkMotorik.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluatePostpunkMotorikCompatibility,
  computePostpunkMotorikPlan,
  POSTPUNK_MOTORIK_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

function meta(bpm: number, camelot: string | null, vocal = 0.5, genre = 'Post-Punk'): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: 0.3, bpm, camelotKey: camelot };
}

// ── 1. Compatibilité : harmonie MINEURE stricte + 126–134 BPM, écart ≤ 5 % ─────────────────────
test('post-punk : même clé mineure (8A/8A) → compatible, socle mineur', () => {
  const c = evaluatePostpunkMotorikCompatibility({ bpmA: 130, bpmB: 132, camelotA: '8A', camelotB: '8A' });
  assert.equal(c.sameKey, true);
  assert.equal(c.bedMinor, true);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 130);
  assert.match(c.reason, /POST-PUNK MOTORIK/);
});

test('post-punk : relatif mineur/majeur (8A ↔ 8B) → compatible', () => {
  const c = evaluatePostpunkMotorikCompatibility({ bpmA: 128, bpmB: 128, camelotA: '8A', camelotB: '8B' });
  assert.equal(c.relative, true);
  assert.equal(c.eligible, true);
});

test('post-punk : socle MAJEUR (8B) → refusé (harmonie mineure exigée)', () => {
  const c = evaluatePostpunkMotorikCompatibility({ bpmA: 130, bpmB: 130, camelotA: '8B', camelotB: '8B' });
  assert.equal(c.bedMinor, false);
  assert.equal(c.sameKey, true);
  assert.equal(c.eligible, false);
});

test('post-punk : clés écartées (8A ↔ 9A) ou hors fenêtre (120 / 140 BPM) → refusé', () => {
  assert.equal(
    evaluatePostpunkMotorikCompatibility({ bpmA: 130, bpmB: 130, camelotA: '8A', camelotB: '9A' }).eligible,
    false
  );
  assert.equal(
    evaluatePostpunkMotorikCompatibility({ bpmA: 120, bpmB: 120, camelotA: '8A', camelotB: '8A' }).eligible,
    false
  );
  assert.equal(
    evaluatePostpunkMotorikCompatibility({ bpmA: 140, bpmB: 140, camelotA: '8A', camelotB: '8A' }).eligible,
    false
  );
});

test('post-punk : écart 5 % exact accepté (126 → 132,3), 5,5 % refusé — plus large que les autres règles', () => {
  const ok = evaluatePostpunkMotorikCompatibility({ bpmA: 126, bpmB: 132.3, camelotA: '8A', camelotB: '8A' });
  assert.ok(Math.abs(ok.tempoDeltaPct - 5) < 1e-9);
  assert.equal(ok.eligible, true);
  assert.equal(
    evaluatePostpunkMotorikCompatibility({ bpmA: 126, bpmB: 132.93, camelotA: '8A', camelotB: '8A' }).eligible,
    false
  );
  assert.equal(POSTPUNK_MOTORIK_RULE.tempoTolerancePct, 5);
});

test('post-punk : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluatePostpunkMotorikCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, null);
  assert.equal(c.bedMinor, false);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
});

// ── 2. Routage de spécialité ────────────────────────────────────────────────────────────────
test('post-punk : 130 BPM mineur + voix B → spécialité postpunk-motorik-house-vocal (creux 2 000 Hz)', () => {
  const r = resolveMashupSpecialty(meta(130, '8A', 0.2), meta(130, '8A', 0.6, 'House'));
  assert.equal(r.specialty, 'postpunk-motorik-house-vocal');
  assert.equal(r.midNotchHz, 2000);
});

test('post-punk : socle majeur ou clés écartées → pas de spécialité post-punk', () => {
  assert.notEqual(resolveMashupSpecialty(meta(130, '8B', 0.2), meta(130, '8B', 0.6)).specialty, 'postpunk-motorik-house-vocal');
  assert.notEqual(resolveMashupSpecialty(meta(130, '8A', 0.2), meta(130, '9A', 0.6)).specialty, 'postpunk-motorik-house-vocal');
});

test('post-punk : fenêtre disjointe du pont caméo (100–115) — à 130 BPM, deux voix routent en post-punk', () => {
  const r = resolveMashupSpecialty(meta(130, '8A', 0.6), meta(130, '8A', 0.6));
  assert.equal(r.specialty, 'postpunk-motorik-house-vocal', 'hors fenêtre caméo : la règle post-punk s’applique');
  // Dans le recouvrement 100–110 BPM mineur, deux voix fortes routent en DUO ALTERNÉ (ALC-399) ;
  // au-delà de 110 BPM c'est le pont caméo (ALC-393) qui reprend la main.
  const overlap = resolveMashupSpecialty(meta(104, '8A', 0.6), meta(104, '8A', 0.6));
  assert.equal(overlap.specialty, 'bilingual-duet-alternating-synthpop');
  assert.equal(resolveMashupSpecialty(meta(113, '8A', 0.6), meta(113, '8A', 0.6)).specialty, 'vocal-cameo-midtempo');
});

// ── 3. Plan mesuré ──────────────────────────────────────────────────────────────────────────
const planAt = (bpm = 130, fdb = 0.5, dur = 1200) =>
  computePostpunkMotorikPlan({ bpmMaster: bpm, bpmVocal: bpm * 0.98, bedFirstDownbeatSeconds: fdb, bedDurationSeconds: dur });

test('post-punk : jalons M17 / M97 / M105 ancrés sur le downbeat du socle', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.ok(Math.abs(plan.vocalEntrySeconds - at(17)) < 1e-6, 'entrée voix = M17');
  assert.ok(Math.abs(plan.outroGuitarSeconds - at(97)) < 1e-6, 'outro 1 = M97');
  assert.ok(Math.abs(plan.outroBassSeconds - at(105)) < 1e-6, 'outro 2 = M105');
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
});

test('post-punk : prologue 8 mes (other seul, LPF 1 400 Hz / 16 temps) puis installation 8 mes', () => {
  const plan = planAt();
  const [prologue, installation] = plan.sections;
  assert.equal(prologue.key, 'prologue');
  assert.deepEqual(prologue.bed, ['other'], 'pas de batterie au prologue');
  assert.equal(prologue.vocals, 'none');
  assert.equal(prologue.endBar, 8);
  assert.deepEqual(prologue.filterA, { type: 'lpf', freqHz: 1400, rampBeats: 16 });
  assert.equal(installation.key, 'installation');
  assert.equal(installation.startBar, 9);
  assert.equal(installation.endBar, 16);
  assert.deepEqual(installation.bed, ['drums', 'bass', 'other']);
  assert.deepEqual(installation.filterA, { type: 'none', freqHz: 16000, rampBeats: 4 });
});

test('post-punk : couplets/refrains en continu 24 + 24 + 32 mes (M17–M96) sans jamais couper la batterie', () => {
  const plan = planAt();
  const sung = plan.sections.filter((x) => x.vocals === 'B');
  assert.deepEqual(sung.map((x) => [x.startBar, x.endBar]), [[17, 40], [41, 64], [65, 96]]);
  for (const s of sung) {
    assert.ok(s.bed.includes('drums'), `M${s.startBar} : la batterie reste ouverte`);
    assert.deepEqual(s.bed, ['drums', 'bass', 'other']);
  }
  // Continuité : aucune section instrumentale entre M17 et M96.
  const between = plan.sections.filter((s) => s.startBar >= 17 && s.endBar <= 96);
  assert.equal(between.length, 3);
  for (let i = 1; i < between.length; i++) {
    assert.equal(between[i].startBar, between[i - 1].endBar + 1, 'aucune coupure rythmique');
  }
});

test('post-punk : outro par soustraction — 8 mes riff plein puis 8 mes BASSE SEULE', () => {
  const plan = planAt();
  const guitar = plan.sections.find((x) => x.key === 'outro-guitar')!;
  const bass = plan.sections.find((x) => x.key === 'outro-bass')!;
  assert.deepEqual([guitar.startBar, guitar.endBar], [97, 104]);
  assert.deepEqual(guitar.bed, ['drums', 'bass', 'other']);
  assert.equal(guitar.vocals, 'none');
  assert.deepEqual([bass.startBar, bass.endBar], [105, 112]);
  assert.deepEqual(bass.bed, ['bass'], 'strip-down : la ligne de basse seule');
  assert.equal(bass.vocals, 'none');
  assert.equal(plan.outroEndSeconds, bass.endSeconds);
});

test('post-punk : sections contiguës, voix B seule, ducking sur TOUT le chant', () => {
  const plan = planAt();
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
  }
  for (const x of plan.sections) assert.ok(['B', 'none'].includes(x.vocals));
  assert.equal(plan.duckWindows.length, 3, 'trois sections chantées duckées');
  const sung = plan.sections.filter((x) => x.vocals === 'B');
  plan.duckWindows.forEach((w, i) => {
    assert.ok(Math.abs(w.startSeconds - sung[i].startSeconds) < 1e-6);
    assert.ok(Math.abs(w.endSeconds - sung[i].endSeconds) < 1e-6);
  });
  for (const s of plan.sections.filter((x) => x.vocals === 'none')) {
    assert.equal(s.duckOther, false, 'pas de creux hors chant');
  }
});

test('post-punk : Vocal Pocket = HPF 120 Hz, creux léger −3,0 dB @ 2 000 Hz (Q 1,2)', () => {
  const plan = planAt();
  assert.equal(plan.vocalHighpassHz, 120);
  assert.equal(plan.duckFreqHz, 2000);
  assert.equal(plan.duckGainDb, -3.0);
  assert.equal(plan.duckQ, 1.2);
  assert.ok(Math.abs(plan.vocalPlaybackRate - 1) <= 0.05 + 1e-9, '≤ 5 % de pliage');
});

test('post-punk : repli garanti (jamais NaN) avec durée/BPM nuls et socle court', () => {
  const plan = computePostpunkMotorikPlan({ bpmMaster: 0, bpmVocal: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.vocalEntrySeconds,
    plan.outroGuitarSeconds,
    plan.outroBassSeconds,
    plan.outroEndSeconds,
    plan.measureSeconds,
    plan.vocalPlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  const short = computePostpunkMotorikPlan({ bpmMaster: 130, bpmVocal: 130, bedDurationSeconds: 30 });
  assert.ok(short.outroEndSeconds >= short.outroBassSeconds);
  assert.ok(short.outroEndSeconds <= 30 + 1e-9);
});