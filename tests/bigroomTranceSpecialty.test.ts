// ALC-398 : spécialité « big room × trance breakdown theme-swap » intégrée nativement — règle métier
// embarquée, partition de référence MashupArrangementScore v1.0 et câblage de l'export.
// Lancement : node --import ./tests/loader.mjs --test tests/bigroomTranceSpecialty.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'bigroom-trance-breakdown-theme-swap';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/bigroom-trance-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : bigroom-trance-breakdown-theme-swap présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive fournie');
  for (const motif of [/Big Room/i, /INSTRUMENTAL/i, /140 Hz/, /±1 quinte/, /M81–M96/]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : instrumental, mineur strict, ≤ 1 quinte, 124–132 BPM, écart ≤ 7 %', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.equal(cond.instrumental, true, 'partition instrumentale déclarée');
  assert.equal(cond.minorHarmony, true);
  assert.equal(cond.camelotInterval, 1, '0 ou ±1 quinte');
  assert.deepEqual(cond.bpmRange, [124, 132]);
  assert.equal(cond.tempoTolerancePct, 7, 'tolérance élargie à 7 %');
  assert.equal(dsp.themeHighpassHz, 140, 'passe-haut 140 Hz sur B.other');
  assert.equal(dsp.duckTarget, 'A.other');
  assert.equal(dsp.duckFreqHz, 1800);
  assert.equal(dsp.duckGainDb, -3.0);
  assert.equal(dsp.duckQ, 1.2);
  assert.equal(dsp.introBars, 16);
  assert.equal(dsp.breakdownBars, 16);
  assert.equal(dsp.dropBars, 16);
  assert.equal(dsp.outroBars, 16);
  assert.equal(dsp.breakdownLpfHz, 1200);
  assert.ok(Number(dsp.breakdownLpfRampBeats) <= 16, 'rampe de montée ≤ 16 temps (contrat)');
  assert.equal(dsp.keyLock, true);
  assert.equal(dsp.preservesPitch, true);
});

test('partition de référence : valide au parseur canonique et fidèle à la dramaturgie', () => {
  const r = parseAndValidateArrangementScore(REFERENCE);
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const score = r.score;
  const cues = score.timeline;
  assert.deepEqual(cues.map((c) => c.bar), [1, 17, 33, 49, 65, 81], 'grille de mesures en blocs de 16');
  assert.equal(score.masterBpm, 128.0);
  assert.equal(score.deckB?.entryBar, 17, 'injection du thème au premier breakdown');
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'theme', 'Platine B = thème, pas voix');
  // Intro et outro : socle complet, thème fermé.
  assert.deepEqual(cues[0].deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(cues[0].deckB, []);
  // Breakdowns : batterie + basse coupées, `other` des deux côtés, LPF de montée.
  for (const bar of [17, 49]) {
    const cue = cues.find((c) => c.bar === bar)!;
    assert.deepEqual(cue.deckA, ['other'], `M${bar} : batterie et basse coupées`);
    assert.deepEqual(cue.deckB, ['other'], `M${bar} : thème B injecté`);
    assert.deepEqual(cue.filterA, { type: 'lpf', freqHz: 1200, rampBeats: 16 });
  }
  // Drops : thème coupé net, socle complet, filtre à plat.
  for (const bar of [33, 65]) {
    const cue = cues.find((c) => c.bar === bar)!;
    assert.deepEqual(cue.deckA, ['drums', 'bass', 'other'], `M${bar} : A frappe seul`);
    assert.deepEqual(cue.deckB, [], `M${bar} : thème coupé net`);
    assert.deepEqual(cue.filterA, { type: 'none', freqHz: 16000, rampBeats: 1 });
  }
  // Outro club sur A.
  const outro = cues.at(-1)!;
  assert.equal(outro.bar, 81);
  assert.deepEqual(outro.deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(outro.deckB, []);
  // Jamais de voix dans cette partition.
  assert.equal(cues.filter((c) => c.deckA.includes('vocals') || c.deckB.includes('vocals')).length, 0);
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 1800, duckGainDb: -3.0, duckQ: 1.2, hpfHz: { A: 140, B: 140 } });
});

test('partition d’amorçage embarquée : identique à la référence, télémétrie déclarée', () => {
  assert.ok(entry, 'partition d’amorçage absente de bootstrap_scores.json');
  assert.deepEqual(
    JSON.parse(JSON.stringify(entry!.score)),
    JSON.parse(JSON.stringify(JSON.parse(REFERENCE))),
    'l’entrée embarquée reflète exactement la partition de référence'
  );
  assert.equal(entry!.deckA?.camelot, '4A');
  assert.equal(entry!.deckB?.camelot, '4A');
  assert.equal(entry!.deckA?.bpm, 128.0, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre du thème n’est pas sourcé → absent');
  assert.ok(parseAndValidateArrangementScore(JSON.stringify(entry!.score)).ok, 'partition embarquée exploitable');
});

test('câblage : règles, amorçage, rôles, détection et entrée M17 côté Rust/export', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'));
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.equal(BOOT.filter((b) => b.specialty === SPECIALTY).length, 1, 'une seule partition pour la spécialité');
  const chef = read('../src-tauri/src/chef_llm.rs');
  assert.ok(chef.includes('"bigroom-trance-breakdown-theme-swap" => ("rhythmic-bed", "theme")'), 'rôles du Chef d’Orchestre (thème)');
  assert.ok(chef.includes('return "bigroom-trance-breakdown-theme-swap".to_string();'), 'détection embarquée côté Rust');
  assert.ok(/specialty == "bigroom-trance-breakdown-theme-swap" \{\s*\r?\n\s*17/.test(chef), 'entry_bar = 17 (intro de 16 mesures)');
});