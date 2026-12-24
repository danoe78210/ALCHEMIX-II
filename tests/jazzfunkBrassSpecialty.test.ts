// ALC-395 : spécialité « jazz-funk cuivré × pop-rock 80s » intégrée nativement — règle métier
// embarquée, partition de référence MashupArrangementScore v1.0 et câblage de la chaîne d'export.
// Lancement : node --import ./tests/loader.mjs --test tests/jazzfunkBrassSpecialty.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'jazzfunk-brass-pop-groove';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/jazzfunk-brass-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : jazzfunk-brass-pop-groove présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive fournie');
  for (const motif of [/Jazz-Funk \/ Acid-Jazz organique/i, /mode majeur/i, /2 200 Hz/, /M57–M80/]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : majeur strict, 100–108 BPM, écart ≤ 4 %, DSP Vocal Pocket Cuivres', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.equal(cond.majorHarmony, true, 'mode majeur exigé');
  assert.equal(cond.camelotInterval, 0);
  assert.equal(cond.camelotRelative, true);
  assert.deepEqual(cond.bpmRange, [100, 108]);
  assert.equal(cond.tempoTolerancePct, 4);
  assert.equal(cond.vocalActivityVoiceLower, 0.25);
  assert.equal(dsp.vocalHighpassHz, 120);
  assert.equal(dsp.duckTarget, 'A.other');
  assert.equal(dsp.duckFreqHz, 2200);
  assert.equal(dsp.duckGainDb, -3.5);
  assert.equal(dsp.duckQ, 1.3);
  assert.equal(dsp.introBars, 8);
  assert.equal(dsp.introPercussiveBars, 4);
  assert.equal(dsp.cycleBars, 16);
  assert.equal(dsp.interludeBars, 8);
  assert.equal(dsp.climaxBars, 24);
  assert.equal(dsp.climaxStartBar, 57);
  assert.equal(dsp.outroBars, 16);
  assert.ok(Number(dsp.outroLpfRampBeats) <= 16, 'rampe dans le contrat de partition');
  assert.equal(dsp.keyLock, true);
  assert.equal(dsp.preservesPitch, true);
});

test('partition de référence : valide au parseur canonique et fidèle à la dramaturgie', () => {
  const r = parseAndValidateArrangementScore(REFERENCE);
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const score = r.score;
  const cues = score.timeline;
  assert.deepEqual(cues.map((c) => c.bar), [1, 5, 9, 25, 33, 49, 57, 81], 'grille de mesures');
  assert.equal(score.masterBpm, 103.5);
  assert.equal(score.deckB?.entryBar, 9);
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'vocal-lead');
  // Intro de groove progressif : percussive puis Rhodes/cuivres.
  assert.deepEqual(cues[0].deckA, ['drums', 'bass']);
  assert.deepEqual(cues[1].deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(cues[0].deckB, []);
  // Deux cycles chantés encadrant deux interludes cuivres SANS voix.
  for (const bar of [9, 33, 57]) assert.deepEqual(cues.find((c) => c.bar === bar)!.deckB, ['vocals']);
  for (const bar of [25, 49]) {
    const cue = cues.find((c) => c.bar === bar)!;
    assert.deepEqual(cue.deckB, [], `interlude M${bar} sans voix`);
    assert.deepEqual(cue.deckA, ['drums', 'bass', 'other'], `interlude M${bar} = cuivres/flûte ouverts`);
  }
  // Climax M57 : 24 mesures (jusqu'à M80), outro M81 filtrée et bornée à 16 mesures.
  const climax = cues.find((c) => c.bar === 57)!;
  const outro = cues.at(-1)!;
  assert.equal(outro.bar, 81);
  assert.equal(outro.bar + 16 - 1, 96, 'outro 16 mesures → M96');
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 1400, rampBeats: 16 });
  assert.ok(outro.filterA!.rampBeats! <= 16, 'rampe ≤ 16 (contrat)');
  assert.deepEqual(outro.deckB, []);
  // Le socle A ne chante jamais ; aucun duo vocal.
  assert.equal(cues.filter((c) => c.deckA.includes('vocals')).length, 0, 'A.other seul, aucune voix de socle');
  assert.equal(cues.filter((c) => c.deckA.includes('vocals') && c.deckB.includes('vocals')).length, 0);
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 2200, duckGainDb: -3.5, duckQ: 1.3, hpfHz: { A: 120, B: 120 } });
  // Cycles de 16 mesures : M9–M24 puis M33–M48, séparés par 8 mesures d'interlude.
  assert.equal(cues[2].bar + 16 - 1, 24);
  assert.equal(cues[3].bar, 25);
  assert.equal(cues[4].bar + 16 - 1, 48);
});

test('partition d’amorçage embarquée : identique à la référence, télémétrie déclarée', () => {
  assert.ok(entry, 'partition d’amorçage absente de bootstrap_scores.json');
  assert.deepEqual(
    JSON.parse(JSON.stringify(entry!.score)),
    JSON.parse(JSON.stringify(JSON.parse(REFERENCE))),
    'l’entrée embarquée reflète exactement la partition de référence'
  );
  assert.equal(entry!.deckA?.camelot, '1B');
  assert.equal(entry!.deckB?.camelot, '1B');
  assert.equal(entry!.deckA?.bpm, 103.5, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre de la voix B n’est pas sourcé → absent');
  assert.ok(parseAndValidateArrangementScore(JSON.stringify(entry!.score)).ok, 'partition embarquée exploitable');
});

test('câblage : règles, amorçage, rôles et détection embarqués côté Rust/export', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'));
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.equal(BOOT.filter((b) => b.specialty === SPECIALTY).length, 1, 'une seule partition pour la spécialité');
  const chef = read('../src-tauri/src/chef_llm.rs');
  assert.ok(chef.includes('"jazzfunk-brass-pop-groove" => ("rhythmic-bed", "vocal-lead")'), 'rôles du Chef d’Orchestre');
  assert.ok(chef.includes('return "jazzfunk-brass-pop-groove".to_string();'), 'détection embarquée côté Rust');
  assert.ok(chef.includes('mode_a == \'B\''), 'branche majeure de la détection');
});