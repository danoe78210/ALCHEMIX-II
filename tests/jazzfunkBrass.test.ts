// ALC-395 : règle métier JAZZ-FUNK CUIVRÉ × POP-ROCK 80s (100–108 BPM, mode majeur).
// Décisions PURES : compatibilité (harmonie majeure stricte + tempo) → plan mesuré (intro 4+4 ·
// deux cycles 16 · deux interludes cuivres 8 sans voix · climax 24 M57–M80 · outro 16 M81–M96).
// Lancement : node --import ./tests/loader.mjs --test tests/jazzfunkBrass.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluateJazzfunkBrassCompatibility,
  computeJazzfunkBrassPlan,
  JAZZFUNK_BRASS_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

function meta(bpm: number, camelot: string | null, vocal = 0.5, genre = 'Jazz-Funk'): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: 0.3, bpm, camelotKey: camelot };
}

// ── 1. Compatibilité : harmonie MAJEURE stricte + 100–108 BPM, écart ≤ 4 % ────────────────────
test('jazz-funk : même clé majeure (1B/1B) → compatible, socle majeur', () => {
  const c = evaluateJazzfunkBrassCompatibility({ bpmA: 103.5, bpmB: 105, camelotA: '1B', camelotB: '1B' });
  assert.equal(c.sameKey, true);
  assert.equal(c.bedMajor, true);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 103.5);
  assert.match(c.reason, /JAZZ-FUNK CUIVRÉ/);
});

test('jazz-funk : relatif majeur/mineur (1B ↔ 1A) → compatible', () => {
  const c = evaluateJazzfunkBrassCompatibility({ bpmA: 102, bpmB: 102, camelotA: '1B', camelotB: '1A' });
  assert.equal(c.relative, true);
  assert.equal(c.bedMajor, true);
  assert.equal(c.eligible, true);
});

test('jazz-funk : socle MINEUR (1A) → refusé par l’exigence de mode majeur', () => {
  const c = evaluateJazzfunkBrassCompatibility({ bpmA: 103, bpmB: 103, camelotA: '1A', camelotB: '1A' });
  assert.equal(c.bedMajor, false);
  assert.equal(c.sameKey, true);
  assert.equal(c.eligible, false);
});

test('jazz-funk : clés écartées (1B ↔ 2B) ou hors fenêtre (95 / 112 BPM) → refusé', () => {
  assert.equal(
    evaluateJazzfunkBrassCompatibility({ bpmA: 103, bpmB: 103, camelotA: '1B', camelotB: '2B' }).eligible,
    false
  );
  assert.equal(
    evaluateJazzfunkBrassCompatibility({ bpmA: 95, bpmB: 95, camelotA: '1B', camelotB: '1B' }).eligible,
    false
  );
  assert.equal(
    evaluateJazzfunkBrassCompatibility({ bpmA: 112, bpmB: 112, camelotA: '1B', camelotB: '1B' }).eligible,
    false
  );
});

test('jazz-funk : écart de tempo 4 % exact accepté (100 → 104), 4,5 % refusé', () => {
  const ok = evaluateJazzfunkBrassCompatibility({ bpmA: 100, bpmB: 104, camelotA: '1B', camelotB: '1B' });
  assert.ok(Math.abs(ok.tempoDeltaPct - 4) < 1e-9);
  assert.equal(ok.eligible, true);
  assert.equal(
    evaluateJazzfunkBrassCompatibility({ bpmA: 100, bpmB: 104.5, camelotA: '1B', camelotB: '1B' }).eligible,
    false
  );
});

test('jazz-funk : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluateJazzfunkBrassCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, null);
  assert.equal(c.bedMajor, false);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
});

// ── 2. Routage de spécialité ────────────────────────────────────────────────────────────────
test('jazz-funk : 103,5 BPM majeur + voix B → spécialité jazzfunk-brass-pop-groove (creux 2 200 Hz)', () => {
  const r = resolveMashupSpecialty(meta(103.5, '1B', 0.2), meta(103.5, '1B', 0.6, 'Pop-Rock'));
  assert.equal(r.specialty, 'jazzfunk-brass-pop-groove');
  assert.equal(r.midNotchHz, 2200);
});

test('jazz-funk : socle mineur ou clés écartées → pas de spécialité jazz-funk', () => {
  assert.notEqual(resolveMashupSpecialty(meta(103, '1A', 0.2), meta(103, '1A', 0.6)).specialty, 'jazzfunk-brass-pop-groove');
  assert.notEqual(resolveMashupSpecialty(meta(103, '1B', 0.2), meta(103, '2B', 0.6)).specialty, 'jazzfunk-brass-pop-groove');
});

test('jazz-funk : deux platines chantées même clé → priorité au duo/caméo vocal', () => {
  // ALC-403 : à 104 BPM sur socle MAJEUR avec deux titres chantés, c'est désormais la passation finale
  // wall-of-sound (102–112 ⊂ 100–115, avec contrainte de mode en plus) qui prend la main — même
  // doctrine de précédence que le duo alterné ALC-399. Le pont caméo conserve les cas hors de sa portée.
  const r = resolveMashupSpecialty(meta(104, '1B', 0.6), meta(104, '1B', 0.6));
  assert.equal(r.specialty, 'softrock80s-wallofsound-finale-handover');
  // Hors de la fenêtre wall-of-sound (102–112) mais dans celle du caméo (100–115) → caméo prioritaire.
  const cameo = resolveMashupSpecialty(meta(113, '1B', 0.6), meta(113, '1B', 0.6));
  assert.equal(cameo.specialty, 'vocal-cameo-midtempo');
});

// ── 3. Plan mesuré ──────────────────────────────────────────────────────────────────────────
const planAt = (bpm = 103.5, fdb = 0.5, dur = 900) =>
  computeJazzfunkBrassPlan({ bpmMaster: bpm, bpmVocal: bpm * 0.99, bedFirstDownbeatSeconds: fdb, bedDurationSeconds: dur });

test('jazz-funk : jalons M9 / M57 / M81 ancrés sur le downbeat du socle', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.equal(plan.sections[0].startBar, 1);
  assert.ok(Math.abs(plan.vocalEntrySeconds - at(9)) < 1e-6, 'entrée voix = M9');
  assert.ok(Math.abs(plan.climaxSeconds - at(57)) < 1e-6, 'climax = M57');
  assert.ok(Math.abs(plan.outroStartSeconds - at(81)) < 1e-6, 'outro = M81');
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
});

test('jazz-funk : intro de groove progressif — percussive 4 mes puis Rhodes/cuivres 4 mes', () => {
  const plan = planAt();
  const [perc, groove] = plan.sections;
  assert.equal(perc.key, 'intro-percussive');
  assert.equal(perc.endBar - perc.startBar + 1, 4);
  assert.deepEqual(perc.bed, ['drums', 'bass'], 'intro percussive sans other');
  assert.equal(perc.vocals, 'none');
  assert.equal(groove.key, 'intro-groove');
  assert.equal(groove.startBar, 5);
  assert.equal(groove.endBar, 8);
  assert.deepEqual(groove.bed, ['drums', 'bass', 'other']);
});

test('jazz-funk : deux cycles couplet/refrain de 16 mes chantés (M9–M24, M33–M48)', () => {
  const plan = planAt();
  const cycles = plan.sections.filter((x) => x.key === 'cycle');
  assert.equal(cycles.length, 2);
  assert.deepEqual(cycles.map((c) => [c.startBar, c.endBar]), [[9, 24], [33, 48]]);
  for (const c of cycles) {
    assert.equal(c.vocals, 'B');
    assert.deepEqual(c.bed, ['drums', 'bass', 'other']);
  }
});

test('jazz-funk : interludes cuivres/flûte purs de 8 mes SANS VOIX (M25–M32, M49–M56)', () => {
  const plan = planAt();
  const interludes = plan.sections.filter((x) => x.key === 'interlude');
  assert.equal(interludes.length, 2);
  assert.deepEqual(interludes.map((i) => [i.startBar, i.endBar]), [[25, 32], [49, 56]]);
  for (const i of interludes) {
    assert.equal(i.vocals, 'none', 'interlude sans voix');
    assert.deepEqual(i.bed, ['drums', 'bass', 'other'], 'cuivres/flûte = other ouvert');
  }
  assert.match(interludes[0].label, /Interlude 1/);
  assert.match(interludes[1].label, /Interlude 2/);
});

test('jazz-funk : Couplet 3 + double refrain climax de 24 mes (M57–M80)', () => {
  const plan = planAt();
  const climax = plan.sections.find((x) => x.key === 'climax')!;
  assert.equal(climax.startBar, 57);
  assert.equal(climax.endBar, 80);
  assert.equal(climax.vocals, 'B');
  assert.equal(climax.endBar - climax.startBar + 1, 24);
});

test('jazz-funk : outro jam cuivrée de 16 mes max (M81–M96) filtrée LPF 1 400 Hz / rampe ≤ 16', () => {
  const plan = planAt();
  const outro = plan.sections[plan.sections.length - 1];
  assert.equal(outro.key, 'outro');
  assert.equal(outro.startBar, 81);
  assert.equal(outro.endBar, 96);
  assert.ok(outro.endBar - outro.startBar + 1 <= JAZZFUNK_BRASS_RULE.outroBars);
  assert.equal(outro.vocals, 'none');
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 1400, rampBeats: 16 });
  assert.ok((outro.filterA?.rampBeats ?? 0) <= 16, 'rampe dans le contrat de partition (0,25..16)');
});

test('jazz-funk : sections contiguës, voix B seule, ducking sur les trois sections chantées', () => {
  const plan = planAt();
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
  }
  for (const x of plan.sections) assert.ok(['B', 'none'].includes(x.vocals));
  assert.equal(plan.duckWindows.length, 3, 'deux cycles + climax duckés');
  const sung = plan.sections.filter((x) => x.vocals === 'B');
  plan.duckWindows.forEach((w, i) => {
    assert.ok(Math.abs(w.startSeconds - sung[i].startSeconds) < 1e-6);
    assert.ok(Math.abs(w.endSeconds - sung[i].endSeconds) < 1e-6);
  });
});

test('jazz-funk : Vocal Pocket Cuivres = HPF 120 Hz, creux −3,5 dB @ 2 200 Hz (Q 1,3)', () => {
  const plan = planAt();
  assert.equal(plan.vocalHighpassHz, 120);
  assert.equal(plan.duckFreqHz, 2200);
  assert.equal(plan.duckGainDb, -3.5);
  assert.equal(plan.duckQ, 1.3);
  assert.ok(Math.abs(plan.vocalPlaybackRate - 1) <= 0.04 + 1e-9);
});

test('jazz-funk : repli garanti (jamais NaN) avec durée/BPM nuls et socle court', () => {
  const plan = computeJazzfunkBrassPlan({ bpmMaster: 0, bpmVocal: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.vocalEntrySeconds,
    plan.climaxSeconds,
    plan.outroStartSeconds,
    plan.outroEndSeconds,
    plan.measureSeconds,
    plan.vocalPlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  const short = computeJazzfunkBrassPlan({ bpmMaster: 104, bpmVocal: 104, bedDurationSeconds: 40 });
  assert.ok(short.outroEndSeconds >= short.outroStartSeconds);
  assert.ok(short.outroEndSeconds <= 40 + 1e-9);
});