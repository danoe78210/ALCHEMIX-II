// ALC-402 : spécialité « breakbeat / trip-hop × voix funk-soul » — règle métier embarquée, partition
// de référence MashupArrangementScore v1.0 et câblage de l'export.
// Lancement : node --import ./tests/loader.mjs --test tests/breakbeatFunkSpecialty.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'breakbeat-french-funk-soul-groove';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/breakbeat-funk-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : breakbeat-french-funk-soul-groove présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive fournie');
  for (const motif of [/Breakbeat \/ Hip-Hop organique/i, /mode mineur/i, /1 900 Hz/, /M33–M36/, /M73–M80/]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : mineur strict, 92–102 BPM, écart ≤ 4 %, Vocal Pocket Funk', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.equal(cond.minorHarmony, true);
  assert.equal(cond.camelotInterval, 0);
  assert.equal(cond.camelotRelative, true);
  assert.deepEqual(cond.bpmRange, [92, 102]);
  assert.equal(cond.tempoTolerancePct, 4);
  assert.equal(cond.vocalActivityVoiceLower, 0.25);
  assert.equal(dsp.vocalHighpassHz, 115, 'passe-haut 115 Hz sur B.vocals');
  assert.equal(dsp.duckTarget, 'A.other');
  assert.equal(dsp.duckFreqHz, 1900);
  assert.equal(dsp.duckGainDb, -3.0);
  assert.equal(dsp.duckQ, 1.2);
  assert.equal(dsp.introBars, 8);
  assert.equal(dsp.cycle1Bars, 24);
  assert.equal(dsp.cycle2Bars, 20);
  assert.equal(dsp.cycle3Bars, 12);
  assert.equal(dsp.microBreakBars, 4, 'micro-breaks percussifs de 4 mesures');
  assert.equal(dsp.bridgeBars, 8);
  assert.equal(dsp.climaxBars, 8);
  assert.equal(dsp.outroBars, 8);
  assert.equal(dsp.bridgeHpfHz, 220, 'pont aéré : HPF 220 Hz');
  assert.equal(dsp.totalBars, 96);
  assert.ok(Number(dsp.outroLpfRampBeats) <= 16, 'rampe ≤ 16 temps (contrat de partition)');
  assert.equal(dsp.keyLock, true);
  assert.equal(dsp.preservesPitch, true);
});

test('partition de référence : valide au parseur canonique, micro-breaks et pont conformes', () => {
  const r = parseAndValidateArrangementScore(REFERENCE);
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const score = r.score;
  const cues = score.timeline;
  assert.deepEqual(cues.map((c) => c.bar), [1, 9, 33, 37, 57, 61, 73, 81, 89], 'grille de mesures');
  assert.equal(score.masterBpm, 97.0);
  assert.equal(score.deckB?.entryBar, 9, 'voix Funk-Soul dès M9');
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'vocal-lead');
  // Intro et outro sans voix.
  assert.deepEqual(cues[0].deckB, []);
  assert.deepEqual(cues.at(-1)!.deckB, []);
  // Micro-breaks percussifs secs : batterie + basse, sans voix ni `other`.
  for (const bar of [33, 57]) {
    const cue = cues.find((c) => c.bar === bar)!;
    assert.deepEqual(cue.deckA, ['drums', 'bass'], `M${bar} : micro-break sec (sans \`other\`)`);
    assert.deepEqual(cue.deckB, [], `M${bar} : sans voix`);
  }
  // Pont aéré : batterie + other filtré, sans basse ni voix.
  const bridge = cues.find((c) => c.bar === 73)!;
  assert.deepEqual(bridge.deckA, ['drums', 'other'], 'la basse disparaît au pont');
  assert.deepEqual(bridge.deckB, []);
  assert.deepEqual(bridge.filterA, { type: 'hpf', freqHz: 220, rampBeats: 4 });
  // Climax : socle complet + voix, filtre à plat.
  const climax = cues.find((c) => c.bar === 81)!;
  assert.deepEqual(climax.deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(climax.deckB, ['vocals']);
  assert.deepEqual(climax.filterA, { type: 'none', freqHz: 16000, rampBeats: 1 });
  // Outro filtrée.
  const outro = cues.at(-1)!;
  assert.deepEqual(outro.deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 1400, rampBeats: 16 });
  assert.ok(outro.filterA!.rampBeats! <= 16, 'rampe ≤ 16 (contrat)');
  // Aucune voix de socle ; EQ de la règle.
  assert.equal(cues.filter((c) => c.deckA.includes('vocals')).length, 0);
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 1900, duckGainDb: -3.0, duckQ: 1.2, hpfHz: { A: 115, B: 115 } });
});

test('partition d’amorçage embarquée : identique à la référence, télémétrie déclarée', () => {
  assert.ok(entry, 'partition d’amorçage absente de bootstrap_scores.json');
  assert.deepEqual(
    JSON.parse(JSON.stringify(entry!.score)),
    JSON.parse(JSON.stringify(JSON.parse(REFERENCE))),
    'l’entrée embarquée reflète exactement la partition de référence'
  );
  assert.equal(entry!.deckA?.camelot, '9A');
  assert.equal(entry!.deckB?.camelot, '9A');
  assert.equal(entry!.deckA?.bpm, 97.0, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre de la voix n’est pas sourcé → absent');
  assert.ok(parseAndValidateArrangementScore(JSON.stringify(entry!.score)).ok, 'partition embarquée exploitable');
});

test('câblage : règles, amorçage, rôles, détection avant l’ambient-drop et entrée M9', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'));
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.equal(BOOT.filter((b) => b.specialty === SPECIALTY).length, 1, 'une seule partition pour la spécialité');
  const chef = read('../src-tauri/src/chef_llm.rs');
  assert.ok(chef.includes('"breakbeat-french-funk-soul-groove" => ("rhythmic-bed", "vocal-lead")'), 'rôles du Chef d’Orchestre');
  assert.ok(chef.includes('return "breakbeat-french-funk-soul-groove".to_string();'), 'détection embarquée côté Rust');
  assert.ok(chef.includes('"breakbeat-french-funk-soul-groove" => "club-blend"'), 'archétype club/dance');
  assert.ok(
    chef.indexOf('return "breakbeat-french-funk-soul-groove".to_string()') <
      chef.indexOf('return "ambient-downtempo-dub-breaks".to_string()'),
    'la branche breakbeat précède l’ambient-drop (miroir de l’ordre TS)'
  );
});