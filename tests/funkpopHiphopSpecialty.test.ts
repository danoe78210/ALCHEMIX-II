// ALC-404 : spécialité « funk-pop 80s × hip-hop / rap 90s » — règle métier embarquée, partition de
// référence MashupArrangementScore v1.0 et câblage de l'export.
// Lancement : node --import ./tests/loader.mjs --test tests/funkpopHiphopSpecialty.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'funkpop80s-hiphop90s-hook-duet';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/funkpop-hiphop-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : funkpop80s-hiphop90s-hook-duet présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive fournie');
  for (const motif of [/socle Funk-Pop 80s binaire/i, /±1 quinte ou relatif/i, /1 950 Hz/, /M65–M72/, /call-response/]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : harmonie ≤ ±1 pas, 112–120 BPM, écart ≤ 7 %, creux limité aux couplets rap', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.equal(cond.camelotInterval, 1, '0 quinte ou ±1 quinte');
  assert.equal(cond.camelotRelative, true);
  assert.deepEqual(cond.bpmRange, [112, 120]);
  assert.equal(cond.tempoTolerancePct, 7);
  assert.equal(cond.vocalActivityVoiceLower, 0.25);
  assert.equal(cond.vocalActivityBedLower, 0.25, 'A.vocals intervient en appel-réponse');
  assert.equal(cond.callResponseArchetype, true, 'archétype appel-réponse imposé');
  assert.equal(dsp.vocalHighpassHz, 115, 'passe-haut 115 Hz sur B.vocals');
  assert.equal(dsp.duckTarget, 'A.other');
  assert.equal(dsp.duckFreqHz, 1950);
  assert.equal(dsp.duckGainDb, -3.5);
  assert.equal(dsp.duckQ, 1.2);
  assert.equal(dsp.duckScope, 'rap-verses', 'le creux ne s’arme que sur les couplets rap');
  assert.equal(dsp.introBars, 8);
  assert.equal(dsp.hookBars, 16);
  assert.equal(dsp.rapVerseBars, 16);
  assert.equal(dsp.refrainBars, 8);
  assert.equal(dsp.danceBreakBars, 8, 'dance break percussif de 8 mesures');
  assert.equal(dsp.danceBreakHpfHz, 200, 'dance break : HPF 200 Hz');
  assert.equal(dsp.climaxBars, 24);
  assert.equal(dsp.outroBars, 8);
  assert.equal(dsp.totalBars, 104);
  assert.ok(Number(dsp.outroLpfRampBeats) <= 16, 'rampe ≤ 16 temps (contrat de partition)');
  assert.equal(dsp.keyLock, true);
  assert.equal(dsp.preservesPitch, true);
});

test('partition de référence : valide au parseur canonique, appel-réponse et dance break conformes', () => {
  const r = parseAndValidateArrangementScore(REFERENCE);
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const score = r.score;
  const cues = score.timeline;
  assert.deepEqual(cues.map((c) => c.bar), [1, 9, 25, 41, 49, 65, 73, 97], 'grille de mesures');
  assert.equal(score.masterBpm, 115.5);
  assert.equal(score.deckB?.entryBar, 9, 'le flow rap entre à M9');
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'vocal-lead');
  // Intro sans voix.
  assert.deepEqual(cues[0].deckB, []);
  assert.ok(!cues[0].deckA.includes('vocals'));
  // Blocs d'appel-réponse : deux voix simultanées ouvertes (hook, refrain 2, climax, outro).
  const both = cues.filter((c) => c.deckA.includes('vocals') && c.deckB.includes('vocals')).map((c) => c.bar);
  assert.deepEqual(both, [9, 41, 73, 97], 'appel-réponse sur hook, refrain 2, climax et outro');
  // Couplets rap : A.vocals coupée, flow B seul.
  const aSilent = cues.filter((c) => c.deckB.includes('vocals') && !c.deckA.includes('vocals')).map((c) => c.bar);
  assert.deepEqual(aSilent, [25, 49, 65], 'couplets rap isolés puis dance break : A.vocals coupée');
  const raps = [25, 49].every((bar) => cues.find((c) => c.bar === bar)!.deckA.join() === 'drums,bass,other');
  assert.equal(raps, true, 'couplets rap sur le groove sec complet');
  // Dance break : batterie + basse seules, `other` retiré, voice B conservée.
  const brk = cues.find((c) => c.bar === 65)!;
  assert.deepEqual(brk.deckA, ['drums', 'bass'], 'A.other retiré du dance break');
  assert.deepEqual(brk.deckB, ['vocals']);
  assert.deepEqual(brk.filterA, { type: 'hpf', freqHz: 200, rampBeats: 4 });
  // Climax et outro : socle complet + voix A et B, filtres conformes.
  const climax = cues.find((c) => c.bar === 73)!;
  assert.deepEqual(climax.deckA, ['drums', 'bass', 'other', 'vocals']);
  assert.deepEqual(climax.filterA, { type: 'none', freqHz: 16000, rampBeats: 1 });
  const outro = cues.at(-1)!;
  assert.equal(outro.bar, 97);
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 1500, rampBeats: 16 });
  assert.ok(outro.filterA!.rampBeats! <= 16, 'rampe ≤ 16 (contrat)');
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 1950, duckGainDb: -3.5, duckQ: 1.2, hpfHz: { A: 115, B: 115 } });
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
  assert.equal(entry!.deckA?.bpm, 115.5, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre de la voix n’est pas sourcé → absent');
  assert.ok(parseAndValidateArrangementScore(JSON.stringify(entry!.score)).ok, 'partition embarquée exploitable');
});

test('câblage : règles, amorçage, rôles, archétype appel-réponse et précédence avant les heuristiques', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'));
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.equal(BOOT.filter((b) => b.specialty === SPECIALTY).length, 1, 'une seule partition pour la spécialité');
  const chef = read('../src-tauri/src/chef_llm.rs');
  assert.ok(chef.includes('"funkpop80s-hiphop90s-hook-duet" => ("rhythmic-bed", "vocal-lead")'), 'rôles du Chef d’Orchestre');
  assert.ok(chef.includes('return "funkpop80s-hiphop90s-hook-duet".to_string();'), 'détection embarquée côté Rust');
  assert.ok(chef.includes('"funkpop80s-hiphop90s-hook-duet" => "call-response"'), 'archétype appel-réponse');
  assert.ok(
    chef.includes('- call-response : dialogue vocal alterné entre les deux platines.'),
    'l’archétype appel-réponse est bien déclaré au catalogue du prompt'
  );
  assert.ok(
    chef.indexOf('return "funkpop80s-hiphop90s-hook-duet".to_string()') <
      chef.indexOf('return "pop-rock".to_string()'),
    'la branche funk-pop × rap précède l’heuristique de genre pop-rock (miroir de l’ordre TS)'
  );
});