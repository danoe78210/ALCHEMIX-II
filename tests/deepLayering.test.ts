// ALC-400 : règle métier DEEP / PROGRESSIVE HOUSE HYPNOTIQUE × VOCALISES ÉTHÉRÉES (116–124 BPM).
// Décisions PURES : compatibilité (mineur strict, 0 ou ±1 quinte, écart ≤ 4 %) → plan mesuré
// (slow-burn 96 mesures : intro 8 · groove 16+16 · climax vocal 32 · descente 16 · outro 8).
// Lancement : node --import ./tests/loader.mjs --test tests/deepLayering.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluateDeepLayeringCompatibility,
  computeDeepLayeringPlan,
  DEEP_LAYERING_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

function meta(bpm: number, camelot: string | null, vocal = 0.5, genre = 'Deep House'): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: 0.3, bpm, camelotKey: camelot };
}

// ── 1. Compatibilité : mineur strict, 0 ou ±1 quinte, 116–124 BPM, écart ≤ 4 % ──────────────────
test('deep : même clé mineure (7A/7A) → compatible, socle mineur', () => {
  const c = evaluateDeepLayeringCompatibility({ bpmA: 120, bpmB: 122, camelotA: '7A', camelotB: '7A' });
  assert.equal(c.sameKey, true);
  assert.equal(c.bedMinor, true);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 120);
  assert.match(c.reason, /DEEP LAYERING/);
});

test('deep : relatif (7A ↔ 7B) compatible ; quinte voisine (7A ↔ 8A) compatible (intervalle élargi)', () => {
  assert.equal(evaluateDeepLayeringCompatibility({ bpmA: 118, bpmB: 118, camelotA: '7A', camelotB: '7B' }).eligible, true);
  const fifth = evaluateDeepLayeringCompatibility({ bpmA: 118, bpmB: 118, camelotA: '7A', camelotB: '8A' });
  assert.equal(fifth.camelotRing, 1);
  assert.equal(fifth.eligible, true, '±1 quinte toléré');
});

test('deep : socle majeur (7B) ou 2 pas d’écart (7A ↔ 9A) → refusé', () => {
  assert.equal(evaluateDeepLayeringCompatibility({ bpmA: 120, bpmB: 120, camelotA: '7B', camelotB: '7B' }).eligible, false);
  assert.equal(evaluateDeepLayeringCompatibility({ bpmA: 120, bpmB: 120, camelotA: '7A', camelotB: '9A' }).eligible, false);
});

test('deep : fenêtre 116–124 BPM — 112 et 128 BPM refusés', () => {
  assert.equal(evaluateDeepLayeringCompatibility({ bpmA: 112, bpmB: 112, camelotA: '7A', camelotB: '7A' }).eligible, false);
  assert.equal(evaluateDeepLayeringCompatibility({ bpmA: 128, bpmB: 128, camelotA: '7A', camelotB: '7A' }).eligible, false);
});

test('deep : écart 4 % exact accepté (116 → 120,64), 4,5 % refusé — et borné à la fenêtre', () => {
  const ok = evaluateDeepLayeringCompatibility({ bpmA: 116, bpmB: 120.6, camelotA: '7A', camelotB: '7A' });
  assert.ok(ok.tempoDeltaPct <= 4 + 1e-9);
  assert.equal(ok.eligible, true);
  assert.equal(evaluateDeepLayeringCompatibility({ bpmA: 116, bpmB: 121.5, camelotA: '7A', camelotB: '7A' }).eligible, false);
  assert.equal(DEEP_LAYERING_RULE.tempoTolerancePct, 4);
});

test('deep : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluateDeepLayeringCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, null);
  assert.equal(c.bedMinor, false);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
});

// ── 2. Routage de spécialité ────────────────────────────────────────────────────────────────────
test('deep : 120 BPM mineur + voix B → deep-progressive-hypnotic-layering (creux 2 200 Hz)', () => {
  const r = resolveMashupSpecialty(meta(120, '7A', 0.2), meta(120, '7A', 0.6, 'Vocalises'));
  assert.equal(r.specialty, 'deep-progressive-hypnotic-layering');
  assert.equal(r.midNotchHz, 2200);
});

test('deep : socle majeur, 2 pas d’écart ou hors fenêtre → pas de spécialité deep', () => {
  assert.notEqual(resolveMashupSpecialty(meta(120, '7B', 0.2), meta(120, '7B', 0.6)).specialty, 'deep-progressive-hypnotic-layering');
  assert.notEqual(resolveMashupSpecialty(meta(120, '7A', 0.2), meta(120, '9A', 0.6)).specialty, 'deep-progressive-hypnotic-layering');
  assert.notEqual(resolveMashupSpecialty(meta(110, '7A', 0.2), meta(110, '7A', 0.6)).specialty, 'deep-progressive-hypnotic-layering');
});

test('deep : fenêtre disjointe du caméo (100–115) et du duo (100–110) — à 120 BPM, une seule voix suffit', () => {
  const oneVoice = resolveMashupSpecialty(meta(120, '7A', 0.1, 'Ambient'), meta(120, '7A', 0.6, 'Vocalises'));
  assert.equal(oneVoice.specialty, 'deep-progressive-hypnotic-layering');
  // Deux voix fortes restent couvertes par la règle deep (hors fenêtres duo/caméo) : pas de collision.
  const twoVoices = resolveMashupSpecialty(meta(120, '7A', 0.6), meta(120, '7A', 0.6));
  assert.equal(twoVoices.specialty, 'deep-progressive-hypnotic-layering');
});

// ── 3. Plan mesuré (slow-burn, 96 mesures) ──────────────────────────────────────────────────────
const planAt = (bpm = 120, fdb = 0.5, dur = 1100) =>
  computeDeepLayeringPlan({ bpmMaster: bpm, bpmVocal: bpm * 0.99, bedFirstDownbeatSeconds: fdb, bedDurationSeconds: dur });

test('deep : jalons M9 / M41 / M73 / M89 et format 96 mesures', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.ok(Math.abs(plan.grooveEntrySeconds - at(9)) < 1e-6, 'groove = M9');
  assert.ok(Math.abs(plan.vocalLayerSeconds - at(41)) < 1e-6, 'vocalises = M41');
  assert.ok(Math.abs(plan.descentSeconds - at(73)) < 1e-6, 'descente = M73');
  assert.ok(Math.abs(plan.outroStartSeconds - at(89)) < 1e-6, 'outro = M89');
  assert.equal(plan.sections[plan.sections.length - 1].endBar, 96, 'slow-burn : 96 mesures');
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
});

test('deep : intro 8 mes nappes/orgue filtrés sans batterie (LPF 1 200 Hz / 16 temps)', () => {
  const plan = planAt();
  const intro = plan.sections[0];
  assert.equal(intro.key, 'intro');
  assert.deepEqual([intro.startBar, intro.endBar], [1, 8]);
  assert.deepEqual(intro.bed, ['other']);
  assert.equal(intro.vocalLayer, false);
  assert.deepEqual(intro.filterA, { type: 'lpf', freqHz: 1200, rampBeats: 16 });
});

test('deep : groove Deep House complet sans voix sur 32 mes (M9–M24 entrée, M25–M40 développement)', () => {
  const plan = planAt();
  const grooves = plan.sections.filter((x) => x.key === 'groove');
  assert.equal(grooves.length, 2);
  assert.deepEqual(grooves.map((g) => [g.startBar, g.endBar]), [[9, 24], [25, 40]]);
  for (const g of grooves) {
    assert.deepEqual(g.bed, ['drums', 'bass', 'other']);
    assert.equal(g.vocalLayer, false, 'aucune voix pendant l’installation');
  }
  assert.deepEqual(grooves[0].filterA, { type: 'none', freqHz: 16000, rampBeats: 8 });
});

test('deep : climax éthéré M41–M72 (32 mes) SANS couper la batterie, creux actif', () => {
  const plan = planAt();
  const layer = plan.sections.find((x) => x.key === 'vocal-layer')!;
  assert.deepEqual([layer.startBar, layer.endBar], [41, 72]);
  assert.equal(layer.vocalLayer, true);
  assert.deepEqual(layer.bed, ['drums', 'bass', 'other'], 'la batterie ne s’arrête jamais');
  assert.equal(layer.duckOther, true, 'Fusion Soyeuse active tant que les vocalises sonnent');
  assert.equal(layer.endBar - layer.startBar + 1, 32);
});

test('deep : descente instrumentale 16 mes (M73–M88) voix retirée, batterie conservée', () => {
  const plan = planAt();
  const descent = plan.sections.find((x) => x.key === 'descent')!;
  assert.deepEqual([descent.startBar, descent.endBar], [73, 88]);
  assert.equal(descent.vocalLayer, false);
  assert.deepEqual(descent.bed, ['drums', 'bass', 'other']);
  assert.equal(descent.duckOther, false, 'plus de creux : les vocalises sont retirées');
});

test('deep : outro strip-down 8 mes (M89–M96) sur A.other filtré LPF 900 Hz / 16 temps', () => {
  const plan = planAt();
  const outro = plan.sections[plan.sections.length - 1];
  assert.equal(outro.key, 'outro');
  assert.deepEqual([outro.startBar, outro.endBar], [89, 96]);
  assert.deepEqual(outro.bed, ['other'], 'socle réduit aux nappes filtrées');
  assert.equal(outro.vocalLayer, false);
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 900, rampBeats: 16 });
  assert.ok((outro.filterA?.rampBeats ?? 0) <= 16, 'rampe dans le contrat de partition');
  assert.equal(plan.outroEndSeconds, outro.endSeconds);
});

test('deep : sections contiguës, fenêtres vocales et creux identiques (Fusion Soyeuse)', () => {
  const plan = planAt();
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
  }
  assert.equal(plan.vocalWindows.length, 1, 'une seule fenêtre de vocalises');
  assert.equal(plan.duckWindows.length, 1);
  assert.deepEqual(plan.duckWindows[0], plan.vocalWindows[0], 'le creux suit exactement les vocalises');
  assert.equal(plan.sections.filter((x) => x.duckOther).length, 1);
});

test('deep : Fusion Soyeuse — HPF 130 Hz sur B.vocals, creux doux −2,5 dB @ 2 200 Hz (Q 1,1)', () => {
  const plan = planAt();
  assert.equal(plan.vocalHighpassHz, 130);
  assert.equal(plan.duckFreqHz, 2200);
  assert.equal(plan.duckGainDb, -2.5, 'creux DOUX (≠ −3,5 dB des autres règles)');
  assert.equal(plan.duckQ, 1.1, 'Q plus large pour fondre sans coupure');
  assert.ok(Math.abs(plan.vocalPlaybackRate - 1) <= 0.04 + 1e-9);
});

test('deep : repli garanti (jamais NaN) avec durée/BPM nuls et socle court', () => {
  const plan = computeDeepLayeringPlan({ bpmMaster: 0, bpmVocal: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.grooveEntrySeconds,
    plan.vocalLayerSeconds,
    plan.descentSeconds,
    plan.outroStartSeconds,
    plan.outroEndSeconds,
    plan.measureSeconds,
    plan.vocalPlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  const short = computeDeepLayeringPlan({ bpmMaster: 120, bpmVocal: 120, bedDurationSeconds: 40 });
  assert.ok(short.outroEndSeconds >= short.outroStartSeconds);
  assert.ok(short.outroEndSeconds <= 40 + 1e-9);
});