// ALC-400 : spécialité « deep / progressive house hypnotique × vocalises éthérées » — règle métier
// embarquée, partition de référence MashupArrangementScore v1.0 et câblage de l'export.
// Lancement : node --import ./tests/loader.mjs --test tests/deepLayeringSpecialty.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'deep-progressive-hypnotic-layering';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/deep-layering-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : deep-progressive-hypnotic-layering présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive fournie');
  for (const motif of [/Deep \/ Melodic Progressive House/i, /mode mineur/i, /±1 quinte/, /130 Hz/, /M89–M96/]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : mineur strict, ≤ 1 quinte, 116–124 BPM, écart ≤ 4 %, Fusion Soyeuse douce', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.equal(cond.minorHarmony, true);
  assert.equal(cond.camelotInterval, 1, '0 ou ±1 quinte');
  assert.deepEqual(cond.bpmRange, [116, 124]);
  assert.equal(cond.tempoTolerancePct, 4);
  assert.equal(cond.vocalActivityVoiceLower, 0.25);
  assert.equal(dsp.vocalHighpassHz, 130, 'passe-haut 130 Hz sur B.vocals');
  assert.equal(dsp.duckTarget, 'A.other');
  assert.equal(dsp.duckFreqHz, 2200);
  assert.equal(dsp.duckGainDb, -2.5, 'creux DOUX');
  assert.equal(dsp.duckQ, 1.1, 'Q large — fondre sans coupure');
  assert.equal(dsp.introBars, 8);
  assert.equal(dsp.grooveRiseBars, 16);
  assert.equal(dsp.grooveBars, 16);
  assert.equal(dsp.vocalLayerBars, 32);
  assert.equal(dsp.descentBars, 16);
  assert.equal(dsp.outroBars, 8);
  assert.equal(dsp.totalBars, 96, 'slow-burn : 96 mesures');
  assert.ok(Number(dsp.introLpfRampBeats) <= 16 && Number(dsp.outroLpfRampBeats) <= 16, 'rampes ≤ 16 temps (contrat)');
  assert.equal(dsp.keyLock, true);
  assert.equal(dsp.preservesPitch, true);
});

test('partition de référence : valide au parseur canonique et fidèle à la dramaturgie', () => {
  const r = parseAndValidateArrangementScore(REFERENCE);
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const score = r.score;
  const cues = score.timeline;
  assert.deepEqual(cues.map((c) => c.bar), [1, 9, 25, 41, 73, 89], 'grille de mesures');
  assert.equal(score.masterBpm, 120.0);
  assert.equal(score.deckB?.entryBar, 41, 'injection tardive des vocalises');
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'vocal-lead');
  // Intro filtrée nue, sans batterie.
  assert.deepEqual(cues[0].deckA, ['other']);
  assert.deepEqual(cues[0].filterA, { type: 'lpf', freqHz: 1200, rampBeats: 16 });
  // Groove installé sans voix sur 32 mesures, batterie présente dès M9.
  for (const bar of [9, 25]) {
    const cue = cues.find((c) => c.bar === bar)!;
    assert.deepEqual(cue.deckA, ['drums', 'bass', 'other']);
    assert.deepEqual(cue.deckB, [], `M${bar} : installation sans voix`);
  }
  // Climax éthéré M41–M72 : voix B + socle complet (batterie jamais coupée).
  const layer = cues.find((c) => c.bar === 41)!;
  assert.deepEqual(layer.deckA, ['drums', 'bass', 'other'], 'batterie conservée pendant les vocalises');
  assert.deepEqual(layer.deckB, ['vocals']);
  // Descente M73 puis outro nue M89.
  const descent = cues.find((c) => c.bar === 73)!;
  assert.deepEqual(descent.deckB, [], 'voix retirée');
  assert.deepEqual(descent.deckA, ['drums', 'bass', 'other']);
  const outro = cues.at(-1)!;
  assert.equal(outro.bar, 89);
  assert.deepEqual(outro.deckA, ['other'], 'strip-down sur les nappes filtrées');
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 900, rampBeats: 16 });
  assert.ok(outro.filterA!.rampBeats! <= 16, 'rampe ≤ 16 (contrat)');
  // Aucune voix de socle, EQ de la règle.
  assert.equal(cues.filter((c) => c.deckA.includes('vocals')).length, 0);
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 2200, duckGainDb: -2.5, duckQ: 1.1, hpfHz: { A: 130, B: 130 } });
});

test('partition d’amorçage embarquée : identique à la référence, télémétrie déclarée', () => {
  assert.ok(entry, 'partition d’amorçage absente de bootstrap_scores.json');
  assert.deepEqual(
    JSON.parse(JSON.stringify(entry!.score)),
    JSON.parse(JSON.stringify(JSON.parse(REFERENCE))),
    'l’entrée embarquée reflète exactement la partition de référence'
  );
  assert.equal(entry!.deckA?.camelot, '7A');
  assert.equal(entry!.deckB?.camelot, '7A');
  assert.equal(entry!.deckA?.bpm, 120.0, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre des vocalises n’est pas sourcé → absent');
  assert.ok(parseAndValidateArrangementScore(JSON.stringify(entry!.score)).ok, 'partition embarquée exploitable');
});

test('câblage : règles, amorçage, rôles, détection et entrée M41 côté Rust/export', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'));
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.equal(BOOT.filter((b) => b.specialty === SPECIALTY).length, 1, 'une seule partition pour la spécialité');
  const chef = read('../src-tauri/src/chef_llm.rs');
  assert.ok(chef.includes('"deep-progressive-hypnotic-layering" => ("rhythmic-bed", "vocal-lead")'), 'rôles du Chef d’Orchestre');
  assert.ok(chef.includes('return "deep-progressive-hypnotic-layering".to_string();'), 'détection embarquée côté Rust');
  assert.ok(chef.includes('"deep-progressive-hypnotic-layering" => "club-blend"'), 'archétype club/dance');
  assert.ok(/specialty == "deep-progressive-hypnotic-layering" \{\s*\r?\n\s*41/.test(chef), 'entry_bar = 41 (couche vocale tardive)');
});