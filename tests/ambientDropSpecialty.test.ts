// ALC-394 : spécialité « ambient-to-drop & breaks instrumentaux sombres » intégrée nativement —
// règle métier embarquée, partition de référence MashupArrangementScore v1.0 et câblage de la chaîne
// d'export d'entraînement.
// Lancement : node --import ./tests/loader.mjs --test tests/ambientDropSpecialty.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'ambient-downtempo-dub-breaks';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/ambient-drop-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : ambient-downtempo-dub-breaks présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive fournie');
  for (const motif of [/socle Electro-Rock/i, /harmonie mineure stricte/i, /2 100 Hz/, /M41–M56/]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : mineur strict, 98–108 BPM, écart ≤ 4 %, DSP Vocal Pocket & Espace', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.equal(cond.minorHarmony, true, 'harmonie mineure exigée');
  assert.equal(cond.camelotInterval, 0, '0 quinte');
  assert.equal(cond.camelotRelative, true, 'ou relatif A <-> B');
  assert.deepEqual(cond.bpmRange, [98, 108]);
  assert.equal(cond.tempoTolerancePct, 4);
  assert.equal(cond.vocalActivityVoiceLower, 0.25, 'une voix aérienne côté B');
  assert.equal(dsp.vocalHighpassHz, 120, 'passe-haut 120 Hz sur B.vocals');
  assert.equal(dsp.duckTarget, 'A.other');
  assert.equal(dsp.duckFreqHz, 2100);
  assert.equal(dsp.duckGainDb, -4.0);
  assert.equal(dsp.duckQ, 1.3);
  assert.equal(dsp.prologueBars, 8);
  assert.equal(dsp.prologueLpfHz, 1200);
  assert.equal(dsp.breakStartBar, 41);
  assert.equal(dsp.breakBars, 16);
  assert.equal(dsp.outroBars, 16);
  assert.equal(dsp.outroBarsMax, 24, 'plafond dur de l’outro');
  assert.equal(dsp.keyLock, true);
  assert.equal(dsp.preservesPitch, true);
});

test('partition de référence : valide pour le parseur canonique et fidèle à la dramaturgie', () => {
  const r = parseAndValidateArrangementScore(REFERENCE);
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const score = r.score;
  const cues = score.timeline;
  assert.deepEqual(cues.map((c) => c.bar), [1, 9, 21, 29, 41, 57, 69, 77, 89], 'grille de mesures');
  assert.equal(score.masterBpm, 104.5);
  assert.equal(score.deckB?.entryBar, 9, 'drop simultané : entrée de la voix B au temps 1 de M9');
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'vocal-lead');
  // Prologue : socle seul (`other`), batterie muette, LPF progressif.
  const prologue = cues[0];
  assert.deepEqual(prologue.deckA, ['other']);
  assert.deepEqual(prologue.deckB, []);
  assert.deepEqual(prologue.filterA, { type: 'lpf', freqHz: 1200, rampBeats: 16 });
  // Drop M9 : socle complet + voix B, filtre rendu à plat.
  const drop = cues.find((c) => c.bar === 9)!;
  assert.deepEqual(drop.deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(drop.deckB, ['vocals']);
  assert.deepEqual(drop.filterA, { type: 'none', freqHz: 16000, rampBeats: 2 });
  // Interludes : basse + batterie, sans voix.
  for (const bar of [21, 69]) {
    const cue = cues.find((c) => c.bar === bar)!;
    assert.deepEqual(cue.deckA, ['drums', 'bass']);
    assert.deepEqual(cue.deckB, [], `interlude M${bar} sans voix`);
  }
  // Grand break M41 : pleine puissance sans texte.
  const brk = cues.find((c) => c.bar === 41)!;
  assert.deepEqual(brk.deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(brk.deckB, []);
  // Outro M89 : filtrée, 16 mesures, sans voix.
  const outro = cues.at(-1)!;
  assert.equal(outro.bar, 89);
  // La référence demande 32 temps de rampe : le contrat de partition borne `rampBeats` à 16
  // (parseur TS `Math.min(16, …)`, validateur Rust 0,25..=16) — la fixture porte donc 16.
  assert.deepEqual(outro.filterA, { type: 'lpf', freqHz: 900, rampBeats: 16 });
  assert.deepEqual(outro.deckB, []);
  // Jamais de voix A : le socle ne chante sur aucune mesure.
  assert.equal(cues.filter((c) => c.deckA.includes('vocals')).length, 0, 'A.other seul, aucune voix de socle');
  // Une seule voix possible : jamais A et B ensemble.
  assert.equal(cues.filter((c) => c.deckA.includes('vocals') && c.deckB.includes('vocals')).length, 0);
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 2100, duckGainDb: -4.0, duckQ: 1.3, hpfHz: { A: 120, B: 120 } });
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
  assert.equal(entry!.deckA?.bpm, 104.5, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre de la voix B n’est pas sourcé → absent');
  assert.ok(parseAndValidateArrangementScore(JSON.stringify(entry!.score)).ok, 'partition embarquée exploitable');
});

test('chaîne d’export : toute entrée d’amorçage produit une ligne .jsonl (câblage vérifié)', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'));
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.ok(BOOT.filter((b) => b.specialty === SPECIALTY).length === 1, 'une seule partition pour la spécialité');
  const chef = read('../src-tauri/src/chef_llm.rs');
  assert.ok(chef.includes('"ambient-downtempo-dub-breaks" => ("rhythmic-bed", "vocal-lead")'), 'rôles du Chef d’Orchestre');
  assert.ok(chef.includes('return "ambient-downtempo-dub-breaks".to_string();'), 'détection embarquée côté Rust');
});