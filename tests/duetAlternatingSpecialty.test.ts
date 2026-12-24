// ALC-399 : spécialité « duo vocal alterné synth-pop cinématique » intégrée nativement — règle
// métier embarquée, partition de référence MashupArrangementScore v1.0 et câblage de l'export.
// Lancement : node --import ./tests/loader.mjs --test tests/duetAlternatingSpecialty.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'bilingual-duet-alternating-synthpop';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/duet-alternating-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : bilingual-duet-alternating-synthpop présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive fournie');
  for (const motif of [/Voix 1 \(A\.vocals\)/, /Interdiction absolue/i, /2 000 Hz/, /M65–M72/]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : duo à deux voix fortes, mineur strict, 100–110 BPM, ≤ 4 %, jamais superposées', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.equal(cond.vocalDuet, true, 'règle de duo déclarée');
  assert.equal(cond.vocalActivityBothLower, 0.25, 'deux activités vocales fortes exigées');
  assert.equal(cond.neverOverlapVocals, true, 'interdiction de superposition déclarée');
  assert.equal(cond.minorHarmony, true);
  assert.equal(cond.camelotInterval, 0);
  assert.equal(cond.camelotRelative, true);
  assert.deepEqual(cond.bpmRange, [100, 110]);
  assert.equal(cond.tempoTolerancePct, 4);
  assert.equal(dsp.vocalHighpassHz, 120, 'passe-haut 120 Hz sur les deux voix');
  assert.equal(dsp.duckTarget, 'A.other');
  assert.equal(dsp.duckFreqHz, 2000);
  assert.equal(dsp.duckGainDb, -3.5);
  assert.equal(dsp.duckQ, 1.2);
  assert.equal(dsp.introBars, 8);
  assert.equal(dsp.shortVerseBars, 4);
  assert.equal(dsp.longBars, 8);
  assert.equal(dsp.epilogueBars, 8);
  assert.equal(dsp.totalBars, 72, 'format compact');
  assert.ok(Number(dsp.introLpfRampBeats) <= 16 && Number(dsp.epilogueLpfRampBeats) <= 16, 'rampes ≤ 16 temps (contrat)');
  assert.equal(dsp.keyLock, true);
  assert.equal(dsp.preservesPitch, true);
});

test('partition de référence : valide au parseur canonique, alternance sans chevauchement', () => {
  const r = parseAndValidateArrangementScore(REFERENCE);
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const score = r.score;
  const cues = score.timeline;
  assert.deepEqual(cues.map((c) => c.bar), [1, 9, 13, 21, 29, 37, 41, 49, 57, 65], 'grille de mesures');
  assert.equal(score.masterBpm, 104.5);
  assert.equal(score.deckB?.entryBar, 13, 'relais de la Voix 2 au couplet 1B');
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'vocal-lead');
  // Intro nue : A.other seul, filtré, aucune voix.
  assert.deepEqual(cues[0].deckA, ['other']);
  assert.deepEqual(cues[0].deckB, []);
  assert.deepEqual(cues[0].filterA, { type: 'lpf', freqHz: 1300, rampBeats: 16 });
  // INTERDICTION ABSOLUE : aucune mesure ne porte `vocals` sur A ET sur B.
  const both = cues.filter((c) => c.deckA.includes('vocals') && c.deckB.includes('vocals'));
  assert.equal(both.length, 0, 'jamais A.vocals et B.vocals ensemble');
  // Alternance : chaque repère chanté alterne strictement A / B.
  const singers = cues
    .filter((c) => c.deckA.includes('vocals') || c.deckB.includes('vocals'))
    .map((c) => ({ bar: c.bar, who: c.deckA.includes('vocals') ? 'A' : 'B' }));
  assert.deepEqual(
    singers,
    [
      { bar: 9, who: 'A' },
      { bar: 13, who: 'B' },
      { bar: 21, who: 'A' },
      { bar: 29, who: 'B' },
      { bar: 37, who: 'A' },
      { bar: 41, who: 'B' },
      { bar: 49, who: 'A' },
      { bar: 57, who: 'B' },
      { bar: 65, who: 'A' },
    ],
    'huit prises alternées + épilogue de la Voix 1'
  );
  // Le socle reste complet sous la voix, sauf intro et épilogue.
  for (const c of cues) {
    if (c.bar === 1 || c.bar === 65) assert.deepEqual(c.deckA, ['other', ...(c.bar === 65 ? ['vocals'] : [])]);
    else {
      const bed = ['drums', 'bass', 'other'] as const;
      assert.ok(bed.every((stem) => c.deckA.includes(stem)), `M${c.bar} : socle complet`);
    }
  }
  // Épilogue nu : batterie coupée, Voix 1 seule, LPF resserré.
  const epilogue = cues.at(-1)!;
  assert.equal(epilogue.bar, 65);
  assert.deepEqual(epilogue.deckA, ['other', 'vocals']);
  assert.deepEqual(epilogue.deckB, []);
  assert.deepEqual(epilogue.filterA, { type: 'lpf', freqHz: 1100, rampBeats: 16 });
  assert.ok(epilogue.filterA!.rampBeats! <= 16, 'rampe ≤ 16 (contrat)');
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 2000, duckGainDb: -3.5, duckQ: 1.2, hpfHz: { A: 120, B: 120 } });
});

test('partition d’amorçage embarquée : identique à la référence, télémétrie déclarée', () => {
  assert.ok(entry, 'partition d’amorçage absente de bootstrap_scores.json');
  assert.deepEqual(
    JSON.parse(JSON.stringify(entry!.score)),
    JSON.parse(JSON.stringify(JSON.parse(REFERENCE))),
    'l’entrée embarquée reflète exactement la partition de référence'
  );
  assert.equal(entry!.deckA?.camelot, '11A');
  assert.equal(entry!.deckB?.camelot, '11A');
  assert.equal(entry!.deckA?.bpm, 104.5, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre de la Voix 2 n’est pas sourcé → absent');
  assert.ok(parseAndValidateArrangementScore(JSON.stringify(entry!.score)).ok, 'partition embarquée exploitable');
});

test('câblage : règles, amorçage, rôles, détection et entrée M13 côté Rust/export', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'));
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.equal(BOOT.filter((b) => b.specialty === SPECIALTY).length, 1, 'une seule partition pour la spécialité');
  const chef = read('../src-tauri/src/chef_llm.rs');
  assert.ok(chef.includes('"bilingual-duet-alternating-synthpop" => ("rhythmic-bed", "vocal-lead")'), 'rôles du Chef d’Orchestre');
  assert.ok(chef.includes('return "bilingual-duet-alternating-synthpop".to_string();'), 'détection embarquée côté Rust');
  assert.ok(chef.includes('"bilingual-duet-alternating-synthpop" => "call-response"'), 'archétype appel-réponse');
  assert.ok(
    chef.indexOf('bilingual-duet-alternating-synthpop') < chef.indexOf('return "vocal-cameo-midtempo"'),
    'la branche duo précède le pont caméo (miroir de l’ordre TS)'
  );
});