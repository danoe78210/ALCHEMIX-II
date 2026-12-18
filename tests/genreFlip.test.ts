// ALC-282 : règles métier GENRE-FLIP — hymnes Rock/Pop × beat Hip-Hop/Boom-Bap.
// TDD : RED (écrit en premier, échoue) → GREEN (routeur / plan implémentés) → REFACTOR.
// Lancement : node --import ./tests/loader.mjs --test tests/genreFlip.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isHipHopGenreHint,
  resolveMashupSpecialty,
  recommendMashupRecipe,
  computeGenreFlipPlan,
  type MashupStemsMeta,
} from '$lib/audio/stemMix';

function meta(genre: string | null, vocal = 0.5, cong = 0.3, bpm = 90, drumsRms = 0.5): MashupStemsMeta {
  return { genre, vocalActivityRatio: vocal, midCongestionScore: cong, bpm, drumsRms };
}

// ── 1. Détection de genre Hip-Hop / Boom-Bap (insensible à la casse, par mots) ──────────────
test('genre-flip : isHipHopGenreHint reconnaît hip-hop, boom bap, rap, trap, drill, R&B', () => {
  assert.equal(isHipHopGenreHint('Hip-Hop'), true);
  assert.equal(isHipHopGenreHint('Hip Hop'), true);
  assert.equal(isHipHopGenreHint('Boom Bap'), true);
  assert.equal(isHipHopGenreHint('Old School Rap'), true);
  assert.equal(isHipHopGenreHint('Trap'), true);
  assert.equal(isHipHopGenreHint('Drill'), true);
  assert.equal(isHipHopGenreHint('R&B'), true);
  assert.equal(isHipHopGenreHint('RNB'), true);
  assert.equal(isHipHopGenreHint('Rock'), false);
  assert.equal(isHipHopGenreHint('Pop'), false);
  assert.equal(isHipHopGenreHint(null), false);
});

// ── 2. Routeur resolveMashupSpecialty → 'genre-flip-rock-hiphop' (notch 2 000 Hz) & 'funk80s-electro-house' (2 100 Hz) ─
test('genre-flip : Hip-Hop (A) × Rock (B) → spécialité genre-flip-rock-hiphop, midNotchHz = 2000', () => {
  const r = resolveMashupSpecialty(meta('Hip-Hop'), meta('Rock'));
  assert.equal(r.specialty, 'genre-flip-rock-hiphop');
  assert.equal(r.midNotchHz, 2000);
});

test('genre-flip : Pop (A) × Boom Bap (B) → genre-flip-rock-hiphop (sens inversé)', () => {
  const r = resolveMashupSpecialty(meta('Pop'), meta('Boom Bap'));
  assert.equal(r.specialty, 'genre-flip-rock-hiphop');
  assert.equal(r.midNotchHz, 2000);
});

test('funk80s : Electro-House (A) × Funk (B) → funk80s-electro-house, midNotchHz = 2100', () => {
  const r = resolveMashupSpecialty(meta('Electro-House'), meta('Funk'));
  assert.equal(r.specialty, 'funk80s-electro-house');
  assert.equal(r.midNotchHz, 2100);
});

test('funk80s : Disco (A) × Nu-Disco (B) → funk80s-electro-house (sens inversé)', () => {
  const r = resolveMashupSpecialty(meta('Disco'), meta('Nu-Disco'));
  assert.equal(r.specialty, 'funk80s-electro-house');
  assert.equal(r.midNotchHz, 2100);
});

test('genre-flip : Rock × Pop (sans hip-hop) reste pop-rock (non-régression)', () => {
  const r = resolveMashupSpecialty(meta('Rock'), meta('Pop'));
  assert.equal(r.specialty, 'pop-rock');
});

test('genre-flip : deux OST reste ost-crossover (priorité OST conservée)', () => {
  const r = resolveMashupSpecialty(meta('Soundtrack', 0.05), meta('Cinema Score', 0.08));
  assert.equal(r.specialty, 'ost-crossover');
});

test('genre-flip : deux hip-hop sans piste rock/pop → standard', () => {
  const r = resolveMashupSpecialty(meta('Hip-Hop'), meta('Rap'));
  assert.equal(r.specialty, 'standard');
});

// ── 3. recommendMashupRecipe : la piste hip-hop devient SOCLE RYTHMIQUE (vocals cupée) ───────
test('genre-flip : A=Hip-Hop, B=Rock → mode instA_vocB (A = groove socle, B = voix)', () => {
  const rec = recommendMashupRecipe(meta('Hip-Hop', 0.4, 0.3), meta('Rock', 0.6, 0.4));
  assert.ok(rec, 'recette non nulle');
  assert.equal(rec?.mode, 'instA_vocB');
  assert.match(rec?.reason ?? '', /genre-flip/i);
});

test('genre-flip : A=Pop (voix), B=Hip-Hop (socle) → mode vocA_instB', () => {
  const rec = recommendMashupRecipe(meta('Pop', 0.55), meta('Hip-Hop', 0.3));
  assert.equal(rec?.mode, 'vocA_instB');
  assert.match(rec?.reason ?? '', /genre-flip/i);
});

test('genre-flip : la recette crossover OST×OST reste prioritaire', () => {
  const rec = recommendMashupRecipe(meta('Soundtrack', 0.05), meta('Cinema Score', 0.08));
  assert.equal(rec?.mode, 'crossover');
});

// ── 4. computeGenreFlipPlan : timing dramaturgique (bars 9 / 47 / 55…) + Vocal Pocket ────────
test('genre-flip : plan ancré sur le downbeat drums, entrée voix bar 9, climax bar 47, outro 8 mes', () => {
  const beat = 60 / 90; // BPM socle 90
  const plan = computeGenreFlipPlan({
    grooveDeck: 'A',
    vocalDeck: 'B',
    bpmGroove: 90,
    bpmVocal: 87,
    grooveFirstDownbeatSeconds: 1.2,
    grooveDurationSeconds: 300,
    vocalDurationSeconds: 260,
  });
  assert.equal(plan.grooveDeck, 'A');
  assert.equal(plan.vocalDeck, 'B');
  assert.ok(Math.abs(plan.vocalEntrySeconds - (1.2 + 8 * 4 * beat)) < 1e-6, 'entrée voix = temps 1 de M9');
  assert.ok(Math.abs(plan.climaxSeconds - (1.2 + 46 * 4 * beat)) < 1e-6, 'climax = temps 1 de M47');
  assert.ok(Math.abs(plan.outroStartSeconds - (1.2 + 54 * 4 * beat)) < 1e-6, 'outro = temps 1 de M55');
  assert.ok(plan.outroEndSeconds > plan.outroStartSeconds, 'outro non vide');
  assert.equal(plan.vocalHighpassHz, 115);
  assert.equal(plan.midNotchHz, 2000);
  assert.equal(plan.midNotchGainDb, -3.5);
  assert.equal(plan.midNotchQ, 1.2);
});

test('genre-flip : tempo vocal normalisé dans l’octave [0.75..1.35] (bpmVocal 174 → rain 1:2)', () => {
  const plan = computeGenreFlipPlan({
    grooveDeck: 'B',
    vocalDeck: 'A',
    bpmGroove: 90,
    bpmVocal: 176,
    grooveDurationSeconds: 200,
    vocalDurationSeconds: 200,
  });
  assert.equal(plan.vocalPlaybackRate, 1 / 2); // octave : 176 → 88 ≈ socle 90
  assert.equal(plan.grooveDeck, 'B');
});

test('genre-flip : repli garanti (jamais null, jamais NaN) en l’absence de downbeat', () => {
  const plan = computeGenreFlipPlan({
    grooveDeck: 'A',
    vocalDeck: 'B',
    bpmGroove: 0,
    bpmVocal: 0,
    grooveDurationSeconds: 0,
    vocalDurationSeconds: 0,
  });
  assert.ok(plan);
  assert.ok(Number.isFinite(plan.vocalEntrySeconds));
  assert.ok(Number.isFinite(plan.outroStartSeconds));
  assert.equal(plan.bpmMaster > 0, true);
});