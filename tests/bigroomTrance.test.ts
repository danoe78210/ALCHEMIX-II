// ALC-398 : règle métier BIG ROOM / ELECTRO × TRANCE BREAKDOWN THEME-SWAP (124–132 BPM, instrumental).
// Décisions PURES : compatibilité (mineur strict, 0 ou ±1 quinte, écart ≤ 7 %) → plan mesuré
// (intro 16 · breakdown 16 + drop 16 ×2 · outro 16) → routage de spécialité.
// Lancement : node --import ./tests/loader.mjs --test tests/bigroomTrance.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluateBigroomTranceCompatibility,
  computeBigroomTrancePlan,
  BIGROOM_TRANCE_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

// Partition instrumentale : aucune platine ne porte de voix (détection par `vocalActivityRatio`).
const bed = (bpm: number, camelot: string | null, vocal = 0.03, genre = 'Big Room'): MashupStemsMeta => ({
  genre,
  vocalActivityRatio: vocal,
  midCongestionScore: 0.3,
  bpm,
  camelotKey: camelot,
});

// ── 1. Compatibilité : mineur strict, 0 ou ±1 quinte, 124–132 BPM, écart ≤ 7 % ──────────────────
test('big room : même clé mineure (4A/4A) → compatible, socle mineur', () => {
  const c = evaluateBigroomTranceCompatibility({ bpmA: 128, bpmB: 130, camelotA: '4A', camelotB: '4A' });
  assert.equal(c.sameKey, true);
  assert.equal(c.bedMinor, true);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 128);
  assert.match(c.reason, /BIG ROOM × TRANCE/);
});

test('big room : relatif (4A ↔ 4B) → compatible ; quinte voisine (4A ↔ 5A) → compatible aussi', () => {
  assert.equal(
    evaluateBigroomTranceCompatibility({ bpmA: 126, bpmB: 126, camelotA: '4A', camelotB: '4B' }).eligible,
    true
  );
  const fifth = evaluateBigroomTranceCompatibility({ bpmA: 126, bpmB: 126, camelotA: '4A', camelotB: '5A' });
  assert.equal(fifth.camelotRing, 1);
  assert.equal(fifth.eligible, true, '±1 quinte toléré (règle élargie)');
});

test('big room : écart de 2 pas (4A ↔ 6A) → refusé, socle majeur (4B) → refusé', () => {
  assert.equal(
    evaluateBigroomTranceCompatibility({ bpmA: 128, bpmB: 128, camelotA: '4A', camelotB: '6A' }).eligible,
    false
  );
  assert.equal(
    evaluateBigroomTranceCompatibility({ bpmA: 128, bpmB: 128, camelotA: '4B', camelotB: '4B' }).eligible,
    false
  );
});

test('big room : fenêtre 124–132 BPM — 120 et 136 BPM refusés', () => {
  assert.equal(
    evaluateBigroomTranceCompatibility({ bpmA: 120, bpmB: 120, camelotA: '4A', camelotB: '4A' }).eligible,
    false
  );
  assert.equal(
    evaluateBigroomTranceCompatibility({ bpmA: 136, bpmB: 136, camelotA: '4A', camelotB: '4A' }).eligible,
    false
  );
});

test('big room : écart 7 % exact accepté (124 → 132,68 borné par la fenêtre) — 124 → 130,5 accepté, 131 refusé', () => {
  const ok = evaluateBigroomTranceCompatibility({ bpmA: 124, bpmB: 130.5, camelotA: '4A', camelotB: '4A' });
  assert.ok(ok.tempoDeltaPct <= 7 + 1e-9);
  assert.equal(ok.eligible, true);
  assert.equal(
    evaluateBigroomTranceCompatibility({ bpmA: 124, bpmB: 132.7, camelotA: '4A', camelotB: '4A' }).eligible,
    false,
    'hors fenêtre (> 132 BPM)'
  );
  assert.equal(BIGROOM_TRANCE_RULE.tempoTolerancePct, 7, 'tolérance élargie à 7 %');
});

test('big room : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluateBigroomTranceCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, null);
  assert.equal(c.bedMinor, false);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
});

// ── 2. Routage de spécialité (instrumental : B sans voix) ───────────────────────────────────────
test('big room : 128 BPM mineur, deux platines SANS voix → bigroom-trance-breakdown-theme-swap (creux 1 800 Hz)', () => {
  const r = resolveMashupSpecialty(bed(128, '4A'), bed(128, '4A', 0.03, 'Dream Trance'));
  assert.equal(r.specialty, 'bigroom-trance-breakdown-theme-swap');
  assert.equal(r.midNotchHz, 1800);
});

test('big room : socle majeur, 2 pas d’écart ou hors fenêtre → pas de spécialité big room', () => {
  assert.notEqual(resolveMashupSpecialty(bed(128, '4B'), bed(128, '4B')).specialty, 'bigroom-trance-breakdown-theme-swap');
  assert.notEqual(resolveMashupSpecialty(bed(128, '4A'), bed(128, '6A')).specialty, 'bigroom-trance-breakdown-theme-swap');
  assert.notEqual(resolveMashupSpecialty(bed(118, '4A'), bed(118, '4A')).specialty, 'bigroom-trance-breakdown-theme-swap');
});

test('big room : une voix présente côté B → les règles vocales gardent la main (jamais cette règle)', () => {
  const r = resolveMashupSpecialty(bed(128, '4A'), { ...bed(128, '4A'), vocalActivityRatio: 0.6 });
  assert.notEqual(r.specialty, 'bigroom-trance-breakdown-theme-swap');
});

// ── 3. Plan mesuré ──────────────────────────────────────────────────────────────────────────────
const planAt = (bpm = 128, fdb = 0.5, dur = 1100) =>
  computeBigroomTrancePlan({ bpmMaster: bpm, bpmTheme: bpm * 0.99, bedFirstDownbeatSeconds: fdb, bedDurationSeconds: dur });

test('big room : jalons M17 / M33 / M65 / M81 ancrés sur le downbeat du socle', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.ok(Math.abs(plan.themeEntrySeconds - at(17)) < 1e-6, 'thème = M17');
  assert.ok(Math.abs(plan.drop1Seconds - at(33)) < 1e-6, 'drop 1 = M33');
  assert.ok(Math.abs(plan.drop2Seconds - at(65)) < 1e-6, 'drop 2 = M65');
  assert.ok(Math.abs(plan.outroStartSeconds - at(81)) < 1e-6, 'outro = M81');
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.themeDeck, 'B');
});

test('big room : intro club 16 mes sur A, plein pot, sans thème (M1–M16)', () => {
  const plan = planAt();
  const intro = plan.sections[0];
  assert.equal(intro.key, 'intro');
  assert.deepEqual([intro.startBar, intro.endBar], [1, 16]);
  assert.deepEqual(intro.bed, ['drums', 'bass', 'other']);
  assert.equal(intro.theme, false);
  assert.equal(intro.duckOther, false);
});

test('big room : breakdown 1 (M17–M32) coupe A.drums/A.bass, injecte B.other avec LPF ≤ 16 temps', () => {
  const plan = planAt();
  const bd1 = plan.sections[1];
  assert.equal(bd1.key, 'breakdown');
  assert.deepEqual([bd1.startBar, bd1.endBar], [17, 32]);
  assert.deepEqual(bd1.bed, ['other'], 'batterie et basse du socle coupées');
  assert.equal(bd1.theme, true, 'thème B.other injecté');
  assert.deepEqual(bd1.filterA, { type: 'lpf', freqHz: 1200, rampBeats: 16 });
  assert.ok((bd1.filterA?.rampBeats ?? 0) <= 16, 'rampe dans le contrat de partition');
});

test('big room : drop 1 (M33–M48) coupe net B.other et rend le filtre à plat', () => {
  const plan = planAt();
  const drop1 = plan.sections[2];
  assert.equal(drop1.key, 'drop');
  assert.deepEqual([drop1.startBar, drop1.endBar], [33, 48]);
  assert.deepEqual(drop1.bed, ['drums', 'bass', 'other'], 'A frappe seul à pleine puissance');
  assert.equal(drop1.theme, false, 'thème coupé net');
  assert.deepEqual(drop1.filterA, { type: 'none', freqHz: 16000, rampBeats: 1 });
});

test('big room : breakdown 2 (M49–M64) puis drop 2 climax (M65–M80) — même schéma', () => {
  const plan = planAt();
  const bd2 = plan.sections[3];
  const drop2 = plan.sections[4];
  assert.deepEqual([bd2.startBar, bd2.endBar], [49, 64]);
  assert.deepEqual(bd2.bed, ['other']);
  assert.equal(bd2.theme, true);
  assert.deepEqual([drop2.startBar, drop2.endBar], [65, 80]);
  assert.deepEqual(drop2.bed, ['drums', 'bass', 'other']);
  assert.equal(drop2.theme, false);
});

test('big room : outro club 16 mes sur A (M81–M96), sans thème', () => {
  const plan = planAt();
  const outro = plan.sections[plan.sections.length - 1];
  assert.equal(outro.key, 'outro');
  assert.deepEqual([outro.startBar, outro.endBar], [81, 96]);
  assert.deepEqual(outro.bed, ['drums', 'bass', 'other']);
  assert.equal(outro.theme, false);
  assert.equal(plan.outroEndSeconds, outro.endSeconds);
});

test('big room : sections contiguës de 16 mesures, thème actif seulement dans les breakdowns', () => {
  const plan = planAt();
  assert.equal(plan.sections.length, 6);
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
  }
  for (const s of plan.sections) assert.equal(s.endBar - s.startBar + 1, 16, 'blocs de 16 mesures');
  const themed = plan.sections.filter((s) => s.theme).map((s) => [s.startBar, s.endBar]);
  assert.deepEqual(themed, [[17, 32], [49, 64]]);
  assert.equal(plan.themeWindows.length, 2);
  assert.equal(plan.duckWindows.length, 2, 'creux sur A.other pendant que le thème est actif');
  plan.duckWindows.forEach((w, i) => {
    assert.equal(w.startSeconds, plan.themeWindows[i].startSeconds);
    assert.equal(w.endSeconds, plan.themeWindows[i].endSeconds);
  });
});

test('big room : égalisation — thème HPF 140 Hz, creux −3,0 dB @ 1 800 Hz (Q 1,2)', () => {
  const plan = planAt();
  assert.equal(plan.themeHighpassHz, 140);
  assert.equal(plan.duckFreqHz, 1800);
  assert.equal(plan.duckGainDb, -3.0);
  assert.equal(plan.duckQ, 1.2);
  assert.ok(Math.abs(plan.themePlaybackRate - 1) <= 0.07 + 1e-9, '≤ 7 % de pliage');
});

test('big room : repli garanti (jamais NaN) avec durée/BPM nuls et socle court', () => {
  const plan = computeBigroomTrancePlan({ bpmMaster: 0, bpmTheme: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.themeEntrySeconds,
    plan.drop1Seconds,
    plan.drop2Seconds,
    plan.outroStartSeconds,
    plan.outroEndSeconds,
    plan.measureSeconds,
    plan.themePlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  const short = computeBigroomTrancePlan({ bpmMaster: 128, bpmTheme: 128, bedDurationSeconds: 40 });
  assert.ok(short.outroEndSeconds >= short.outroStartSeconds);
  assert.ok(short.outroEndSeconds <= 40 + 1e-9);
});