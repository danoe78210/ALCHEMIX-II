// ALC-393 : spécialité « genre-flip mid-tempo × pont caméo vocal » (vocal-cameo-midtempo) intégrée
// nativement — règle métier embarquée, partition de référence MashupArrangementScore v1.0 et câblage
// de la chaîne d'export d'entraînement.
// Lancement : node --import ./tests/loader.mjs --test tests/vocalCameoSpecialty.test.ts
//
// Les ressources vivent sous `src-tauri/resources/` mais ne sont PAS du Rust : ce sont des données
// JSON embarquées par `include_str!` — c'est la seule raison de leur emplacement.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'vocal-cameo-midtempo';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = <T>(rel: string) => JSON.parse(read(rel)) as T;

const RULES = json<Record<string, unknown>[]>('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json<{ specialty: string; deckA?: Record<string, unknown>; deckB?: Record<string, unknown>; score: Record<string, unknown> }[]>(
  '../src-tauri/resources/bootstrap_scores.json'
);
const REFERENCE = read('./fixtures/vocal-cameo-midtempo-score.json');

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY);

test('règle métier : vocal-cameo-midtempo présente, révision entière, directive complète', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(
    rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200,
    'directive de prompt fournie'
  );
  // Les quatre points de la règle dictée sont présents dans la directive.
  for (const motif of [/socle rythmique et harmonique complet/i, /relative/i, /1 850 Hz/, /zéro chevauchement/i]) {
    assert.ok(motif.test(rule!.prompt_directive), `directive : ${motif} attendu`);
  }
});

test('conditions embarquées : fenêtre 100–115 BPM, écart ≤ 4 %, roue 0 pas / relative', () => {
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;
  assert.deepEqual(cond.bpmRange, [100, 115], 'fenêtre de tempo de la règle');
  assert.equal(cond.tempoTolerancePct, 4, 'écart de tempo maximal');
  assert.equal(cond.camelotInterval, 0, 'même clé (0 pas sur la roue)');
  assert.equal(cond.camelotRelative, true, 'ou clé relative A <-> B');
  assert.equal(cond.vocalActivityBothLower, 0.25, 'les deux platines doivent chanter');
  // Vocal Pocket : HPF 115 Hz sur la voix, ducking −3,5 dB @ 1 850 Hz (Q 1,2) sur A.other.
  assert.equal(dsp.vocalHighpassHz, 115, 'passe-haut 115 Hz sur les voix');
  assert.equal(dsp.duckTarget, 'A.other', 'le creux porte sur le socle A');
  assert.equal(dsp.duckFreqHz, 1850, 'autour de 1 850 Hz');
  assert.equal(dsp.duckGainDb, -3.5, 'atténuation de −3,5 dB');
  assert.equal(dsp.duckQ, 1.2, 'Q du creux');
  // Dramaturgie mesurée.
  assert.equal(dsp.introBars, 8);
  assert.equal(dsp.verseBars, 16);
  assert.equal(dsp.chorusBars, 8);
  assert.equal(dsp.cycles, 2);
  assert.equal(dsp.transitionBars, 8);
  assert.equal(dsp.bridgeBars, 16);
  assert.equal(dsp.climaxBars, 16);
  assert.equal(dsp.outroBarsMin, 8);
  assert.equal(dsp.outroBarsMax, 10);
  assert.equal(dsp.keyLock, true, 'Key Lock actif');
  assert.equal(dsp.preservesPitch, true, 'le timbre du vocal est préservé');
});

test('partition de référence : valide pour le parseur canonique et fidèle à la dramaturgie', () => {
  const r = parseAndValidateArrangementScore(REFERENCE);
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const score = r.score;
  const cues = score.timeline;
  assert.deepEqual(
    cues.map((c) => c.bar),
    [1, 9, 25, 33, 49, 57, 65, 81, 97],
    'grille de mesures de la règle (intro 8 · 2 cycles · transition 8 · pont 16 · climax 16 · outro)'
  );
  assert.equal(score.masterBpm, 108.5, 'tempo maître de la partition de référence');
  assert.equal(score.deckB?.entryBar, 9, 'entrée de la voix B au temps 1 de M9');
  // Le parseur canonique normalise `hpfHz` scalaire en objet par platine.
  assert.deepEqual(score.eq, {
    duckTarget: 'A.other',
    duckFreqHz: 1850,
    duckGainDb: -3.5,
    duckQ: 1.2,
    hpfHz: { A: 115, B: 115 },
  });
  // Rôles : A = socle complet, B = voix seule ; references = platine A « rhythmic-bed ».
  assert.equal((score.deckA as Record<string, unknown>).role, 'rhythmic-bed');
  assert.equal((score.deckB as Record<string, unknown>).role, 'vocal-lead');
  for (const cue of cues) {
    if (cue.deckA.includes('vocals')) continue; // pont caméo : la voix A s'ouvre
    assert.deepEqual(cue.deckA, ['drums', 'bass', 'other'], `M${cue.bar} : socle A complet`);
  }
  // Deux cycles couplet/refrain avec B.vocals, transition encore chantée, pont caméo A seule.
  assert.deepEqual(cues.find((c) => c.bar === 9)!.deckB, ['vocals']);
  assert.deepEqual(cues.find((c) => c.bar === 57)!.deckB, ['vocals'], 'transition demi-couplet B');
  assert.deepEqual(cues.find((c) => c.bar === 65)!.deckA, ['drums', 'bass', 'other', 'vocals']);
  assert.deepEqual(cues.find((c) => c.bar === 65)!.deckB, [], 'B.vocals totalement coupée au pont');
  assert.deepEqual(cues.find((c) => c.bar === 81)!.deckB, ['vocals'], 'retour de la voix B au climax');
  assert.deepEqual(cues.at(-1)!.deckB, [], 'outro instrumentale');
  // Filtres du pont (socle éclairci) et remise à plat au climax.
  assert.deepEqual(cues.find((c) => c.bar === 65)!.filterA, { type: 'hpf', freqHz: 260, rampBeats: 2 });
  assert.deepEqual(cues.find((c) => c.bar === 81)!.filterA, { type: 'none', freqHz: 16000, rampBeats: 1 });
  // ZÉRO chevauchement vocal : jamais les deux voix sur la même mesure.
  const together = cues.filter((c) => c.deckA.includes('vocals') && c.deckB.includes('vocals'));
  assert.equal(together.length, 0, 'aucune mesure à deux voix');
});

test('partition d’amorçage embarquée : identique à la référence et accompagnée de sa télémétrie', () => {
  assert.ok(entry, 'partition d’amorçage absente de bootstrap_scores.json');
  assert.deepEqual(
    JSON.parse(JSON.stringify(entry!.score)),
    JSON.parse(JSON.stringify(JSON.parse(REFERENCE))),
    'l’entrée embarquée reflète exactement la partition de référence'
  );
  assert.equal(entry!.deckA?.camelot, '5A');
  assert.equal(entry!.deckB?.camelot, '5A');
  assert.equal(entry!.deckA?.bpm, 108.5, 'tempo maître porté par le socle A');
  assert.equal(entry!.deckB?.bpm, undefined, 'le BPM propre de la voix B n’est pas sourcé → absent');
  const r = parseAndValidateArrangementScore(JSON.stringify(entry!.score));
  assert.equal(r.ok, true, 'la partition embarquée reste exploitable');
});

test('chaîne d’export : toute entrée d’amorçage produit une ligne .jsonl (câblage vérifié)', () => {
  const rust = read('../src-tauri/src/library.rs');
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'), 'bootstrap_scores.json embarqué');
  assert.ok(rust.includes('include_str!("../resources/default_mashup_rules.json")'), 'règles embarquées');
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.ok(
    rust.includes('push_training_message(&mut out, &rules, &b.specialty, master_bpm, None, None, &b.score.to_string())'),
    'appel par entrée de bootstrap'
  );
  assert.ok(RULES.some((r) => r.id === SPECIALTY), 'la règle embarquée porte la spécialité');
  assert.ok(BOOT.filter((b) => b.specialty === SPECIALTY).length === 1, 'une seule partition d’amorçage pour la spécialité');
});