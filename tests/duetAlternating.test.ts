// ALC-399 : règle métier DUO VOCAL ALTERNÉ SYNTH-POP CINÉMATIQUE (100–110 BPM, mineur).
// Décisions PURES : compatibilité (mineur strict + tempo ≤ 4 %) → plan mesuré (format compact
// 72 mesures, huit prises de parole alternées, jamais deux voix) → routage de spécialité.
// Lancement : node --import ./tests/loader.mjs --test tests/duetAlternating.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluateDuetAlternatingCompatibility,
  computeDuetAlternatingPlan,
  DUET_ALTERNATING_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

// Genres neutres : les règles de GENRE (pop-rock, funk80s…, évaluées avant) ne doivent pas
// court-circuiter le routage tempo/clé testé ici.
function meta(bpm: number, camelot: string | null, vocal = 0.5, genre = 'Synth-Pop'): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: 0.3, bpm, camelotKey: camelot };
}

// ── 1. Compatibilité : harmonie mineure stricte + 100–110 BPM, écart ≤ 4 % ──────────────────────
test('duo : même clé mineure (11A/11A) → compatible, socle mineur', () => {
  const c = evaluateDuetAlternatingCompatibility({ bpmA: 104.5, bpmB: 106, camelotA: '11A', camelotB: '11A' });
  assert.equal(c.sameKey, true);
  assert.equal(c.bedMinor, true);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 104.5);
  assert.match(c.reason, /DUO ALTERNÉ/);
});

test('duo : relatif mineur/majeur (11A ↔ 11B) → compatible', () => {
  const c = evaluateDuetAlternatingCompatibility({ bpmA: 102, bpmB: 102, camelotA: '11A', camelotB: '11B' });
  assert.equal(c.relative, true);
  assert.equal(c.eligible, true);
});

test('duo : socle majeur (11B) → refusé (mineur exigé)', () => {
  assert.equal(
    evaluateDuetAlternatingCompatibility({ bpmA: 104, bpmB: 104, camelotA: '11B', camelotB: '11B' }).eligible,
    false
  );
});

test('duo : clés écartées (11A ↔ 12A) ou hors fenêtre (95 / 115 BPM) → refusé', () => {
  assert.equal(
    evaluateDuetAlternatingCompatibility({ bpmA: 104, bpmB: 104, camelotA: '11A', camelotB: '12A' }).eligible,
    false
  );
  assert.equal(
    evaluateDuetAlternatingCompatibility({ bpmA: 95, bpmB: 95, camelotA: '11A', camelotB: '11A' }).eligible,
    false
  );
  assert.equal(
    evaluateDuetAlternatingCompatibility({ bpmA: 115, bpmB: 115, camelotA: '11A', camelotB: '11A' }).eligible,
    false
  );
});

test('duo : écart 4 % exact accepté (100 → 104), 4,5 % refusé', () => {
  const ok = evaluateDuetAlternatingCompatibility({ bpmA: 100, bpmB: 104, camelotA: '11A', camelotB: '11A' });
  assert.ok(Math.abs(ok.tempoDeltaPct - 4) < 1e-9);
  assert.equal(ok.eligible, true);
  assert.equal(
    evaluateDuetAlternatingCompatibility({ bpmA: 100, bpmB: 104.5, camelotA: '11A', camelotB: '11A' }).eligible,
    false
  );
  assert.equal(DUET_ALTERNATING_RULE.tempoTolerancePct, 4);
});

test('duo : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluateDuetAlternatingCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, null);
  assert.equal(c.bedMinor, false);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
});

// ── 2. Routage : la branche duo passe AVANT le pont caméo (fenêtre plus étroite) ────────────────
test('duo : 104,5 BPM mineur, DEUX voix fortes → bilingual-duet-alternating-synthpop (creux 2 000 Hz)', () => {
  const r = resolveMashupSpecialty(meta(104.5, '11A', 0.55), meta(104.5, '11A', 0.62));
  assert.equal(r.specialty, 'bilingual-duet-alternating-synthpop');
  assert.equal(r.midNotchHz, 2000);
});

test('duo : une seule platine chantée → pas de duo (les règles vocales simples reprennent la main)', () => {
  const r = resolveMashupSpecialty(meta(104, '11A', 0.1, 'Ambient'), meta(104, '11A', 0.6, 'Dream-Pop'));
  assert.notEqual(r.specialty, 'bilingual-duet-alternating-synthpop');
});

test('duo : au-delà de 110 BPM, deux voix fortes → pont caméo (fenêtre 100–115) et non duo', () => {
  const r = resolveMashupSpecialty(meta(113, '11A', 0.55), meta(113, '11A', 0.62));
  assert.equal(r.specialty, 'vocal-cameo-midtempo', 'la fenêtre duo s’arrête à 110 BPM');
});

test('duo : socle majeur ou clés écartées → pas de spécialité duo', () => {
  assert.notEqual(resolveMashupSpecialty(meta(104, '11B', 0.55), meta(104, '11B', 0.62)).specialty, 'bilingual-duet-alternating-synthpop');
  assert.notEqual(resolveMashupSpecialty(meta(104, '11A', 0.55), meta(104, '12A', 0.62)).specialty, 'bilingual-duet-alternating-synthpop');
});

// ── 3. Plan mesuré (format compact 72 mesures) ───────────────────────────────────────────────────
const planAt = (bpm = 104.5, fdb = 0.5, dur = 900) =>
  computeDuetAlternatingPlan({ bpmMaster: bpm, bpmVocal: bpm * 0.99, bedFirstDownbeatSeconds: fdb, bedDurationSeconds: dur });

test('duo : jalons M9 / M13 / M65 et format compact de 72 mesures', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.ok(Math.abs(plan.firstVoiceSeconds - at(9)) < 1e-6, 'première prise de parole = M9 (Voix 1 de A)');
  assert.ok(Math.abs(plan.secondVoiceEntrySeconds - at(13)) < 1e-6, 'relais Voix 2 = M13');
  assert.ok(Math.abs(plan.epilogueSeconds - at(65)) < 1e-6, 'épilogue = M65');
  const last = plan.sections[plan.sections.length - 1];
  assert.equal(last.endBar, 72, 'format compact : 72 mesures');
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
});

test('duo : intro nappe filtrée 8 mes sans batterie, aucune voix', () => {
  const plan = planAt();
  const intro = plan.sections[0];
  assert.equal(intro.key, 'intro');
  assert.deepEqual([intro.startBar, intro.endBar], [1, 8]);
  assert.deepEqual(intro.bed, ['other']);
  assert.equal(intro.singer, 'none', 'personne ne chante pendant l’intro');
  assert.deepEqual(intro.filterA, { type: 'lpf', freqHz: 1300, rampBeats: 16 });
});

test('duo : les huit prises de parole alternent A/B sans jamais se superposer', () => {
  const plan = planAt();
  const sung = plan.sections.filter((s) => s.singer !== 'none');
  assert.deepEqual(
    sung.map((s) => [s.startBar, s.endBar, s.singer]),
    [
      [9, 12, 'A'],
      [13, 20, 'B'],
      [21, 28, 'A'],
      [29, 36, 'B'],
      [37, 40, 'A'],
      [41, 48, 'B'],
      [49, 56, 'A'],
      [57, 64, 'B'],
      [65, 72, 'A'], // épilogue nu : la Voix 1 conclut, batterie coupée
    ],
    'Couplet 1A (4) → Couplet 1B (8) → Refrain 1 (8) → Couplet 2A (8) → Couplet 2B (4) → Refrain 2 (8) → Refrain 3 (8) → Pont (8) → Épilogue (8)'
  );
  assert.equal(plan.alternates, true, 'le chanteur change à chaque frontière');
  // Aucune section ne porte deux voix : le champ `singer` est unique par section.
  for (const s of plan.sections) assert.ok(['A', 'B', 'none'].includes(s.singer));
});

test('duo : sections contiguës, socle complet sauf intro/épilogue, jamais deux voix', () => {
  const plan = planAt();
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
  }
  for (const s of plan.sections) {
    if (s.key === 'intro' || s.key === 'epilogue') assert.deepEqual(s.bed, ['other']);
    else assert.deepEqual(s.bed, ['drums', 'bass', 'other']);
  }
});

test('duo : refrains 1/2/3 duckés (creux sur A.other), couplets et pont non', () => {
  const plan = planAt();
  assert.equal(plan.duckWindows.length, 3, 'trois refrains denses');
  const ducked = plan.sections.filter((s) => s.duckOther).map((s) => [s.startBar, s.singer]);
  assert.deepEqual(ducked, [[21, 'A'], [41, 'B'], [49, 'A']]);
  for (const s of plan.sections.filter((x) => x.key === 'verse-a' || x.key === 'verse-b' || x.key === 'bridge-b')) {
    assert.equal(s.duckOther, false, `pas de creux sur ${s.label}`);
  }
});

test('duo : épilogue nu 8 mes (M65–M72) — A.other + Voix A, batterie coupée, LPF 1 100 Hz / 16 temps', () => {
  const plan = planAt();
  const epilogue = plan.sections[plan.sections.length - 1];
  assert.equal(epilogue.key, 'epilogue');
  assert.deepEqual([epilogue.startBar, epilogue.endBar], [65, 72]);
  assert.deepEqual(epilogue.bed, ['other'], 'batterie (et basse) coupées');
  assert.equal(epilogue.singer, 'A', 'la Voix 1 conclut');
  assert.deepEqual(epilogue.filterA, { type: 'lpf', freqHz: 1100, rampBeats: 16 });
  assert.ok((epilogue.filterA?.rampBeats ?? 0) <= 16, 'rampe dans le contrat de partition');
  assert.equal(plan.epilogueEndSeconds, epilogue.endSeconds);
});

test('duo : Vocal Pocket — HPF 120 Hz sur les DEUX voix, creux −3,5 dB @ 2 000 Hz (Q 1,2)', () => {
  const plan = planAt();
  assert.equal(plan.vocalHighpassHz, 120);
  assert.equal(plan.duckFreqHz, 2000);
  assert.equal(plan.duckGainDb, -3.5);
  assert.equal(plan.duckQ, 1.2);
  assert.equal(DUET_ALTERNATING_RULE.vocalActivityBothLower, 0.25, 'duo = deux activités vocales fortes');
  assert.ok(Math.abs(plan.vocalPlaybackRate - 1) <= 0.04 + 1e-9);
});

test('duo : repli garanti (jamais NaN) avec durée/BPM nuls et socle court', () => {
  const plan = computeDuetAlternatingPlan({ bpmMaster: 0, bpmVocal: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.firstVoiceSeconds,
    plan.secondVoiceEntrySeconds,
    plan.epilogueSeconds,
    plan.epilogueEndSeconds,
    plan.measureSeconds,
    plan.vocalPlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  const short = computeDuetAlternatingPlan({ bpmMaster: 104, bpmVocal: 104, bedDurationSeconds: 45 });
  assert.ok(short.epilogueEndSeconds >= short.epilogueSeconds);
  assert.ok(short.epilogueEndSeconds <= 45 + 1e-9);
});