// ALC-403 : spécialité « soft-rock / pop 80s wall-of-sound × passation finale » — règle métier
// embarquée, partition de référence MashupArrangementScore v1.0 et câblage de l'export.
// Lancement : node --import ./tests/loader.mjs --test tests/softrockHandoverSpecialty.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'softrock80s-wallofsound-finale-handover';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/softrock-handover-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : softrock80s-wallofsound-finale-handover présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive fournie');
  for (const motif of [/mode majeur/i, /A\.vocals pour le grand final/i, /2 000 Hz/, /M65–M72/, /Zéro chevauchement/]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : majeur strict, 102–112 BPM, écart ≤ 4 %, zéro chevauchement des voix', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.equal(cond.majorHarmony, true);
  assert.equal(cond.camelotInterval, 0);
  assert.equal(cond.camelotRelative, true);
  assert.deepEqual(cond.bpmRange, [102, 112]);
  assert.equal(cond.tempoTolerancePct, 4);
  assert.equal(cond.vocalActivityVoiceLower, 0.25, 'voix B forte');
  assert.equal(cond.vocalActivityBedLower, 0.25, 'refrain chanté fort côté A (voix réservée au final)');
  assert.equal(cond.zeroVocalOverlap, true, 'A.vocals et B.vocals jamais simultanées');
  assert.equal(dsp.vocalHighpassHz, 115, 'passe-haut 115 Hz sur les DEUX voix');
  assert.equal(dsp.vocalHighpassScope, 'both');
  assert.equal(dsp.duckTarget, 'A.other');
  assert.equal(dsp.duckFreqHz, 2000);
  assert.equal(dsp.duckGainDb, -3.0);
  assert.equal(dsp.duckQ, 1.2);
  assert.equal(dsp.entryBar, 1, 'hook-first : la voix B attaque à M1');
  assert.equal(dsp.hookBars, 8);
  assert.equal(dsp.cycle1Bars, 32);
  assert.equal(dsp.cycle2Bars, 24);
  assert.equal(dsp.pivotBars, 8, 'sas instrumental pur de 8 mesures');
  assert.equal(dsp.finaleBars, 24);
  assert.equal(dsp.outroBars, 8);
  assert.equal(dsp.finaleEntryBar, 73, 'passation finale = M73');
  assert.equal(dsp.outroLpfHz, 1500);
  assert.equal(dsp.totalBars, 104);
  assert.ok(Number(dsp.outroLpfRampBeats) <= 16, 'rampe ≤ 16 temps (contrat de partition)');
  assert.equal(dsp.keyLock, true);
  assert.equal(dsp.preservesPitch, true);
});

test('partition de référence : valide au parseur canonique, hook-first et passation conformes', () => {
  const r = parseAndValidateArrangementScore(REFERENCE);
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const score = r.score;
  const cues = score.timeline;
  assert.deepEqual(cues.map((c) => c.bar), [1, 9, 41, 65, 73, 97], 'grille de mesures');
  assert.equal(score.masterBpm, 107.0);
  assert.equal(score.deckB?.entryBar, 1, 'ouverture in medias res : entryBar = 1');
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'vocal-lead');
  // Le socle tourne dès M1 avec la voix B posée dessus.
  const opening = cues[0];
  assert.deepEqual(opening.deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(opening.deckB, ['vocals']);
  // `A.vocals` n'apparaît qu'à partir du repère M73 (passation finale).
  assert.deepEqual(
    cues.filter((c) => c.deckA.includes('vocals')).map((c) => c.bar),
    [73, 97],
    'A.vocals réservée au grand final et à l’outro'
  );
  // Zéro chevauchement : aucun repère ne porte A.vocals ET B.vocals.
  for (const cue of cues) {
    assert.equal(
      cue.deckA.includes('vocals') && cue.deckB.includes('vocals'),
      false,
      `M${cue.bar} : A.vocals et B.vocals simultanées interdites`
    );
  }
  // Sas pivot : socle complet, aucune voix.
  const pivot = cues.find((c) => c.bar === 65)!;
  assert.deepEqual(pivot.deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(pivot.deckB, [], 'sas instrumental pur : aucune voix');
  // Outro : voix A conservée jusqu'au fondu + LPF.
  const outro = cues.at(-1)!;
  assert.equal(outro.bar, 97);
  assert.deepEqual(outro.deckA, ['drums', 'bass', 'other', 'vocals']);
  assert.deepEqual(outro.deckB, []);
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 1500, rampBeats: 16 });
  assert.ok(outro.filterA!.rampBeats! <= 16, 'rampe ≤ 16 (contrat)');
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 2000, duckGainDb: -3.0, duckQ: 1.2, hpfHz: { A: 115, B: 115 } });
});

test('partition d’amorçage embarquée : identique à la référence, télémétrie déclarée', () => {
  assert.ok(entry, 'partition d’amorçage absente de bootstrap_scores.json');
  assert.deepEqual(
    JSON.parse(JSON.stringify(entry!.score)),
    JSON.parse(JSON.stringify(JSON.parse(REFERENCE))),
    'l’entrée embarquée reflète exactement la partition de référence'
  );
  assert.equal(entry!.deckA?.camelot, '10B');
  assert.equal(entry!.deckB?.camelot, '10B');
  assert.equal(entry!.deckA?.bpm, 107.0, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre de la voix n’est pas sourcé → absent');
  assert.ok(parseAndValidateArrangementScore(JSON.stringify(entry!.score)).ok, 'partition embarquée exploitable');
});

test('câblage : règles, amorçage, rôles, archétype ajouté au catalogue et précédence avant pop-rock', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'));
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.equal(BOOT.filter((b) => b.specialty === SPECIALTY).length, 1, 'une seule partition pour la spécialité');
  const chef = read('../src-tauri/src/chef_llm.rs');
  assert.ok(chef.includes('"softrock80s-wallofsound-finale-handover" => ("rhythmic-bed", "vocal-lead")'), 'rôles du Chef d’Orchestre');
  assert.ok(chef.includes('return "softrock80s-wallofsound-finale-handover".to_string();'), 'détection embarquée côté Rust');
  assert.ok(chef.includes('"softrock80s-wallofsound-finale-handover" => "finale-handover"'), 'archétype dédié');
  assert.ok(
    chef.includes('- finale-handover : la voix du socle prend définitivement le relais pour le grand final.'),
    'l’archétype est déclaré dans le catalogue des archétypes du prompt'
  );
  assert.ok(
    chef.indexOf('return "softrock80s-wallofsound-finale-handover".to_string()') <
      chef.indexOf('return "pop-rock".to_string()'),
    'la branche wall-of-sound précède l’heuristique de genre pop-rock (miroir de l’ordre TS)'
  );
  assert.ok(
    chef.indexOf('return "softrock80s-wallofsound-finale-handover".to_string()') <
      chef.indexOf('return "vocal-cameo-midtempo".to_string()'),
    'la branche wall-of-sound précède le pont caméo'
  );
});