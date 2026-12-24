// ALC-401 : règle métier SOPHISTI-POP / SOUL 80s × SYNTH-POP DANCE RADIO GROOVE (114–120 BPM).
// Décisions PURES : compatibilité (même clé ou relatif majeur/mineur, écart ≤ 4 %) → plan mesuré
// (radio 104 mesures : intro 8 · débit chanté 40 · break unique 8 · cycle 2 24 · pont 8 · finale 16).
// Lancement : node --import ./tests/loader.mjs --test tests/sophistipopRadio.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluateSophistipopRadioCompatibility,
  computeSophistipopRadioPlan,
  SOPHISTIPOP_RADIO_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

function meta(bpm: number, camelot: string | null, vocal = 0.5, genre = 'Synth-Pop'): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: 0.3, bpm, camelotKey: camelot };
}

// ── 1. Compatibilité : même clé OU contraste relatif, 114–120 BPM, écart ≤ 4 % ───────────────────
test('sophisti : même clé (7A/7A) → compatible', () => {
  const c = evaluateSophistipopRadioCompatibility({ bpmA: 116.5, bpmB: 118, camelotA: '7A', camelotB: '7A' });
  assert.equal(c.sameKey, true);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 116.5);
  assert.match(c.reason, /SOPHISTI-POP RADIO/);
});

test('sophisti : contraste RELATIF majeur/mineur (7B/7A) → compatible, sans exigence de mode', () => {
  // Cas de la partition de référence : socle en majeur (A), voix mineure (B).
  const c = evaluateSophistipopRadioCompatibility({ bpmA: 116.5, bpmB: 116.5, camelotA: '7B', camelotB: '7A' });
  assert.equal(c.relative, true);
  assert.equal(c.sameKey, false);
  assert.equal(c.eligible, true);
  assert.match(c.reason, /contraste relatif/);
});

test('sophisti : clés écartées d’un pas (7A ↔ 8A) → refusé (0 quinte exigée)', () => {
  const c = evaluateSophistipopRadioCompatibility({ bpmA: 116, bpmB: 116, camelotA: '7A', camelotB: '8A' });
  assert.equal(c.camelotRing, 1);
  assert.equal(c.eligible, false);
});

test('sophisti : fenêtre 114–120 BPM — 112 et 124 BPM refusés', () => {
  assert.equal(evaluateSophistipopRadioCompatibility({ bpmA: 112, bpmB: 112, camelotA: '7A', camelotB: '7A' }).eligible, false);
  assert.equal(evaluateSophistipopRadioCompatibility({ bpmA: 124, bpmB: 124, camelotA: '7A', camelotB: '7A' }).eligible, false);
});

test('sophisti : écart 4 % exact accepté (114 → 118,56), 4,5 % refusé', () => {
  const ok = evaluateSophistipopRadioCompatibility({ bpmA: 114, bpmB: 118.56, camelotA: '7A', camelotB: '7A' });
  assert.ok(Math.abs(ok.tempoDeltaPct - 4) < 1e-9);
  assert.equal(ok.eligible, true);
  assert.equal(
    evaluateSophistipopRadioCompatibility({ bpmA: 114, bpmB: 118.57, camelotA: '7A', camelotB: '7A' }).eligible,
    false
  );
  assert.equal(SOPHISTIPOP_RADIO_RULE.tempoTolerancePct, 4);
});

test('sophisti : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluateSophistipopRadioCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, null);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
});

// ── 2. Routage de spécialité et précédence avec le deep-layering ────────────────────────────────
test('sophisti : partition de référence (7B socle majeur × 7A voix mineure, 116,5 BPM) → règle radio', () => {
  const r = resolveMashupSpecialty(meta(116.5, '7B', 0.2, 'Dance-Pop'), meta(116.5, '7A', 0.62, 'Soul'));
  assert.equal(r.specialty, 'sophistipop-synthpop80s-radio-groove');
  assert.equal(r.midNotchHz, 2050);
});

test('sophisti : socle MINEUR à 116–120 BPM même clé → deep-layering garde la main (précédence)', () => {
  // Le deep-layering (ALC-400) exige un socle mineur `*A` : dans ce recouvrement, il prime.
  const r = resolveMashupSpecialty(meta(118, '7A', 0.2, 'Deep House'), meta(118, '7A', 0.62, 'Vocalises'));
  assert.equal(r.specialty, 'deep-progressive-hypnotic-layering');
  // Même configuration hors fenêtre deep (114–116) : la règle radio s'applique.
  const radio = resolveMashupSpecialty(meta(115, '7A', 0.2, 'Synth-Pop'), meta(115, '7A', 0.62, 'Soul'));
  assert.equal(radio.specialty, 'sophistipop-synthpop80s-radio-groove');
});

test('sophisti : clés écartées, hors fenêtre ou sans voix B → pas de spécialité radio', () => {
  assert.notEqual(resolveMashupSpecialty(meta(116, '7A', 0.2), meta(116, '8A', 0.62)).specialty, 'sophistipop-synthpop80s-radio-groove');
  assert.notEqual(resolveMashupSpecialty(meta(110, '7A', 0.2), meta(110, '7A', 0.62)).specialty, 'sophistipop-synthpop80s-radio-groove');
  assert.notEqual(resolveMashupSpecialty(meta(116, '7A', 0.2), meta(116, '7A', 0.05)).specialty, 'sophistipop-synthpop80s-radio-groove');
});

// ── 3. Plan mesuré (radio, 104 mesures) ────────────────────────────────────────────────────────
const planAt = (bpm = 116.5, fdb = 0.5, dur = 1200) =>
  computeSophistipopRadioPlan({ bpmMaster: bpm, bpmVocal: bpm * 0.99, bedFirstDownbeatSeconds: fdb, bedDurationSeconds: dur });

test('sophisti : jalons M9 / M49 / M89 et format radio de 104 mesures', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.ok(Math.abs(plan.vocalEntrySeconds - at(9)) < 1e-6, 'entrée voix = M9');
  assert.ok(Math.abs(plan.breakSeconds - at(49)) < 1e-6, 'break unique = M49');
  assert.ok(Math.abs(plan.finaleSeconds - at(89)) < 1e-6, 'finale = M89');
  assert.equal(plan.sections[plan.sections.length - 1].endBar, 104, 'format radio : 104 mesures');
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
});

test('sophisti : intro courte 8 mes sans voix, socle déjà complet', () => {
  const plan = planAt();
  const intro = plan.sections[0];
  assert.equal(intro.key, 'intro');
  assert.deepEqual([intro.startBar, intro.endBar], [1, 8]);
  assert.deepEqual(intro.bed, ['drums', 'bass', 'other']);
  assert.equal(intro.vocals, false);
  assert.equal(intro.duckOther, false);
});

test('sophisti : Couplet 1 + pré-refrain + refrain 1 sur 40 mes (M9–M48), batterie jamais coupée', () => {
  const plan = planAt();
  const cycle1 = plan.sections.find((x) => x.key === 'cycle' && x.index === 1)!;
  assert.deepEqual([cycle1.startBar, cycle1.endBar], [9, 48]);
  assert.equal(cycle1.vocals, true);
  assert.deepEqual(cycle1.bed, ['drums', 'bass', 'other']);
  assert.equal(cycle1.duckOther, true, 'section chantée : Vocal Pocket actif');
});

test('sophisti : UN SEUL break synthé instrumental de 8 mes sans voix (M49–M56)', () => {
  const plan = planAt();
  const breaks = plan.sections.filter((x) => x.key === 'break');
  assert.equal(breaks.length, 1, 'un unique break, à mi-parcours');
  const brk = breaks[0];
  assert.deepEqual([brk.startBar, brk.endBar], [49, 56]);
  assert.equal(brk.vocals, false);
  assert.deepEqual(brk.bed, ['drums', 'bass', 'other'], 'le break ne retire AUCUN stem de socle');
  assert.equal(brk.duckOther, false, 'plus de creux : la voix se tait');
});

test('sophisti : Couplet 2 + refrain 2 (M57–M80) puis pont & relance (M81–M88)', () => {
  const plan = planAt();
  const cycle2 = plan.sections.find((x) => x.key === 'cycle' && x.index === 2)!;
  const bridge = plan.sections.find((x) => x.key === 'bridge')!;
  assert.deepEqual([cycle2.startBar, cycle2.endBar], [57, 80]);
  assert.deepEqual([bridge.startBar, bridge.endBar], [81, 88]);
  for (const s of [cycle2, bridge]) {
    assert.equal(s.vocals, true);
    assert.equal(s.duckOther, true);
  }
});

test('sophisti : double refrain final & sortie douce 16 mes (M89–M104) avec LPF 1 600 Hz / 16 temps', () => {
  const plan = planAt();
  const finale = plan.sections[plan.sections.length - 1];
  assert.equal(finale.key, 'finale');
  assert.deepEqual([finale.startBar, finale.endBar], [89, 104]);
  assert.equal(finale.vocals, true, 'la voix reste jusqu’à la sortie douce');
  assert.deepEqual(finale.filterA, { type: 'lpf', freqHz: 1600, rampBeats: 16 });
  assert.ok((finale.filterA?.rampBeats ?? 0) <= 16, 'rampe dans le contrat de partition');
  assert.equal(plan.finaleEndSeconds, finale.endSeconds);
});

test('sophisti : groove CONTINU — aucun retrait de stem du socle sur toute la partition', () => {
  const plan = planAt();
  for (const s of plan.sections) {
    assert.deepEqual(s.bed, ['drums', 'bass', 'other'], `M${s.startBar} : socle complet`);
  }
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
  }
});

test('sophisti : le creux suit exactement les sections chantées (4 fenêtres)', () => {
  const plan = planAt();
  assert.equal(plan.duckWindows.length, 4, 'cycle 1, cycle 2, pont, finale');
  const sung = plan.sections.filter((x) => x.vocals);
  assert.equal(sung.length, 4);
  plan.duckWindows.forEach((w, i) => {
    assert.equal(w.startSeconds, sung[i].startSeconds);
    assert.equal(w.endSeconds, sung[i].endSeconds);
  });
  assert.equal(plan.sections.find((x) => x.key === 'break')!.duckOther, false);
  assert.equal(plan.sections.find((x) => x.key === 'intro')!.duckOther, false);
});

test('sophisti : Vocal Pocket — HPF 115 Hz, creux modéré −3,0 dB @ 2 050 Hz (Q 1,2)', () => {
  const plan = planAt();
  assert.equal(plan.vocalHighpassHz, 115);
  assert.equal(plan.duckFreqHz, 2050);
  assert.equal(plan.duckGainDb, -3.0);
  assert.equal(plan.duckQ, 1.2);
  assert.ok(Math.abs(plan.vocalPlaybackRate - 1) <= 0.04 + 1e-9);
});

test('sophisti : repli garanti (jamais NaN) avec durée/BPM nuls et socle court', () => {
  const plan = computeSophistipopRadioPlan({ bpmMaster: 0, bpmVocal: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.vocalEntrySeconds,
    plan.breakSeconds,
    plan.finaleSeconds,
    plan.finaleEndSeconds,
    plan.measureSeconds,
    plan.vocalPlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  const short = computeSophistipopRadioPlan({ bpmMaster: 116, bpmVocal: 116, bedDurationSeconds: 45 });
  assert.ok(short.finaleEndSeconds >= short.finaleSeconds);
  assert.ok(short.finaleEndSeconds <= 45 + 1e-9);
});