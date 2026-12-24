// ALC-403 : règle métier SOFT-ROCK / POP 80s WALL-OF-SOUND × PASSATION FINALE (102–112 BPM, majeur).
// Décisions PURES : compatibilité (socle majeur, 0 pas ou relatif, écart ≤ 4 %) → plan mesuré
// (104 mesures : hook 8 · cycles 32/24 voix B · sas 8 sans voix · finale 24 + outro 8 en voix A).
// Lancement : node --import ./tests/loader.mjs --test tests/softrockHandover.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluateSoftrockHandoverCompatibility,
  computeSoftrockHandoverPlan,
  SOFTROCK_HANDOVER_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

function meta(bpm: number, camelot: string | null, vocal = 0.5, genre = 'Soft-Rock'): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: 0.3, bpm, camelotKey: camelot };
}

// ── 1. Compatibilité : socle majeur, 102–112 BPM, écart ≤ 4 % ────────────────────────────────────
test('wall-of-sound : même clé majeure (10B/10B) → compatible, socle majeur', () => {
  const c = evaluateSoftrockHandoverCompatibility({ bpmA: 107, bpmB: 109, camelotA: '10B', camelotB: '10B' });
  assert.equal(c.sameKey, true);
  assert.equal(c.bedMajor, true);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 107);
  assert.match(c.reason, /WALL-OF-SOUND HANDOVER/);
});

test('wall-of-sound : relatif majeur/mineur (10B socle ↔ 10A voix) → compatible', () => {
  const c = evaluateSoftrockHandoverCompatibility({ bpmA: 107, bpmB: 107, camelotA: '10B', camelotB: '10A' });
  assert.equal(c.relative, true);
  assert.equal(c.eligible, true);
});

test('wall-of-sound : socle mineur (10A) ou clés écartées (10B ↔ 11B) → refusé', () => {
  assert.equal(evaluateSoftrockHandoverCompatibility({ bpmA: 107, bpmB: 107, camelotA: '10A', camelotB: '10A' }).eligible, false);
  assert.equal(evaluateSoftrockHandoverCompatibility({ bpmA: 107, bpmB: 107, camelotA: '10B', camelotB: '11B' }).eligible, false);
});

test('wall-of-sound : fenêtre 102–112 BPM — 100 et 115 BPM refusés', () => {
  assert.equal(evaluateSoftrockHandoverCompatibility({ bpmA: 100, bpmB: 100, camelotA: '10B', camelotB: '10B' }).eligible, false);
  assert.equal(evaluateSoftrockHandoverCompatibility({ bpmA: 115, bpmB: 115, camelotA: '10B', camelotB: '10B' }).eligible, false);
});

test('wall-of-sound : écart 4 % exact accepté (102 → 106,08), 4,5 % refusé', () => {
  const ok = evaluateSoftrockHandoverCompatibility({ bpmA: 102, bpmB: 106.08, camelotA: '10B', camelotB: '10B' });
  assert.ok(Math.abs(ok.tempoDeltaPct - 4) < 1e-9);
  assert.equal(ok.eligible, true);
  assert.equal(
    evaluateSoftrockHandoverCompatibility({ bpmA: 102, bpmB: 106.1, camelotA: '10B', camelotB: '10B' }).eligible,
    false
  );
  assert.equal(SOFTROCK_HANDOVER_RULE.tempoTolerancePct, 4);
});

test('wall-of-sound : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluateSoftrockHandoverCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, null);
  assert.equal(c.bedMajor, false);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
});

// ── 2. Routage de spécialité ────────────────────────────────────────────────────────────────────
test('wall-of-sound : 107 BPM majeur, deux titres chantés → softrock80s-wallofsound-finale-handover', () => {
  const r = resolveMashupSpecialty(
    meta(107, '10B', 0.55, 'Soft-Rock'),
    meta(107, '10B', 0.6, 'Pop 80s')
  );
  assert.equal(r.specialty, 'softrock80s-wallofsound-finale-handover');
  assert.equal(r.midNotchHz, 2000);
});

test('wall-of-sound : sans refrain chanté fort côté A (ou B) → pas de spécialité wall-of-sound', () => {
  assert.notEqual(
    resolveMashupSpecialty(meta(107, '10B', 0.1), meta(107, '10B', 0.6)).specialty,
    'softrock80s-wallofsound-finale-handover'
  );
  assert.notEqual(
    resolveMashupSpecialty(meta(107, '10B', 0.55), meta(107, '10B', 0.1)).specialty,
    'softrock80s-wallofsound-finale-handover'
  );
});

test('wall-of-sound : socle mineur, clés écartées ou hors fenêtre → pas de spécialité wall-of-sound', () => {
  assert.notEqual(
    resolveMashupSpecialty(meta(107, '10A', 0.55), meta(107, '10A', 0.6)).specialty,
    'softrock80s-wallofsound-finale-handover'
  );
  assert.notEqual(
    resolveMashupSpecialty(meta(107, '10B', 0.55), meta(107, '11B', 0.6)).specialty,
    'softrock80s-wallofsound-finale-handover'
  );
  assert.notEqual(
    resolveMashupSpecialty(meta(116, '10B', 0.55), meta(116, '10B', 0.6)).specialty,
    'softrock80s-wallofsound-finale-handover'
  );
});

test('wall-of-sound : le duo alterné mineur (104,5 BPM, 11A) n’est pas capté', () => {
  const r = resolveMashupSpecialty(meta(104.5, '11A', 0.55), meta(104.5, '11A', 0.62));
  assert.equal(r.specialty, 'bilingual-duet-alternating-synthpop');
});

// ── 3. Plan mesuré (104 mesures) ───────────────────────────────────────────────────────────────
const planAt = (bpm = 107, fdb = 0.5, dur = 1400) =>
  computeSoftrockHandoverPlan({ bpmMaster: bpm, bpmVocal: bpm * 0.98, bedFirstDownbeatSeconds: fdb, bedDurationSeconds: dur });

test('wall-of-sound : hook-first — la voix B attaque à M1 (entryBar = 1)', () => {
  const plan = planAt();
  const hook = plan.sections[0];
  assert.equal(hook.key, 'hook');
  assert.deepEqual([hook.startBar, hook.endBar], [1, 8]);
  assert.equal(hook.voice, 'B');
  assert.equal(plan.hookSeconds, 0.5, 'aucune intro instrumentale : la voix démarre au premier temps');
  assert.equal(hook.vocalHighpassHz, 115);
});

test('wall-of-sound : jalons M65 (sas) / M73 (passation) / M97 (outro) et format 104 mesures', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.ok(Math.abs(plan.pivotSeconds - at(65)) < 1e-6, 'sas pivot = M65');
  assert.ok(Math.abs(plan.handoverSeconds - at(73)) < 1e-6, 'passation finale = M73');
  assert.ok(Math.abs(plan.outroStartSeconds - at(97)) < 1e-6, 'outro = M97');
  assert.equal(plan.sections[plan.sections.length - 1].endBar, 104, 'partition de 104 mesures');
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
  assert.equal(plan.finaleVoiceDeck, 'A');
  assert.equal(plan.endSeconds, plan.sections[plan.sections.length - 1].endSeconds);
});

test('wall-of-sound : deux cycles voix B de 32 et 24 mesures (M9–M40, M41–M64)', () => {
  const plan = planAt();
  const cycles = plan.sections.filter((x) => x.key === 'cycle');
  assert.deepEqual(cycles.map((c) => [c.startBar, c.endBar]), [[9, 40], [41, 64]]);
  for (const c of cycles) {
    assert.equal(c.voice, 'B');
    assert.equal(c.duckOther, true, 'section chantée : Vocal Pocket actif');
    assert.ok(!c.bed.includes('vocals'), 'A.vocals reste réservée au final');
  }
});

test('wall-of-sound : sas pivot M65–M72 — socle complet, AUCUNE voix', () => {
  const plan = planAt();
  const pivot = plan.sections.find((x) => x.key === 'pivot')!;
  assert.deepEqual([pivot.startBar, pivot.endBar], [65, 72]);
  assert.deepEqual(pivot.bed, ['drums', 'bass', 'other'], 'solo instrumental pur : la batterie reste');
  assert.equal(pivot.voice, 'none');
  assert.equal(pivot.duckOther, false, 'plus de creux : personne ne chante');
  assert.equal(pivot.vocalHighpassHz, undefined);
});

test('wall-of-sound : passation finale M73–M96 — hymne A.vocals seule (24 mes)', () => {
  const plan = planAt();
  const finale = plan.sections.find((x) => x.key === 'finale')!;
  assert.deepEqual([finale.startBar, finale.endBar], [73, 96]);
  assert.deepEqual(finale.bed, ['drums', 'bass', 'other', 'vocals'], 'A.vocals entre au grand final');
  assert.equal(finale.voice, 'A');
  assert.equal(finale.duckOther, true);
});

test('wall-of-sound : outro hymne A & fondu doux M97–M104 (LPF 1 500 Hz / rampe 16 temps)', () => {
  const plan = planAt();
  const outro = plan.sections[plan.sections.length - 1];
  assert.equal(outro.key, 'outro');
  assert.deepEqual([outro.startBar, outro.endBar], [97, 104]);
  assert.equal(outro.voice, 'A', 'la voix A chante jusqu’au fondu');
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 1500, rampBeats: 16 });
  assert.ok((outro.filterA?.rampBeats ?? 0) <= 16, 'rampe dans le contrat de partition');
});

test('wall-of-sound : ZÉRO chevauchement — jamais deux voix sur la même section', () => {
  const plan = planAt();
  for (const s of plan.sections) {
    assert.ok(['A', 'B', 'none'].includes(s.voice));
    const aSinging = s.bed.includes('vocals');
    const bSinging = s.voice === 'B';
    assert.equal(aSinging && bSinging, false, `M${s.startBar} : A.vocals et B.vocals simultanées interdites`);
    assert.equal(aSinging, s.voice === 'A', `M${s.startBar} : cohérence A.vocals ↔ voix A`);
  }
  const songsA = plan.sections.filter((s) => s.bed.includes('vocals')).map((s) => s.startBar);
  const songsB = plan.sections.filter((s) => s.voice === 'B').map((s) => s.startBar);
  assert.deepEqual(songsB, [1, 9, 41], 'la voix B tient les deux premiers tiers');
  assert.deepEqual(songsA, [73, 97], 'A.vocals n’apparaît qu’au grand final et à l’outro');
});

test('wall-of-sound : sections contiguës, creux aligné sur les sections chantées (B puis A)', () => {
  const plan = planAt();
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
  }
  assert.equal(plan.duckWindows.length, 5, 'hook + cycle 1 + cycle 2 + passation finale + outro');
  const sung = plan.sections.filter((x) => x.duckOther);
  assert.equal(sung.length, 5);
  plan.duckWindows.forEach((w, i) => {
    assert.equal(w.startSeconds, sung[i].startSeconds);
    assert.equal(w.endSeconds, sung[i].endSeconds);
  });
  // Le sas pivot instrumental n'est couvert par AUCUNE fenêtre de creux.
  const pivot = plan.sections.find((x) => x.voice === 'none')!;
  for (const w of plan.duckWindows) {
    const coversPivot = w.startSeconds <= pivot.startSeconds && pivot.endSeconds <= w.endSeconds;
    assert.equal(coversPivot, false, 'le sas pivot ne doit jamais être couvert par un creux');
  }
});

test('wall-of-sound : Vocal Pocket — HPF 115 Hz sur les DEUX voix, creux −3,0 dB @ 2 000 Hz (Q 1,2)', () => {
  const plan = planAt();
  assert.equal(plan.vocalHighpassHz, 115);
  assert.equal(SOFTROCK_HANDOVER_RULE.vocalHighpassHz, 115);
  assert.equal(plan.duckFreqHz, 2000);
  assert.equal(plan.duckGainDb, -3.0);
  assert.equal(plan.duckQ, 1.2);
  assert.ok(Math.abs(plan.vocalPlaybackRate - 1) <= 0.04 + 1e-9);
  for (const s of plan.sections.filter((x) => x.voice !== 'none')) {
    assert.equal(s.vocalHighpassHz, 115, `M${s.startBar} : passe-haut sur la voix active`);
  }
});

test('wall-of-sound : repli garanti (jamais NaN) avec durée/BPM nuls et socle court', () => {
  const plan = computeSoftrockHandoverPlan({ bpmMaster: 0, bpmVocal: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.hookSeconds,
    plan.pivotSeconds,
    plan.handoverSeconds,
    plan.outroStartSeconds,
    plan.endSeconds,
    plan.measureSeconds,
    plan.vocalPlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  const short = computeSoftrockHandoverPlan({ bpmMaster: 107, bpmVocal: 107, bedDurationSeconds: 45 });
  assert.ok(short.endSeconds >= short.outroStartSeconds);
  assert.ok(short.endSeconds <= 45 + 1e-9);
});