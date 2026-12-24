// ALC-404 : règle métier FUNK-POP 80s × HIP-HOP / RAP 90s (appel-réponse & dance break, 112–120 BPM).
// Décisions PURES : compatibilité (0/±1 quinte ou relative, écart ≤ 7 %) → plan mesuré (104 mesures :
// intro 8 · hook A/B 16 · rap 16 · refrain 8 · rap 16 · dance break 8 · climax 24 · outro 8).
// Lancement : node --import ./tests/loader.mjs --test tests/funkpopHiphop.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluateFunkpopHiphopCompatibility,
  computeFunkpopHiphopPlan,
  FUNKPOP_HIPHOP_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

function meta(bpm: number, camelot: string | null, vocal = 0.5, genre = 'Funk-Pop 80s'): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: 0.3, bpm, camelotKey: camelot };
}

// ── 1. Compatibilité : harmonie ≤ ±1 pas (ou relative), 112–120 BPM, écart ≤ 7 % ─────────────────
test('funk-pop × rap : même clé (1B/1B) → compatible', () => {
  const c = evaluateFunkpopHiphopCompatibility({ bpmA: 115.5, bpmB: 118, camelotA: '1B', camelotB: '1B' });
  assert.equal(c.sameKey, true);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 115.5);
  assert.match(c.reason, /FUNK-POP × RAP/);
});

test('funk-pop × rap : quinte voisine (1B ↔ 12B / 1B ↔ 2B) et relative (1B ↔ 1A) acceptées', () => {
  assert.equal(evaluateFunkpopHiphopCompatibility({ bpmA: 116, bpmB: 116, camelotA: '1B', camelotB: '12B' }).neighbor, true);
  assert.equal(evaluateFunkpopHiphopCompatibility({ bpmA: 116, bpmB: 116, camelotA: '1B', camelotB: '2B' }).eligible, true);
  assert.equal(evaluateFunkpopHiphopCompatibility({ bpmA: 116, bpmB: 116, camelotA: '1B', camelotB: '1A' }).relative, true);
});

test('funk-pop × rap : écart de 2 pas (1B ↔ 3B) refusé', () => {
  const c = evaluateFunkpopHiphopCompatibility({ bpmA: 116, bpmB: 116, camelotA: '1B', camelotB: '3B' });
  assert.equal(c.camelotRing, 2);
  assert.equal(c.eligible, false);
});

test('funk-pop × rap : fenêtre 112–120 BPM — 110 et 124 BPM refusés', () => {
  assert.equal(evaluateFunkpopHiphopCompatibility({ bpmA: 110, bpmB: 110, camelotA: '1B', camelotB: '1B' }).eligible, false);
  assert.equal(evaluateFunkpopHiphopCompatibility({ bpmA: 124, bpmB: 124, camelotA: '1B', camelotB: '1B' }).eligible, false);
});

test('funk-pop × rap : écart 7 % exact accepté (112 → 119,84), 7,5 % refusé', () => {
  const ok = evaluateFunkpopHiphopCompatibility({ bpmA: 112, bpmB: 119.84, camelotA: '1B', camelotB: '1B' });
  assert.ok(Math.abs(ok.tempoDeltaPct - 7) < 1e-9);
  assert.equal(ok.eligible, true);
  assert.equal(
    evaluateFunkpopHiphopCompatibility({ bpmA: 112, bpmB: 119.85, camelotA: '1B', camelotB: '1B' }).eligible,
    false
  );
  assert.equal(FUNKPOP_HIPHOP_RULE.tempoTolerancePct, 7);
});

test('funk-pop × rap : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluateFunkpopHiphopCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, null);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
});

// ── 2. Routage de spécialité et précédence ──────────────────────────────────────────────────────
test('funk-pop × rap : 115,5 BPM 1B, deux voix → funkpop80s-hiphop90s-hook-duet (creux 1 950 Hz)', () => {
  const r = resolveMashupSpecialty(meta(115.5, '1B', 0.55, 'Funk-Pop 80s'), meta(115.5, '1B', 0.6, 'Hip-Hop 90s'));
  assert.equal(r.specialty, 'funkpop80s-hiphop90s-hook-duet');
  assert.equal(r.midNotchHz, 1950);
});

test('funk-pop × rap : l’appel-réponse prime sur les heuristiques de genre Pop/Rock et Hip-Hop', () => {
  // Même couple de genres mais hors de la fenêtre de tempo → l'heuristique de genre reprend la main.
  const outside = resolveMashupSpecialty(meta(126, '1B', 0.55, 'Funk-Pop 80s'), meta(126, '1B', 0.6, 'Hip-Hop 90s'));
  assert.notEqual(outside.specialty, 'funkpop80s-hiphop90s-hook-duet');
  assert.notEqual(outside.specialty, 'standard');
});

test('funk-pop × rap : sans voix côté A, clés à 2 pas ou hors fenêtre → pas de spécialité', () => {
  assert.notEqual(
    resolveMashupSpecialty(meta(115.5, '1B', 0.1), meta(115.5, '1B', 0.6)).specialty,
    'funkpop80s-hiphop90s-hook-duet'
  );
  assert.notEqual(
    resolveMashupSpecialty(meta(115.5, '1B', 0.55), meta(115.5, '3B', 0.6)).specialty,
    'funkpop80s-hiphop90s-hook-duet'
  );
  assert.notEqual(
    resolveMashupSpecialty(meta(110, '1B', 0.55), meta(110, '1B', 0.6)).specialty,
    'funkpop80s-hiphop90s-hook-duet'
  );
});

test('funk-pop × rap : la règle radio 80s (une seule voix B) n’est pas captée', () => {
  const r = resolveMashupSpecialty(meta(116.5, '7B', 0.2, 'Synth-Pop'), meta(116.5, '7A', 0.62, 'Soul'));
  assert.equal(r.specialty, 'sophistipop-synthpop80s-radio-groove');
});

// ── 3. Plan mesuré (104 mesures) ───────────────────────────────────────────────────────────────
const planAt = (bpm = 115.5, fdb = 0.5, dur = 1400) =>
  computeFunkpopHiphopPlan({ bpmMaster: bpm, bpmVocal: bpm * 0.95, bedFirstDownbeatSeconds: fdb, bedDurationSeconds: dur });

test('funk-pop × rap : grille des repères M9 / M25 / M49 / M65 / M73 / M97 et format 104 mesures', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.ok(Math.abs(plan.hookSeconds - at(9)) < 1e-6, 'hook = M9');
  assert.ok(Math.abs(plan.rapVerse1Seconds - at(25)) < 1e-6, 'couplet 1 rap = M25');
  assert.ok(Math.abs(plan.rapVerse2Seconds - at(49)) < 1e-6, 'couplet 2 rap = M49');
  assert.ok(Math.abs(plan.danceBreakSeconds - at(65)) < 1e-6, 'dance break = M65');
  assert.ok(Math.abs(plan.climaxSeconds - at(73)) < 1e-6, 'climax = M73');
  assert.ok(Math.abs(plan.outroStartSeconds - at(97)) < 1e-6, 'outro = M97');
  assert.equal(plan.sections[plan.sections.length - 1].endBar, 104);
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
  assert.equal(plan.responseDeck, 'A');
  assert.equal(plan.endSeconds, plan.sections[plan.sections.length - 1].endSeconds);
});

test('funk-pop × rap : intro 8 mes sans voix, puis hook appel-réponse A/B (16 mes)', () => {
  const plan = planAt();
  const intro = plan.sections[0];
  assert.equal(intro.key, 'intro');
  assert.deepEqual([intro.startBar, intro.endBar], [1, 8]);
  assert.equal(intro.voice, 'none');
  assert.ok(!intro.bed.includes('vocals'));
  const hook = plan.sections.find((x) => x.key === 'hook')!;
  assert.deepEqual([hook.startBar, hook.endBar], [9, 24]);
  assert.equal(hook.voice, 'both', 'hook : A.vocals et B.vocals ouvertes (appel-réponse)');
  assert.equal(hook.callResponse, true, 'archétype call-response requis');
  assert.deepEqual(hook.bed, ['drums', 'bass', 'other', 'vocals']);
  assert.equal(hook.duckOther, false);
});

test('funk-pop × rap : couplets rap isolés M25–M40 et M49–M64 sur groove sec, A.vocals coupée', () => {
  const plan = planAt();
  const raps = plan.sections.filter((x) => x.key === 'rap-verse');
  assert.deepEqual(raps.map((r) => [r.startBar, r.endBar]), [[25, 40], [49, 64]]);
  for (const r of raps) {
    assert.equal(r.voice, 'B');
    assert.ok(!r.bed.includes('vocals'), 'A.vocals coupée pendant le flow');
    assert.deepEqual(r.bed, ['drums', 'bass', 'other'], 'groove sec : socle complet, sans voix A');
    assert.equal(r.duckOther, true, 'creux actif : intelligibilité du flow rapide');
  }
});

test('funk-pop × rap : refrain 2 contrapuntique 8 mes (M41–M48) à deux voix', () => {
  const plan = planAt();
  const refrain = plan.sections.find((x) => x.key === 'refrain')!;
  assert.deepEqual([refrain.startBar, refrain.endBar], [41, 48]);
  assert.equal(refrain.voice, 'both');
  assert.equal(refrain.callResponse, true);
  assert.ok(refrain.bed.includes('vocals'));
});

test('funk-pop × rap : dance break M65–M72 — batterie + basse seules, HPF 200 Hz, voix B maintenue', () => {
  const plan = planAt();
  const brk = plan.sections.find((x) => x.key === 'dance-break')!;
  assert.deepEqual([brk.startBar, brk.endBar], [65, 72]);
  assert.deepEqual(brk.bed, ['drums', 'bass'], 'A.other retiré : break percussif allégé');
  assert.equal(brk.voice, 'B', 'le flow rap continue sur le break');
  assert.deepEqual(brk.filterA, { type: 'hpf', freqHz: 200, rampBeats: 4 });
  assert.equal(brk.duckOther, false);
});

test('funk-pop × rap : climax 24 mes (M73–M96) et outro appel-réponse 8 mes (M97–M104)', () => {
  const plan = planAt();
  const climax = plan.sections.find((x) => x.key === 'climax')!;
  assert.deepEqual([climax.startBar, climax.endBar], [73, 96]);
  assert.equal(climax.voice, 'both');
  assert.deepEqual(climax.bed, ['drums', 'bass', 'other', 'vocals']);
  assert.deepEqual(climax.filterA, { type: 'none', freqHz: 16000, rampBeats: 1 });
  const outro = plan.sections[plan.sections.length - 1];
  assert.equal(outro.key, 'outro');
  assert.deepEqual([outro.startBar, outro.endBar], [97, 104]);
  assert.equal(outro.voice, 'both');
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 1500, rampBeats: 16 });
  assert.ok((outro.filterA?.rampBeats ?? 0) <= 16, 'rampe dans le contrat de partition');
});

test('funk-pop × rap : sections contiguës, creux limité aux deux couplets rap', () => {
  const plan = planAt();
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
  }
  assert.equal(plan.duckWindows.length, 2, 'couplet 1 rap et couplet 2 rap');
  const raps = plan.sections.filter((x) => x.key === 'rap-verse');
  plan.duckWindows.forEach((w, i) => {
    assert.equal(w.startSeconds, raps[i].startSeconds);
    assert.equal(w.endSeconds, raps[i].endSeconds);
  });
  for (const s of plan.sections.filter((x) => !x.duckOther)) {
    assert.notEqual(s.key, 'rap-verse', 'un couplet rap sans creux serait une régression');
  }
});

test('funk-pop × rap : fenêtres d’appel-réponse = hook, refrain 2, climax et outro', () => {
  const plan = planAt();
  assert.equal(plan.callResponseWindows.length, 4);
  const both = plan.sections.filter((x) => x.callResponse);
  plan.callResponseWindows.forEach((w, i) => {
    assert.equal(w.startSeconds, both[i].startSeconds);
    assert.equal(w.endSeconds, both[i].endSeconds);
  });
  for (const s of plan.sections.filter((x) => x.callResponse)) {
    assert.equal(s.voice, 'both');
    assert.ok(s.bed.includes('vocals'));
  }
});

test('funk-pop × rap : Vocal Pocket Rap/Funk — HPF 115 Hz, creux −3,5 dB @ 1 950 Hz (Q 1,2)', () => {
  const plan = planAt();
  assert.equal(plan.vocalHighpassHz, 115);
  assert.equal(plan.duckFreqHz, 1950);
  assert.equal(plan.duckGainDb, -3.5);
  assert.equal(plan.duckQ, 1.2);
  assert.ok(Math.abs(plan.vocalPlaybackRate - 1) <= 0.07 + 1e-9);
});

test('funk-pop × rap : repli garanti (jamais NaN) avec durée/BPM nuls et socle court', () => {
  const plan = computeFunkpopHiphopPlan({ bpmMaster: 0, bpmVocal: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.hookSeconds,
    plan.rapVerse1Seconds,
    plan.rapVerse2Seconds,
    plan.danceBreakSeconds,
    plan.climaxSeconds,
    plan.outroStartSeconds,
    plan.endSeconds,
    plan.measureSeconds,
    plan.vocalPlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  const short = computeFunkpopHiphopPlan({ bpmMaster: 115.5, bpmVocal: 115.5, bedDurationSeconds: 45 });
  assert.ok(short.endSeconds >= short.outroStartSeconds);
  assert.ok(short.endSeconds <= 45 + 1e-9);
});