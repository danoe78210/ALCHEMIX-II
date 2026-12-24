// ALC-397 : spécialité « ballade cinématique × hymne electro-rock » intégrée nativement — règle
// métier embarquée, partition de référence MashupArrangementScore v1.0 et câblage de l'export.
// Lancement : node --import ./tests/loader.mjs --test tests/cinematicBalladSpecialty.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'cinematic-ballad-anthem-drop';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/cinematic-ballad-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : cinematic-ballad-anthem-drop présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive fournie');
  for (const motif of [/Cinématique \/ Electro-Rock dramatique/i, /mode mineur/i, /1 950 Hz/, /M89–M96/]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : mineur strict, 102–114 BPM, écart ≤ 4 %, DSP Vocal Pocket Cinématique', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.equal(cond.minorHarmony, true, 'mode mineur exigé');
  assert.equal(cond.camelotInterval, 0);
  assert.equal(cond.camelotRelative, true);
  assert.deepEqual(cond.bpmRange, [102, 114]);
  assert.equal(cond.tempoTolerancePct, 4);
  assert.equal(cond.vocalActivityVoiceLower, 0.25);
  assert.equal(dsp.vocalHighpassHz, 115, 'passe-haut 115 Hz');
  assert.equal(dsp.duckTarget, 'A.other');
  assert.equal(dsp.duckFreqHz, 1950);
  assert.equal(dsp.duckGainDb, -3.5);
  assert.equal(dsp.duckQ, 1.2);
  assert.equal(dsp.prologueBars, 8);
  assert.equal(dsp.verseBars, 12, 'couplet 1 de 12 mesures');
  assert.equal(dsp.refrainBars, 12, 'drop refrain 1 de 12 mesures');
  assert.equal(dsp.respiteBars, 8);
  assert.equal(dsp.cycleBars, 24);
  assert.equal(dsp.climaxBars, 24);
  assert.equal(dsp.outroBars, 8);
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
  assert.deepEqual(cues.map((c) => c.bar), [1, 9, 21, 33, 41, 65, 89], 'grille de mesures');
  assert.equal(score.masterBpm, 108.0);
  assert.equal(score.deckB?.entryBar, 9, 'couplet 1 en apesanteur dès M9');
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'vocal-lead');
  // Prologue nu, filtré, sans voix.
  assert.deepEqual(cues[0].deckA, ['other']);
  assert.deepEqual(cues[0].deckB, []);
  assert.deepEqual(cues[0].filterA, { type: 'lpf', freqHz: 1500, rampBeats: 16 });
  // Couplet 1 : voix B SANS batterie ni basse.
  const verse = cues.find((c) => c.bar === 9)!;
  assert.deepEqual(verse.deckA, ['other'], 'couplet 1 sans batterie ni basse');
  assert.deepEqual(verse.deckB, ['vocals']);
  assert.deepEqual(verse.filterA, { type: 'none', freqHz: 16000, rampBeats: 4 });
  // Drop refrain 1 : explosion complète.
  const drop = cues.find((c) => c.bar === 21)!;
  assert.deepEqual(drop.deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(drop.deckB, ['vocals']);
  // Respiration instrumentale sans voix.
  const respite = cues.find((c) => c.bar === 33)!;
  assert.deepEqual(respite.deckB, []);
  assert.deepEqual(respite.deckA, ['drums', 'bass', 'other']);
  // Groove maintenu jusqu'à M88, puis épilogue nu (coupure nette de la batterie).
  for (const bar of [41, 65]) {
    const cue = cues.find((c) => c.bar === bar)!;
    assert.deepEqual(cue.deckA, ['drums', 'bass', 'other']);
    assert.deepEqual(cue.deckB, ['vocals']);
  }
  const outro = cues.at(-1)!;
  assert.equal(outro.bar, 89);
  assert.deepEqual(outro.deckA, ['other'], 'coupure nette de la batterie');
  assert.deepEqual(outro.deckB, []);
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 950, rampBeats: 16 });
  assert.ok(outro.filterA!.rampBeats! <= 16, 'rampe ≤ 16 (contrat)');
  // Aucune voix de socle, aucun duo vocal, EQ de la règle.
  assert.equal(cues.filter((c) => c.deckA.includes('vocals')).length, 0);
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 1950, duckGainDb: -3.5, duckQ: 1.2, hpfHz: { A: 115, B: 115 } });
});

test('partition d’amorçage embarquée : identique à la référence, télémétrie déclarée', () => {
  assert.ok(entry, 'partition d’amorçage absente de bootstrap_scores.json');
  assert.deepEqual(
    JSON.parse(JSON.stringify(entry!.score)),
    JSON.parse(JSON.stringify(JSON.parse(REFERENCE))),
    'l’entrée embarquée reflète exactement la partition de référence'
  );
  assert.equal(entry!.deckA?.camelot, '5A');
  assert.equal(entry!.deckB?.camelot, '5A');
  assert.equal(entry!.deckA?.bpm, 108.0, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre de la voix B n’est pas sourcé → absent');
  assert.ok(parseAndValidateArrangementScore(JSON.stringify(entry!.score)).ok, 'partition embarquée exploitable');
});

test('câblage : règles, amorçage, rôles, détection et archétype côté Rust/export', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'));
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.equal(BOOT.filter((b) => b.specialty === SPECIALTY).length, 1, 'une seule partition pour la spécialité');
  const chef = read('../src-tauri/src/chef_llm.rs');
  assert.ok(chef.includes('"cinematic-ballad-anthem-drop" => ("rhythmic-bed", "vocal-lead")'), 'rôles du Chef d’Orchestre');
  assert.ok(chef.includes('return "cinematic-ballad-anthem-drop".to_string();'), 'détection embarquée côté Rust');
  assert.ok(chef.includes('"cinematic-ballad-anthem-drop" => "acapella-drop"'), 'archétype couplet nu → drop');
});