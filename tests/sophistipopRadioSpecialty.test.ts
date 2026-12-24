// ALC-401 : spécialité « sophisti-pop × synth-pop dance radio groove » — règle métier embarquée,
// partition de référence MashupArrangementScore v1.0 et câblage de l'export.
// Lancement : node --import ./tests/loader.mjs --test tests/sophistipopRadioSpecialty.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'sophistipop-synthpop80s-radio-groove';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/sophistipop-radio-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : sophistipop-synthpop80s-radio-groove présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive fournie');
  for (const motif of [/Dance-Pop 80s continu/i, /contraste relatif majeur\/mineur/i, /2 050 Hz/, /M49–M56/]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : même clé ou relatif, 114–120 BPM, écart ≤ 4 %, Vocal Pocket modéré', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.equal(cond.camelotInterval, 0, '0 quinte (même clé ou relatif)');
  assert.equal(cond.camelotRelative, true, 'le contraste relatif majeur/mineur est autorisé');
  assert.deepEqual(cond.bpmRange, [114, 120]);
  assert.equal(cond.tempoTolerancePct, 4);
  assert.equal(cond.vocalActivityVoiceLower, 0.25);
  assert.equal(dsp.vocalHighpassHz, 115, 'passe-haut 115 Hz sur B.vocals');
  assert.equal(dsp.duckTarget, 'A.other');
  assert.equal(dsp.duckFreqHz, 2050);
  assert.equal(dsp.duckGainDb, -3.0, 'creux modéré');
  assert.equal(dsp.duckQ, 1.2);
  assert.equal(dsp.introBars, 8);
  assert.equal(dsp.firstCycleBars, 40);
  assert.equal(dsp.breakBars, 8, 'un seul break de 8 mesures');
  assert.equal(dsp.cycle2Bars, 24);
  assert.equal(dsp.bridgeBars, 8);
  assert.equal(dsp.finaleBars, 16);
  assert.equal(dsp.totalBars, 104, 'format radio');
  assert.ok(Number(dsp.finaleLpfRampBeats) <= 16, 'rampe ≤ 16 temps (contrat de partition)');
  assert.equal(dsp.keyLock, true);
  assert.equal(dsp.preservesPitch, true);
});

test('partition de référence : valide au parseur canonique, groove continu et break unique', () => {
  const r = parseAndValidateArrangementScore(REFERENCE);
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const score = r.score;
  const cues = score.timeline;
  assert.deepEqual(cues.map((c) => c.bar), [1, 9, 49, 57, 81, 89], 'grille de mesures radio');
  assert.equal(score.masterBpm, 116.5);
  assert.equal(score.deckB?.entryBar, 9, 'intro courte : voix dès M9');
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'vocal-lead');
  // Groove CONTINU : tous les repères portent le socle complet.
  for (const cue of cues) {
    assert.deepEqual(cue.deckA, ['drums', 'bass', 'other'], `M${cue.bar} : socle complet et continu`);
  }
  // Un seul repère sans voix : le break M49.
  const silent = cues.filter((c) => c.deckB.length === 0).map((c) => c.bar);
  assert.deepEqual(silent, [1, 49], 'intro M1 et break M49 seulement');
  assert.equal(silent.length, 2);
  // Finale : voix conservée + LPF de sortie douce.
  const finale = cues.at(-1)!;
  assert.equal(finale.bar, 89);
  assert.deepEqual(finale.deckB, ['vocals'], 'la voix reste jusqu’à la sortie douce');
  assert.deepEqual(finale.filterA, { type: 'lpf', freqHz: 1600, rampBeats: 16 });
  assert.ok(finale.filterA!.rampBeats! <= 16, 'rampe ≤ 16 (contrat)');
  // Aucune voix de socle.
  assert.equal(cues.filter((c) => c.deckA.includes('vocals')).length, 0);
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 2050, duckGainDb: -3.0, duckQ: 1.2, hpfHz: { A: 115, B: 115 } });
});

test('partition d’amorçage embarquée : identique à la référence, télémétrie déclarée', () => {
  assert.ok(entry, 'partition d’amorçage absente de bootstrap_scores.json');
  assert.deepEqual(
    JSON.parse(JSON.stringify(entry!.score)),
    JSON.parse(JSON.stringify(JSON.parse(REFERENCE))),
    'l’entrée embarquée reflète exactement la partition de référence'
  );
  assert.equal(entry!.deckA?.camelot, '7B');
  assert.equal(entry!.deckB?.camelot, '7A');
  assert.equal(entry!.deckA?.bpm, 116.5, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre de la voix n’est pas sourcé → absent');
  assert.ok(parseAndValidateArrangementScore(JSON.stringify(entry!.score)).ok, 'partition embarquée exploitable');
});

test('câblage : règles, amorçage, rôles, détection et entrée M9 côté Rust/export', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'));
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.equal(BOOT.filter((b) => b.specialty === SPECIALTY).length, 1, 'une seule partition pour la spécialité');
  const chef = read('../src-tauri/src/chef_llm.rs');
  assert.ok(chef.includes('"sophistipop-synthpop80s-radio-groove" => ("rhythmic-bed", "vocal-lead")'), 'rôles du Chef d’Orchestre');
  assert.ok(chef.includes('return "sophistipop-synthpop80s-radio-groove".to_string();'), 'détection embarquée côté Rust');
  assert.ok(chef.includes('"sophistipop-synthpop80s-radio-groove" => "club-blend"'), 'archétype club/dance');
  assert.ok(
    chef.indexOf('return "deep-progressive-hypnotic-layering".to_string()') <
      chef.indexOf('return "sophistipop-synthpop80s-radio-groove".to_string()'),
    'la branche deep-layering précède la branche radio (miroir de l’ordre TS)'
  );
  assert.ok(/specialty == "sophistipop-synthpop80s-radio-groove" \{\s*\r?\n\s*9/.test(chef), 'entry_bar = 9 (intro courte)');
});