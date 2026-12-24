// ALC-394 : règle métier AMBIENT-TO-DROP & BREAKS INSTRUMENTAUX SOMBRES (98–108 BPM).
// Décisions PURES : compatibilité (harmonie mineure stricte + tempo) → plan mesuré (prologue 8 ·
// 4 couplets 12 · 2 interludes 8 · break 16 M41–M56 · outro 16 max) → routage de spécialité.
// Lancement : node --import ./tests/loader.mjs --test tests/ambientDrop.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluateAmbientDropCompatibility,
  computeAmbientDropPlan,
  AMBIENT_DROP_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

function meta(bpm: number, camelot: string | null, vocal = 0.5, genre = 'Synthwave'): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: 0.3, bpm, camelotKey: camelot };
}

// ── 1. Compatibilité : harmonie MINEURE stricte + 98–108 BPM, écart ≤ 4 % ────────────────────
test('ambient-drop : même clé mineure (8A/8A) → compatible, socle mineur', () => {
  const c = evaluateAmbientDropCompatibility({ bpmA: 104.5, bpmB: 106, camelotA: '8A', camelotB: '8A' });
  assert.equal(c.sameKey, true);
  assert.equal(c.bedMinor, true);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 104.5);
  assert.match(c.reason, /AMBIENT-TO-DROP/);
});

test('ambient-drop : relatif mineur/majeur (8A ↔ 8B) → compatible', () => {
  const c = evaluateAmbientDropCompatibility({ bpmA: 100, bpmB: 100, camelotA: '8A', camelotB: '8B' });
  assert.equal(c.relative, true);
  assert.equal(c.eligible, true);
});

test('ambient-drop : socle MAJEUR (8B) → refusé par l’exigence « harmonie mineure stricte »', () => {
  const c = evaluateAmbientDropCompatibility({ bpmA: 104, bpmB: 104, camelotA: '8B', camelotB: '8B' });
  assert.equal(c.bedMinor, false);
  assert.equal(c.sameKey, true);
  assert.equal(c.eligible, false);
});

test('ambient-drop : clés écartées (8A ↔ 9A) ou hors fenêtre (95 BPM) → refusé', () => {
  assert.equal(
    evaluateAmbientDropCompatibility({ bpmA: 104, bpmB: 104, camelotA: '8A', camelotB: '9A' }).eligible,
    false
  );
  assert.equal(
    evaluateAmbientDropCompatibility({ bpmA: 95, bpmB: 95, camelotA: '8A', camelotB: '8A' }).eligible,
    false
  );
  assert.equal(
    evaluateAmbientDropCompatibility({ bpmA: 112, bpmB: 112, camelotA: '8A', camelotB: '8A' }).eligible,
    false
  );
});

test('ambient-drop : écart de tempo 4 % exact accepté (100 → 104), 4,5 % refusé', () => {
  const ok = evaluateAmbientDropCompatibility({ bpmA: 100, bpmB: 104, camelotA: '8A', camelotB: '8A' });
  assert.ok(Math.abs(ok.tempoDeltaPct - 4) < 1e-9);
  assert.equal(ok.eligible, true);
  const ko = evaluateAmbientDropCompatibility({ bpmA: 100, bpmB: 104.5, camelotA: '8A', camelotB: '8A' });
  assert.equal(ko.eligible, false);
});

test('ambient-drop : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluateAmbientDropCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, null);
  assert.equal(c.bedMinor, false);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
});

// ── 2. Routage de spécialité ────────────────────────────────────────────────────────────────
test('ambient-drop : 104,5 BPM mineur + voix B → specialité ambient-downtempo-dub-breaks (creux 2 100 Hz)', () => {
  const r = resolveMashupSpecialty(meta(104.5, '8A', 0.2), meta(104.5, '8A', 0.6));
  assert.equal(r.specialty, 'ambient-downtempo-dub-breaks');
  assert.equal(r.midNotchHz, 2100);
});

test('ambient-drop : socle majeur ou clés écartées → pas de spécialité ambient-drop', () => {
  assert.notEqual(resolveMashupSpecialty(meta(104, '8B', 0.2), meta(104, '8B', 0.6)).specialty, 'ambient-downtempo-dub-breaks');
  assert.notEqual(resolveMashupSpecialty(meta(104, '8A', 0.2), meta(104, '9A', 0.6)).specialty, 'ambient-downtempo-dub-breaks');
});

test('ambient-drop : deux platines chantées → le duo alterné (100–110) puis le caméo priment', () => {
  // ALC-399 : dans 100–110 BPM mineur avec deux voix fortes, c'est le DUO ALTERNÉ qui route
  // (fenêtre la plus étroite) ; l'ambient-drop ne voit jamais ce cas.
  assert.equal(resolveMashupSpecialty(meta(104, '8A', 0.6), meta(104, '8A', 0.6)).specialty, 'bilingual-duet-alternating-synthpop');
  // Au-delà de 110 BPM, le pont caméo (100–115) reprend la main.
  assert.equal(resolveMashupSpecialty(meta(113, '8A', 0.6), meta(113, '8A', 0.6)).specialty, 'vocal-cameo-midtempo');
});

// ── 3. Plan mesuré ──────────────────────────────────────────────────────────────────────────
const planAt = (bpm = 104.5, fdb = 0.5, dur = 900) =>
  computeAmbientDropPlan({ bpmMaster: bpm, bpmVocal: bpm * 0.99, bedFirstDownbeatSeconds: fdb, bedDurationSeconds: dur });

test('ambient-drop : jalons M1 / M9 / M41 / M89 ancrés sur le downbeat du socle', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.equal(plan.sections[0].startBar, 1);
  assert.ok(Math.abs(plan.dropSeconds - at(9)) < 1e-6, 'drop simultané = M9');
  assert.ok(Math.abs(plan.breakSeconds - at(41)) < 1e-6, 'grand break = M41');
  assert.ok(Math.abs(plan.outroStartSeconds - at(89)) < 1e-6, 'outro = M89');
  const brk = plan.sections.find((x) => x.key === 'break')!;
  assert.equal(brk.startBar, 41);
  assert.equal(brk.endBar, 56);
});

test('ambient-drop : prologue 8 mes sans batterie (socle other + LPF 1 200 Hz / 16 temps)', () => {
  const plan = planAt();
  const pro = plan.sections[0];
  assert.equal(pro.key, 'prologue');
  assert.deepEqual(pro.bed, ['other'], 'pas de batterie au prologue');
  assert.equal(pro.vocals, 'none');
  assert.deepEqual(pro.filterA, { type: 'lpf', freqHz: 1200, rampBeats: 16 });
  assert.equal(pro.endBar, 8);
  // Le drop M9 ouvre batterie + basse + other et la voix B.
  const drop = plan.sections[1];
  assert.equal(drop.startBar, 9);
  assert.deepEqual(drop.bed, ['drums', 'bass', 'other']);
  assert.equal(drop.vocals, 'B');
  assert.deepEqual(drop.filterA, { type: 'none', freqHz: 16000, rampBeats: 2 });
});

test('ambient-drop : interludes de 8 mesures (basse + batterie, sans voix) entre les couplets', () => {
  const plan = planAt();
  const interludes = plan.sections.filter((x) => x.key === 'interlude');
  assert.equal(interludes.length, 2);
  for (const i of interludes) {
    assert.equal(i.endBar - i.startBar + 1, 8);
    assert.deepEqual(i.bed, ['drums', 'bass']);
    assert.equal(i.vocals, 'none');
  }
  assert.equal(interludes[0].startBar, 21);
  assert.equal(interludes[1].startBar, 69);
});

test('ambient-drop : quatre couplets de 12 mesures chantés par B, jamais par A', () => {
  const plan = planAt();
  const verses = plan.sections.filter((x) => x.key === 'verse');
  assert.equal(verses.length, 4);
  for (const v of verses) {
    assert.equal(v.endBar - v.startBar + 1, 12);
    assert.equal(v.vocals, 'B');
    assert.deepEqual(v.bed, ['drums', 'bass', 'other']);
  }
  assert.deepEqual(verses.map((v) => v.startBar), [9, 29, 57, 77]);
  // Le grand break porte le socle à pleine puissance sans texte.
  const brk = plan.sections.find((x) => x.key === 'break')!;
  assert.equal(brk.vocals, 'none');
  assert.deepEqual(brk.bed, ['drums', 'bass', 'other']);
});

test('ambient-drop : outro filtrée de 16 mesures (jamais > 24), rampe bornée au contrat (16 temps)', () => {
  const plan = planAt();
  const outro = plan.sections[plan.sections.length - 1];
  assert.equal(outro.key, 'outro');
  const bars = outro.endBar - outro.startBar + 1;
  assert.equal(bars, 16);
  assert.ok(bars <= AMBIENT_DROP_RULE.outroBarsMax);
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 900, rampBeats: 16 });
  assert.ok(plan.outroEndSeconds >= plan.outroStartSeconds);
  const short = computeAmbientDropPlan({ bpmMaster: 104, bpmVocal: 104, bedDurationSeconds: 30 });
  assert.ok(short.outroEndSeconds <= 30 + 1e-9, 'borné à la durée réelle');
});

test('ambient-drop : sections contiguës, une seule voix (B) et ducking uniquement sur les couplets', () => {
  const plan = planAt();
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
  }
  for (const x of plan.sections) assert.ok(['B', 'none'].includes(x.vocals));
  assert.equal(plan.duckWindows.length, 4, 'quatre couplets duckés');
  const verses = plan.sections.filter((x) => x.key === 'verse');
  plan.duckWindows.forEach((w, i) => {
    assert.ok(Math.abs(w.startSeconds - verses[i].startSeconds) < 1e-6);
    assert.ok(Math.abs(w.endSeconds - verses[i].endSeconds) < 1e-6);
  });
});

test('ambient-drop : Vocal Pocket & Espace = HPF 120 Hz, creux −4,0 dB @ 2 100 Hz (Q 1,3)', () => {
  const plan = planAt();
  assert.equal(plan.vocalHighpassHz, 120);
  assert.equal(plan.duckFreqHz, 2100);
  assert.equal(plan.duckGainDb, -4.0);
  assert.equal(plan.duckQ, 1.3);
  assert.ok(Math.abs(plan.vocalPlaybackRate - 1) <= 0.04 + 1e-9);
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
});

test('ambient-drop : repli garanti (jamais NaN) avec durée/BPM nuls', () => {
  const plan = computeAmbientDropPlan({ bpmMaster: 0, bpmVocal: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.dropSeconds,
    plan.breakSeconds,
    plan.outroStartSeconds,
    plan.outroEndSeconds,
    plan.measureSeconds,
    plan.vocalPlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  assert.ok(plan.sections.length >= 9);
});