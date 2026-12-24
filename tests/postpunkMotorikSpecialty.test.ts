// ALC-396 : spécialité « post-punk motorik × voix house / pop mélancolique » intégrée nativement —
// règle métier embarquée, partition de référence MashupArrangementScore v1.0 et câblage de la chaîne
// d'export d'entraînement.
// Lancement : node --import ./tests/loader.mjs --test tests/postpunkMotorikSpecialty.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'postpunk-motorik-house-vocal';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/postpunk-motorik-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : postpunk-motorik-house-vocal présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive fournie');
  for (const motif of [/Post-Punk \/ Coldwave hypnotique/i, /mode mineur/i, /2 000 Hz/, /M105–M112/]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : mineur strict, 126–134 BPM, écart ≤ 5 %, DSP Vocal Pocket', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.equal(cond.minorHarmony, true, 'mode mineur exigé');
  assert.equal(cond.camelotInterval, 0);
  assert.equal(cond.camelotRelative, true);
  assert.deepEqual(cond.bpmRange, [126, 134]);
  assert.equal(cond.tempoTolerancePct, 5, 'tolérance élargie à 5 % pour cette règle');
  assert.equal(cond.vocalActivityVoiceLower, 0.25);
  // Vocal Pocket : HPF 120 Hz + creux léger −3,0 dB @ 2 000 Hz (Q 1,2) pendant tout le chant.
  assert.equal(dsp.vocalHighpassHz, 120);
  assert.equal(dsp.duckTarget, 'A.other');
  assert.equal(dsp.duckFreqHz, 2000);
  assert.equal(dsp.duckGainDb, -3.0);
  assert.equal(dsp.duckQ, 1.2);
  // Dramaturgie : prologue 8, installation 8, cycles 24/24/32, outro 8 plein + 8 basse seule.
  assert.equal(dsp.prologueBars, 8);
  assert.equal(dsp.prologueLpfHz, 1400);
  assert.equal(dsp.installationBars, 8);
  assert.equal(dsp.verseBars, 24);
  assert.equal(dsp.climaxBars, 32);
  assert.equal(dsp.outroGuitarBars, 8);
  assert.equal(dsp.outroBassBars, 8);
  assert.equal(dsp.keyLock, true);
  assert.equal(dsp.preservesPitch, true);
});

test('partition de référence : valide au parseur canonique et fidèle à la dramaturgie', () => {
  const r = parseAndValidateArrangementScore(REFERENCE);
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const score = r.score;
  const cues = score.timeline;
  assert.deepEqual(cues.map((c) => c.bar), [1, 9, 17, 41, 65, 97, 105], 'grille de mesures');
  assert.equal(score.masterBpm, 130.0);
  assert.equal(score.deckB?.entryBar, 17, 'la voix entre après prologue + mise en place rythmique');
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'vocal-lead');
  // Prologue : nappe/guitare seule, filtrée.
  assert.deepEqual(cues[0].deckA, ['other']);
  assert.deepEqual(cues[0].deckB, []);
  assert.deepEqual(cues[0].filterA, { type: 'lpf', freqHz: 1400, rampBeats: 16 });
  // Installation : ostinato complet, filtre rendu à plat, toujours sans voix.
  assert.deepEqual(cues[1].deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(cues[1].deckB, []);
  assert.deepEqual(cues[1].filterA, { type: 'none', freqHz: 16000, rampBeats: 4 });
  // Trois blocs chantés continus, batterie jamais retirée.
  for (const bar of [17, 41, 65]) {
    const cue = cues.find((c) => c.bar === bar)!;
    assert.deepEqual(cue.deckB, ['vocals'], `M${bar} chanté`);
    assert.deepEqual(cue.deckA, ['drums', 'bass', 'other'], `M${bar} batterie conservée`);
  }
  // Outro par soustraction : M97 plein sans voix puis M105 basse seule.
  const outro1 = cues.find((c) => c.bar === 97)!;
  const outro2 = cues.at(-1)!;
  assert.deepEqual(outro1.deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(outro1.deckB, []);
  assert.equal(outro2.bar, 105);
  assert.deepEqual(outro2.deckA, ['bass'], 'strip-down : basse seule');
  assert.deepEqual(outro2.deckB, []);
  // Aucune voix de socle, aucun duo vocal, EQ de la règle.
  assert.equal(cues.filter((c) => c.deckA.includes('vocals')).length, 0);
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 2000, duckGainDb: -3.0, duckQ: 1.2, hpfHz: { A: 120, B: 120 } });
});

test('partition d’amorçage embarquée : identique à la référence, télémétrie déclarée', () => {
  assert.ok(entry, 'partition d’amorçage absente de bootstrap_scores.json');
  assert.deepEqual(
    JSON.parse(JSON.stringify(entry!.score)),
    JSON.parse(JSON.stringify(JSON.parse(REFERENCE))),
    'l’entrée embarquée reflète exactement la partition de référence'
  );
  assert.equal(entry!.deckA?.camelot, '8A');
  assert.equal(entry!.deckB?.camelot, '8A');
  assert.equal(entry!.deckA?.bpm, 130.0, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre de la voix B n’est pas sourcé → absent');
  assert.ok(parseAndValidateArrangementScore(JSON.stringify(entry!.score)).ok, 'partition embarquée exploitable');
});

test('câblage : règles, amorçage, rôles, détection et entrée M17 côté Rust/export', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'));
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.equal(BOOT.filter((b) => b.specialty === SPECIALTY).length, 1, 'une seule partition pour la spécialité');
  const chef = read('../src-tauri/src/chef_llm.rs');
  assert.ok(chef.includes('"postpunk-motorik-house-vocal" => ("rhythmic-bed", "vocal-lead")'), 'rôles du Chef d’Orchestre');
  assert.ok(chef.includes('return "postpunk-motorik-house-vocal".to_string();'), 'détection embarquée côté Rust');
  assert.ok(/specialty == "postpunk-motorik-house-vocal" \{\s*\r?\n\s*17/.test(chef), 'entry_bar = 17 (prologue + installation)');
});