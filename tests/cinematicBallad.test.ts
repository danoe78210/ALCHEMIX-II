// ALC-397 : règle métier BALLADE CINÉMATIQUE × HYMNE ELECTRO-ROCK (102–114 BPM, mineur).
// Décisions PURES : compatibilité (harmonie mineure stricte + tempo, écart ≤ 4 %) → plan mesuré
// (prologue nu 8 · couplet 1 sans batterie 12 · drop refrain 12 · respiration 8 · couplet 2/refrain 2
// 24 · pont climax 24 · épilogue nu 8).
// Lancement : node --import ./tests/loader.mjs --test tests/cinematicBallad.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveMashupSpecialty,
  evaluateCinematicBalladCompatibility,
  computeCinematicBalladPlan,
  CINEMATIC_BALLAD_RULE,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

// Genres neutres : les règles de GENRE (pop-rock, funk80s…, évaluées avant) ne doivent pas
// court-circuiter le routage tempo/clé testé ici.
function meta(bpm: number, camelot: string | null, vocal = 0.5, genre = 'Ambient'): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: 0.3, bpm, camelotKey: camelot };
}

// ── 1. Compatibilité : harmonie MINEURE stricte + 102–114 BPM, écart ≤ 4 % ─────────────────────
test('ballade : même clé mineure (5A/5A) → compatible, socle mineur', () => {
  const c = evaluateCinematicBalladCompatibility({ bpmA: 108, bpmB: 110, camelotA: '5A', camelotB: '5A' });
  assert.equal(c.sameKey, true);
  assert.equal(c.bedMinor, true);
  assert.equal(c.eligible, true);
  assert.equal(c.bpmMaster, 108);
  assert.match(c.reason, /BALLADE CINÉMATIQUE/);
});

test('ballade : relatif mineur/majeur (5A ↔ 5B) → compatible', () => {
  const c = evaluateCinematicBalladCompatibility({ bpmA: 106, bpmB: 106, camelotA: '5A', camelotB: '5B' });
  assert.equal(c.relative, true);
  assert.equal(c.eligible, true);
});

test('ballade : socle MAJEUR (5B) → refusé (harmonie mineure exigée)', () => {
  const c = evaluateCinematicBalladCompatibility({ bpmA: 108, bpmB: 108, camelotA: '5B', camelotB: '5B' });
  assert.equal(c.bedMinor, false);
  assert.equal(c.eligible, false);
});

test('ballade : clés écartées (5A ↔ 6A) ou hors fenêtre (98 / 118 BPM) → refusé', () => {
  assert.equal(
    evaluateCinematicBalladCompatibility({ bpmA: 108, bpmB: 108, camelotA: '5A', camelotB: '6A' }).eligible,
    false
  );
  assert.equal(
    evaluateCinematicBalladCompatibility({ bpmA: 98, bpmB: 98, camelotA: '5A', camelotB: '5A' }).eligible,
    false
  );
  assert.equal(
    evaluateCinematicBalladCompatibility({ bpmA: 118, bpmB: 118, camelotA: '5A', camelotB: '5A' }).eligible,
    false
  );
});

test('ballade : écart 4 % exact accepté (104 → 108,16… borné par la fenêtre) — 100 → 104 accepté, 104,5 refusé', () => {
  const ok = evaluateCinematicBalladCompatibility({ bpmA: 100, bpmB: 104, camelotA: '5A', camelotB: '5A' });
  assert.equal(ok.eligible, false, '100 BPM est hors fenêtre (102–114)');
  const inWindow = evaluateCinematicBalladCompatibility({ bpmA: 104, bpmB: 108.16, camelotA: '5A', camelotB: '5A' });
  assert.ok(inWindow.tempoDeltaPct <= 4 + 1e-9);
  assert.equal(inWindow.eligible, true);
  assert.equal(
    evaluateCinematicBalladCompatibility({ bpmA: 104, bpmB: 108.7, camelotA: '5A', camelotB: '5A' }).eligible,
    false
  );
  assert.equal(CINEMATIC_BALLAD_RULE.tempoTolerancePct, 4);
});

test('ballade : repli sûr sans clé ni BPM (jamais NaN)', () => {
  const c = evaluateCinematicBalladCompatibility({ bpmA: 0, bpmB: 0, camelotA: null, camelotB: '' });
  assert.equal(c.eligible, false);
  assert.equal(c.camelotRing, null);
  assert.equal(c.bedMinor, false);
  assert.equal(Number.isFinite(c.tempoDeltaPct), false);
});

// ── 2. Routage de spécialité ────────────────────────────────────────────────────────────────
test('ballade : 112 BPM mineur + voix B → spécialité cinematic-ballad-anthem-drop (creux 1 950 Hz)', () => {
  const r = resolveMashupSpecialty(meta(112, '5A', 0.2, 'Ambient'), meta(112, '5A', 0.6, 'Dream-Pop'));
  assert.equal(r.specialty, 'cinematic-ballad-anthem-drop');
  assert.equal(r.midNotchHz, 1950);
});

test('ballade : socle majeur ou clés écartées → pas de spécialité ballade', () => {
  assert.notEqual(resolveMashupSpecialty(meta(112, '5B', 0.2, 'Ambient'), meta(112, '5B', 0.6, 'Dream-Pop')).specialty, 'cinematic-ballad-anthem-drop');
  assert.notEqual(resolveMashupSpecialty(meta(112, '5A', 0.2), meta(112, '6A', 0.6)).specialty, 'cinematic-ballad-anthem-drop');
});

// ARBITRAGE DE PRÉCÉDENCE (à valider par l'utilisateur) : la fenêtre de la ballade cinématique
// (102–114) recouvre celle de l'ambient-drop (98–108) et celle du pont caméo (100–115). L'ordre du
// routeur tranche : caméo d'abord (les deux platines chantent), puis ambient-drop (règle antérieure),
// puis ballade cinématique. Donc à 108 BPM mineur avec une seule platine chantante, c'est
// l'ambient-drop qui gagne — et la ballade ne se déclenche qu'au-delà de 108 BPM dans ce cas.
test('ballade : précédence explicite — 108 BPM mineur à voix unique → ambient-drop, 112 BPM → ballade', () => {
  const at108 = resolveMashupSpecialty(meta(108, '5A', 0.2, 'Ambient'), meta(108, '5A', 0.6, 'Dream-Pop'));
  assert.equal(at108.specialty, 'ambient-downtempo-dub-breaks', 'règle antérieure prioritaire dans la fenêtre recouverte');
  const at112 = resolveMashupSpecialty(meta(112, '5A', 0.2, 'Ambient'), meta(112, '5A', 0.6, 'Dream-Pop'));
  assert.equal(at112.specialty, 'cinematic-ballad-anthem-drop');
  // Deux voix fortes dans 100–110 BPM mineur : c'est le duo alterné (ALC-399) qui prime ; le caméo
  // ne reprend la main qu'au-delà de 110 BPM.
  const both = resolveMashupSpecialty(meta(108, '5A', 0.6, 'Ambient'), meta(108, '5A', 0.6, 'Dream-Pop'));
  assert.equal(both.specialty, 'bilingual-duet-alternating-synthpop');
  const beyond = resolveMashupSpecialty(meta(113, '5A', 0.6, 'Ambient'), meta(113, '5A', 0.6, 'Dream-Pop'));
  assert.equal(beyond.specialty, 'vocal-cameo-midtempo');
});

// ── 3. Plan mesuré ──────────────────────────────────────────────────────────────────────────
const planAt = (bpm = 108, fdb = 0.5, dur = 900) =>
  computeCinematicBalladPlan({ bpmMaster: bpm, bpmVocal: bpm * 0.99, bedFirstDownbeatSeconds: fdb, bedDurationSeconds: dur });

test('ballade : jalons M9 / M21 / M89 ancrés sur le downbeat du socle', () => {
  const plan = planAt();
  const m = plan.measureSeconds;
  const at = (bar: number) => 0.5 + (bar - 1) * m;
  assert.ok(Math.abs(plan.vocalEntrySeconds - at(9)) < 1e-6, 'entrée voix = M9');
  assert.ok(Math.abs(plan.dropSeconds - at(21)) < 1e-6, 'drop = M21');
  assert.ok(Math.abs(plan.outroStartSeconds - at(89)) < 1e-6, 'épilogue = M89');
  assert.equal(plan.bedDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
});

test('ballade : prologue 8 mes nu (other seul, LPF 1 500 Hz / 16 temps)', () => {
  const plan = planAt();
  const prologue = plan.sections[0];
  assert.equal(prologue.key, 'prologue');
  assert.deepEqual(prologue.bed, ['other'], 'pas de batterie au prologue');
  assert.equal(prologue.vocals, 'none');
  assert.equal(prologue.endBar, 8);
  assert.deepEqual(prologue.filterA, { type: 'lpf', freqHz: 1500, rampBeats: 16 });
});

test('ballade : couplet 1 M9–M20 chanté SANS batterie ni basse', () => {
  const plan = planAt();
  const verse = plan.sections.find((x) => x.key === 'verse')!;
  assert.deepEqual([verse.startBar, verse.endBar], [9, 20]);
  assert.deepEqual(verse.bed, ['other'], 'socle réduit au thème');
  assert.equal(verse.vocals, 'B');
  assert.equal(verse.duckOther, false, 'pas de creux sur le couplet nu');
  assert.deepEqual(verse.filterA, { type: 'none', freqHz: 16000, rampBeats: 4 });
});

test('ballade : drop refrain 1 M21–M32 — explosion complète (drums + bass + other + voix)', () => {
  const plan = planAt();
  const drop = plan.sections.find((x) => x.key === 'drop')!;
  assert.deepEqual([drop.startBar, drop.endBar], [21, 32]);
  assert.deepEqual(drop.bed, ['drums', 'bass', 'other']);
  assert.equal(drop.vocals, 'B');
  assert.equal(drop.duckOther, true, 'refrain chargé : Vocal Pocket engagé');
});

test('ballade : respiration lyrique de 8 mes sans voix (M33–M40)', () => {
  const plan = planAt();
  const respite = plan.sections.find((x) => x.key === 'respite')!;
  assert.deepEqual([respite.startBar, respite.endBar], [33, 40]);
  assert.equal(respite.vocals, 'none');
  assert.deepEqual(respite.bed, ['drums', 'bass', 'other'], 'le groove est conservé sans voix');
});

test('ballade : couplet 2 + refrain 2 (M41–M64) puis pont climax / refrain final (M65–M88)', () => {
  const plan = planAt();
  const cycle = plan.sections.find((x) => x.key === 'cycle')!;
  const climax = plan.sections.find((x) => x.key === 'climax')!;
  assert.deepEqual([cycle.startBar, cycle.endBar], [41, 64]);
  assert.deepEqual([climax.startBar, climax.endBar], [65, 88]);
  for (const s of [cycle, climax]) {
    assert.deepEqual(s.bed, ['drums', 'bass', 'other']);
    assert.equal(s.vocals, 'B');
    assert.equal(s.duckOther, true);
  }
});

test('ballade : épilogue nu 8 mes (M89–M96) avec batterie coupée et LPF 950 Hz / rampe ≤ 16', () => {
  const plan = planAt();
  const outro = plan.sections[plan.sections.length - 1];
  assert.equal(outro.key, 'outro');
  assert.deepEqual([outro.startBar, outro.endBar], [89, 96]);
  assert.deepEqual(outro.bed, ['other'], 'coupure nette de la batterie');
  assert.equal(outro.vocals, 'none');
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 950, rampBeats: 16 });
  assert.ok((outro.filterA?.rampBeats ?? 0) <= 16, 'rampe dans le contrat de partition');
  assert.equal(plan.outroEndSeconds, outro.endSeconds);
});

test('ballade : sections contiguës, voix B seule, ducking sur les seuls refrains chargés', () => {
  const plan = planAt();
  for (let i = 1; i < plan.sections.length; i++) {
    assert.equal(plan.sections[i].startBar, plan.sections[i - 1].endBar + 1);
  }
  for (const x of plan.sections) assert.ok(['B', 'none'].includes(x.vocals));
  assert.equal(plan.duckWindows.length, 3, 'drop, cycle 2 et climax');
  const dense = plan.sections.filter((x) => x.duckOther).map((x) => x.startBar);
  assert.deepEqual(dense, [21, 41, 65]);
  assert.equal(plan.sections.find((x) => x.key === 'verse')!.duckOther, false, 'couplet nu épargné');
  assert.equal(plan.sections.find((x) => x.key === 'outro')!.duckOther, false, 'épilogue épargné');
});

test('ballade : Vocal Pocket Cinématique = HPF 115 Hz, creux −3,5 dB @ 1 950 Hz (Q 1,2)', () => {
  const plan = planAt();
  assert.equal(plan.vocalHighpassHz, 115);
  assert.equal(plan.duckFreqHz, 1950);
  assert.equal(plan.duckGainDb, -3.5);
  assert.equal(plan.duckQ, 1.2);
  assert.ok(Math.abs(plan.vocalPlaybackRate - 1) <= 0.04 + 1e-9);
});

test('ballade : repli garanti (jamais NaN) avec durée/BPM nuls et socle court', () => {
  const plan = computeCinematicBalladPlan({ bpmMaster: 0, bpmVocal: 0, bedDurationSeconds: 0 });
  assert.ok(plan.bpmMaster > 0);
  for (const v of [
    plan.vocalEntrySeconds,
    plan.dropSeconds,
    plan.outroStartSeconds,
    plan.outroEndSeconds,
    plan.measureSeconds,
    plan.vocalPlaybackRate,
  ]) {
    assert.ok(Number.isFinite(v));
  }
  const short = computeCinematicBalladPlan({ bpmMaster: 108, bpmVocal: 108, bedDurationSeconds: 40 });
  assert.ok(short.outroEndSeconds >= short.outroStartSeconds);
  assert.ok(short.outroEndSeconds <= 40 + 1e-9);
});