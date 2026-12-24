// ALC-393 : règle métier GENRE-FLIP MID-TEMPO × PONT CAMÉO VOCAL (100–115 BPM).
// Décisions PURES : compatibilité (clé + tempo) → plan mesuré (intro 8 · 2 cycles 16/8 ·
// transition 8 · pont A 16 · double refrain 16 · outro 8–10) → routage de spécialité.
// Lancement : node --import ./tests/loader.mjs --test tests/vocalCameo.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluateVocalCameoCompatibility,
  computeVocalCameoPlan,
  VOCAL_CAMEO_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

function meta(bpm: number, camelot: string | null, genre = 'Pop', vocal = 0.5): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: 0.3, bpm, camelotKey: camelot };
}

// ── 1. Compatibilité : même clé (0 pas) ou relative, tempo 100–115 BPM, écart ≤ 4 % ──────────
test('caméo : même clé Camelot → compatible', () => {
  const c = evaluateVocalCameoCompatibility({ bpmA: 110, bpmB: 112, camelotA: '8A', camelotB: '8A' });
  assert.equal(c.sameKey, true);
  assert.equal(c.relative, false);
  assert.equal(c.camelotRing, 0);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 110);
  assert.match(c.reason, /PONT CAMÉO VOCAL/);
});

test('caméo : clé relative (8A ↔ 8B) → compatible', () => {
  const c = evaluateVocalCameoCompatibility({ bpmA: 104, bpmB: 104, camelotA: '8A', camelotB: '8B' });
  assert.equal(c.relative, true);
  assert.equal(c.sameKey, false);
  assert.equal(c.eligible, true);
});

test('caméo : clé non relative (8A ↔ 9A) → non compatible', () => {
  const c = evaluateVocalCameoCompatibility({ bpmA: 110, bpmB: 110, camelotA: '8A', camelotB: '9A' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, 1);
});

test('caméo : écart de tempo > 4 % → non compatible (110 → 116)', () => {
  const c = evaluateVocalCameoCompatibility({ bpmA: 110, bpmB: 116, camelotA: '8A', camelotB: '8A' });
  assert.ok(c.tempoDeltaPct > VOCAL_CAMEO_RULE.tempoTolerancePct);
  assert.equal(c.eligible, false);
});

test('caméo : écart 4 % EXACT accepté (110 → 114,4) et hors fenêtre refusé (95 / 118)', () => {
  const edge = evaluateVocalCameoCompatibility({ bpmA: 110, bpmB: 114.4, camelotA: '8A', camelotB: '8A' });
  assert.equal(edge.eligible, true);
  assert.equal(
    evaluateVocalCameoCompatibility({ bpmA: 95, bpmB: 95, camelotA: '8A', camelotB: '8A' }).eligible,
    false
  );
  assert.equal(
    evaluateVocalCameoCompatibility({ bpmA: 118, bpmB: 118, camelotA: '8A', camelotB: '8A' }).eligible,
    false
  );
});

test('caméo : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluateVocalCameoCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
  assert.equal(c.camelotRing, null);
  assert.ok(typeof c.reason === 'string' && c.reason.length > 0);
});

// ── 2. Routage de spécialité ────────────────────────────────────────────────────────────────
test('caméo : 113 BPM même clé, deux platines chantées → vocal-cameo-midtempo (creux 1 850 Hz)', () => {
  // ALC-399 : la fenêtre « duo alterné » (100–110 BPM, mineur) prime désormais dans le recouvrement ;
  // le caméo reste atteignable au-delà (110–115 BPM) — vérifié ici à 113 BPM.
  const r = resolveMashupSpecialty(meta(113, '8A'), meta(113, '8A'));
  assert.equal(r.specialty, 'vocal-cameo-midtempo');
  assert.equal(r.midNotchHz, 1850);
});

test('caméo : clés incompatibles → pas de spécialité caméo (standard)', () => {
  const r = resolveMashupSpecialty(meta(110, '8A', 'Pop'), meta(110, '9A', 'Pop'));
  assert.equal(r.specialty, 'standard');
});

test('caméo : hors fenêtre 100–115 BPM → pas de spécialité caméo', () => {
  const r = resolveMashupSpecialty(meta(90, '8A'), meta(90, '8A'));
  assert.notEqual(r.specialty, 'vocal-cameo-midtempo');
});

test('caméo : une platine instrumentale (vocals < 25 %) → pas de spécialité caméo', () => {
  const r = resolveMashupSpecialty(meta(110, '8A', 'Pop', 0.5), meta(110, '8A', 'Pop', 0.05));
  assert.notEqual(r.specialty, 'vocal-cameo-midtempo');
});

// ── 3. Plan mesuré : dramaturgie et zéro chevauchement vocal ────────────────────────────────
function planAt(bpm = 110, fdb = 0.5, dur = 600) {
  return computeVocalCameoPlan({
    bpmMaster: bpm,
    bpmVocal: bpm * 0.98,
    bedFirstDownbeatSeconds: fdb,
    bedDurationSeconds: dur,
  });
}

test('caméo : jalons M9 / M57 / M65 / M81 / M97 ancrés sur le downbeat du socle', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.ok(Math.abs(plan.vocalEntrySeconds - at(9)) < 1e-6, 'entrée B.vocals = M9');
  assert.ok(Math.abs(plan.transitionSeconds - at(57)) < 1e-6, 'transition = M57');
  assert.ok(Math.abs(plan.bridgeSeconds - at(65)) < 1e-6, 'pont A.vocals = M65');
  assert.ok(Math.abs(plan.climaxResumeSeconds - at(81)) < 1e-6, 'climax B.vocals = M81');
  assert.ok(Math.abs(plan.outroStartSeconds - at(97)) < 1e-6, 'outro = M97');
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
});

test('caméo : deux cycles couplet 16 / refrain 8 (M9–M56) et pont 16 mesures (M65–M80)', () => {
  const plan = planAt();
  const verses = plan.sections.filter((s) => s.key === 'verse');
  const choruses = plan.sections.filter((s) => s.key === 'chorus');
  assert.equal(verses.length, 2);
  assert.equal(choruses.length, 2);
  for (const v of verses) assert.equal(v.endBar - v.startBar + 1, 16);
  for (const c of choruses) assert.equal(c.endBar - c.startBar + 1, 8);
  assert.equal(verses[0].startBar, 9);
  assert.equal(choruses[1].endBar, 56);
  const bridge = plan.sections.find((s) => s.key === 'bridge')!;
  assert.equal(bridge.startBar, 65);
  assert.equal(bridge.endBar, 80);
  const climax = plan.sections.find((s) => s.key === 'climax')!;
  assert.equal(climax.startBar, 81);
  assert.equal(climax.endBar, 96);
  const outro = plan.sections.find((s) => s.key === 'outro')!;
  assert.equal(outro.startBar, 97);
  assert.ok(outro.endBar - outro.startBar + 1 >= 8);
  assert.ok(outro.endBar - outro.startBar + 1 <= 10);
});

test('caméo : une SEULE platine chante par section, pont A sans B.vocals (zéro chevauchement)', () => {
  const plan = planAt();
  for (const s of plan.sections) {
    assert.ok(['A', 'B', 'none'].includes(s.vocals));
    // Sections contiguës : la fin d'une section vaut le début de la suivante (aucun recouvrement).
  }
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
    assert.ok(plan.sections[i].startSeconds >= plan.sections[i - 1].endSeconds - 1e-9);
  }
  const bridge = plan.sections.find((s) => s.key === 'bridge')!;
  assert.equal(bridge.vocals, 'A');
  const beforeBridge = plan.sections[plan.sections.indexOf(bridge) - 1];
  const afterBridge = plan.sections[plan.sections.indexOf(bridge) + 1];
  // La transition M57–M64 reste chantée par B (demi-couplet) : la voix A ne prend le relais qu'à M65.
  assert.equal(beforeBridge.vocals, 'B');
  assert.equal(afterBridge.vocals, 'B');
  assert.equal(plan.sections.find((s) => s.key === 'intro')!.vocals, 'none');
  assert.equal(plan.sections.find((s) => s.key === 'transition')!.vocals, 'B');
  assert.equal(plan.sections.find((s) => s.key === 'outro')!.vocals, 'none');
});

test('caméo : le pont éclaircit le socle A (HPF 260 Hz / 2 temps) et le climax le rend à plat', () => {
  const plan = planAt();
  assert.deepEqual(plan.bridgeBedFilter, { type: 'hpf', freqHz: 260, rampBeats: 2 });
  assert.deepEqual(plan.climaxBedFilter, { type: 'none', freqHz: 16000, rampBeats: 1 });
});

test('caméo : ducking de A.other seulement sur les refrains (M25–M32, M49–M56, M81–M96)', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number, bars: number) => [0.5 + (bar - 1) * m, 0.5 + (bar - 1 + bars) * m];
  assert.equal(plan.duckWindows.length, 3);
  const expected = [at(25, 8), at(49, 8), at(81, 16)];
  plan.duckWindows.forEach((w, i) => {
    assert.ok(Math.abs(w.startSeconds - expected[i][0]) < 1e-6);
    assert.ok(Math.abs(w.endSeconds - expected[i][1]) < 1e-6);
  });
});

test('caméo : Vocal Pocket = HP 115 Hz, ducking -3,5 dB @ 1 850 Hz (Q 1.2), voix ≤ 4 %', () => {
  const plan = planAt();
  assert.equal(plan.vocalHighpassHz, 115);
  assert.equal(plan.duckFreqHz, 1850);
  assert.equal(plan.duckGainDb, -3.5);
  assert.equal(plan.duckQ, 1.2);
  assert.ok(Math.abs(plan.vocalPlaybackRate - 1) <= 0.04 + 1e-9);
  assert.equal(plan.vocalPitchRatio, 1);
});

test('caméo : repli garanti (jamais NaN) avec durée/BPM nuls et socle court', () => {
  const plan = computeVocalCameoPlan({ bpmMaster: 0, bpmVocal: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.vocalEntrySeconds,
    plan.transitionSeconds,
    plan.bridgeSeconds,
    plan.climaxResumeSeconds,
    plan.outroStartSeconds,
    plan.outroEndSeconds,
    plan.measureSeconds,
    plan.vocalPlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  // Socle plus court que la dramaturgie : tout est borné à sa durée, sans inversion.
  const short = computeVocalCameoPlan({ bpmMaster: 110, bpmVocal: 110, bedDurationSeconds: 40 });
  assert.ok(short.outroEndSeconds >= short.outroStartSeconds);
  assert.ok(short.outroEndSeconds <= 40 + 1e-9);
});