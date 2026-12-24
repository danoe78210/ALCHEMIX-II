// ALC-402 : règle métier BREAKBEAT / TRIP-HOP × VOIX FUNK-SOUL RYTHMIQUE (92–102 BPM, mineur).
// Décisions PURES : compatibilité (mineur strict, 0 pas ou relatif, écart ≤ 4 %) → plan mesuré
// (96 mesures : intro 8 · cycles 24/20/12 · deux micro-breaks 4 · pont aéré 8 · climax 8 · outro 8).
// Lancement : node --import ./tests/loader.mjs --test tests/breakbeatFunk.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluateBreakbeatFunkCompatibility,
  computeBreakbeatFunkPlan,
  BREAKBEAT_FUNK_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

function meta(bpm: number, camelot: string | null, vocal = 0.5, genre = 'Breakbeat'): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: 0.3, bpm, camelotKey: camelot };
}

// ── 1. Compatibilité : mineur strict, 92–102 BPM, écart ≤ 4 % ────────────────────────────────────
test('breakbeat : même clé mineure (9A/9A) → compatible, socle mineur', () => {
  const c = evaluateBreakbeatFunkCompatibility({ bpmA: 97, bpmB: 99, camelotA: '9A', camelotB: '9A' });
  assert.equal(c.sameKey, true);
  assert.equal(c.bedMinor, true);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 97);
  assert.match(c.reason, /BREAKBEAT FUNK/);
});

test('breakbeat : relatif (9A ↔ 9B) → compatible', () => {
  const c = evaluateBreakbeatFunkCompatibility({ bpmA: 95, bpmB: 95, camelotA: '9A', camelotB: '9B' });
  assert.equal(c.relative, true);
  assert.equal(c.eligible, true);
});

test('breakbeat : socle majeur (9B) ou clés écartées (9A ↔ 10A) → refusé', () => {
  assert.equal(evaluateBreakbeatFunkCompatibility({ bpmA: 97, bpmB: 97, camelotA: '9B', camelotB: '9B' }).eligible, false);
  assert.equal(evaluateBreakbeatFunkCompatibility({ bpmA: 97, bpmB: 97, camelotA: '9A', camelotB: '10A' }).eligible, false);
});

test('breakbeat : fenêtre 92–102 BPM — 90 et 105 BPM refusés', () => {
  assert.equal(evaluateBreakbeatFunkCompatibility({ bpmA: 90, bpmB: 90, camelotA: '9A', camelotB: '9A' }).eligible, false);
  assert.equal(evaluateBreakbeatFunkCompatibility({ bpmA: 105, bpmB: 105, camelotA: '9A', camelotB: '9A' }).eligible, false);
});

test('breakbeat : écart 4 % exact accepté (92 → 95,68), 4,5 % refusé', () => {
  const ok = evaluateBreakbeatFunkCompatibility({ bpmA: 92, bpmB: 95.68, camelotA: '9A', camelotB: '9A' });
  assert.ok(Math.abs(ok.tempoDeltaPct - 4) < 1e-9);
  assert.equal(ok.eligible, true);
  assert.equal(
    evaluateBreakbeatFunkCompatibility({ bpmA: 92, bpmB: 95.7, camelotA: '9A', camelotB: '9A' }).eligible,
    false
  );
  assert.equal(BREAKBEAT_FUNK_RULE.tempoTolerancePct, 4);
});

test('breakbeat : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluateBreakbeatFunkCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, null);
  assert.equal(c.bedMinor, false);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
});

// ── 2. Routage et précédence avec l'ambient-drop ────────────────────────────────────────────────
test('breakbeat : 97 BPM mineur + voix B → breakbeat-french-funk-soul-groove (creux 1 900 Hz)', () => {
  const r = resolveMashupSpecialty(meta(97, '9A', 0.2), meta(97, '9A', 0.62, 'Funk-Soul'));
  assert.equal(r.specialty, 'breakbeat-french-funk-soul-groove');
  assert.equal(r.midNotchHz, 1900);
});

test('breakbeat : recouvrement 98–102 avec l’ambient-drop → la règle breakbeat prend la main', () => {
  const r = resolveMashupSpecialty(meta(100, '9A', 0.2, 'Breakbeat'), meta(100, '9A', 0.62, 'Funk-Soul'));
  assert.equal(r.specialty, 'breakbeat-french-funk-soul-groove');
  // …mais l'ambient-drop garde sa propre partition de référence (104,5 BPM).
  const ambient = resolveMashupSpecialty(meta(104.5, '8A', 0.2, 'Ambient'), meta(104.5, '8A', 0.62, 'Dream-Pop'));
  assert.equal(ambient.specialty, 'ambient-downtempo-dub-breaks');
});

test('breakbeat : socle majeur, clés écartées ou hors fenêtre → pas de spécialité breakbeat', () => {
  assert.notEqual(resolveMashupSpecialty(meta(97, '9B', 0.2), meta(97, '9B', 0.62)).specialty, 'breakbeat-french-funk-soul-groove');
  assert.notEqual(resolveMashupSpecialty(meta(97, '9A', 0.2), meta(97, '10A', 0.62)).specialty, 'breakbeat-french-funk-soul-groove');
  assert.notEqual(resolveMashupSpecialty(meta(90, '9A', 0.2), meta(90, '9A', 0.62)).specialty, 'breakbeat-french-funk-soul-groove');
});

// ── 3. Plan mesuré (96 mesures) ────────────────────────────────────────────────────────────────
const planAt = (bpm = 97, fdb = 0.5, dur = 1300) =>
  computeBreakbeatFunkPlan({ bpmMaster: bpm, bpmVocal: bpm * 0.98, bedFirstDownbeatSeconds: fdb, bedDurationSeconds: dur });

test('breakbeat : jalons M9 / M33 / M57 / M73 / M81 / M89 et format 96 mesures', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.ok(Math.abs(plan.vocalEntrySeconds - at(9)) < 1e-6, 'voix = M9');
  assert.ok(Math.abs(plan.microBreak1Seconds - at(33)) < 1e-6, 'micro-break 1 = M33');
  assert.ok(Math.abs(plan.microBreak2Seconds - at(57)) < 1e-6, 'micro-break 2 = M57');
  assert.ok(Math.abs(plan.bridgeSeconds - at(73)) < 1e-6, 'pont aéré = M73');
  assert.ok(Math.abs(plan.climaxSeconds - at(81)) < 1e-6, 'climax = M81');
  assert.ok(Math.abs(plan.outroStartSeconds - at(89)) < 1e-6, 'outro = M89');
  assert.equal(plan.sections[plan.sections.length - 1].endBar, 96);
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
});

test('breakbeat : trois cycles chantés 24 / 20 / 12 mes (M9–M32, M37–M56, M61–M72)', () => {
  const plan = planAt();
  const cycles = plan.sections.filter((x) => x.key === 'cycle');
  assert.deepEqual(cycles.map((c) => [c.startBar, c.endBar]), [[9, 32], [37, 56], [61, 72]]);
  for (const c of cycles) {
    assert.equal(c.vocals, true);
    assert.deepEqual(c.bed, ['drums', 'bass', 'other']);
    assert.equal(c.duckOther, true, 'couplets et refrains : Vocal Pocket Funk actif');
  }
});

test('breakbeat : DEUX micro-breaks percussifs secs de 4 mes, batterie + basse SANS voix', () => {
  const plan = planAt();
  const breaks = plan.sections.filter((x) => x.key === 'micro-break');
  assert.equal(breaks.length, 2);
  assert.deepEqual(breaks.map((b) => [b.startBar, b.endBar]), [[33, 36], [57, 60]]);
  for (const b of breaks) {
    assert.deepEqual(b.bed, ['drums', 'bass'], 'le socle perd `other` — micro-break sec');
    assert.equal(b.vocals, false);
    assert.equal(b.duckOther, false);
    assert.equal(b.endBar - b.startBar + 1, 4);
  }
});

test('breakbeat : pont aéré M73–M80 — batterie + other filtré HPF 220 Hz, SANS basse ni voix', () => {
  const plan = planAt();
  const bridge = plan.sections.find((x) => x.key === 'bridge')!;
  assert.deepEqual([bridge.startBar, bridge.endBar], [73, 80]);
  assert.deepEqual(bridge.bed, ['drums', 'other'], 'la basse disparaît du pont');
  assert.equal(bridge.vocals, false);
  assert.deepEqual(bridge.filterA, { type: 'hpf', freqHz: 220, rampBeats: 4 });
});

test('breakbeat : refrain final climax M81–M88 (socle complet + voix, filtre à plat)', () => {
  const plan = planAt();
  const climax = plan.sections.find((x) => x.key === 'climax')!;
  assert.deepEqual([climax.startBar, climax.endBar], [81, 88]);
  assert.deepEqual(climax.bed, ['drums', 'bass', 'other']);
  assert.equal(climax.vocals, true);
  assert.deepEqual(climax.filterA, { type: 'none', freqHz: 16000, rampBeats: 1 });
});

test('breakbeat : outro groove/piano 8 mes (M89–M96) LPF 1 400 Hz / rampe ≤ 16 temps', () => {
  const plan = planAt();
  const outro = plan.sections[plan.sections.length - 1];
  assert.equal(outro.key, 'outro');
  assert.deepEqual([outro.startBar, outro.endBar], [89, 96]);
  assert.equal(outro.vocals, false);
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 1400, rampBeats: 16 });
  assert.ok((outro.filterA?.rampBeats ?? 0) <= 16, 'rampe dans le contrat de partition');
  assert.equal(plan.outroEndSeconds, outro.endSeconds);
});

test('breakbeat : intro 8 mes sur socle complet, sans voix', () => {
  const plan = planAt();
  const intro = plan.sections[0];
  assert.equal(intro.key, 'intro');
  assert.deepEqual([intro.startBar, intro.endBar], [1, 8]);
  assert.deepEqual(intro.bed, ['drums', 'bass', 'other']);
  assert.equal(intro.vocals, false);
});

test('breakbeat : sections contiguës, creux aligné sur les trois cycles chantés + le climax', () => {
  const plan = planAt();
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
  }
  assert.equal(plan.duckWindows.length, 4, 'cycle 1, cycle 2, cycle 3, climax');
  const sung = plan.sections.filter((x) => x.vocals);
  plan.duckWindows.forEach((w, i) => {
    assert.equal(w.startSeconds, sung[i].startSeconds);
    assert.equal(w.endSeconds, sung[i].endSeconds);
  });
  for (const s of plan.sections.filter((x) => !x.vocals)) {
    assert.equal(s.duckOther, false, `pas de creux hors chant (${s.label})`);
  }
});

test('breakbeat : Vocal Pocket Funk — HPF 115 Hz, creux −3,0 dB @ 1 900 Hz (Q 1,2)', () => {
  const plan = planAt();
  assert.equal(plan.vocalHighpassHz, 115);
  assert.equal(plan.duckFreqHz, 1900);
  assert.equal(plan.duckGainDb, -3.0);
  assert.equal(plan.duckQ, 1.2);
  assert.ok(Math.abs(plan.vocalPlaybackRate - 1) <= 0.04 + 1e-9);
});

test('breakbeat : repli garanti (jamais NaN) avec durée/BPM nuls et socle court', () => {
  const plan = computeBreakbeatFunkPlan({ bpmMaster: 0, bpmVocal: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.vocalEntrySeconds,
    plan.microBreak1Seconds,
    plan.microBreak2Seconds,
    plan.bridgeSeconds,
    plan.climaxSeconds,
    plan.outroStartSeconds,
    plan.outroEndSeconds,
    plan.measureSeconds,
    plan.vocalPlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  const short = computeBreakbeatFunkPlan({ bpmMaster: 97, bpmVocal: 97, bedDurationSeconds: 45 });
  assert.ok(short.outroEndSeconds >= short.outroStartSeconds);
  assert.ok(short.outroEndSeconds <= 45 + 1e-9);
});