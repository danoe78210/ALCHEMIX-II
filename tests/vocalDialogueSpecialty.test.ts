// ALC-341 : spécialité « dialogue vocal alterné » (vocal-dialogue-call-response) intégrée nativement —
// règle métier embarquée, partition d'amorçage MashupArrangementScore v1.0 et entrée `.jsonl`
// d'entraînement LoRA au format ChatML.
// Lancement : node --import ./tests/loader.mjs --test tests/vocalDialogueSpecialty.test.ts
//
// Les ressources vivent sous `src-tauri/resources/` mais ne sont PAS du Rust : ce sont des données
// JSON que le binaire embarque par `include_str!` — c'est la seule raison de leur emplacement.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAndValidateArrangementScore } from '$lib/audio/stemMix';

const SPECIALTY = 'vocal-dialogue-call-response';
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const json = (rel: string) => JSON.parse(read(rel)) as Record<string, unknown>[];

const RULES = json('../src-tauri/resources/default_mashup_rules.json');
const BOOT = json('../src-tauri/resources/bootstrap_scores.json');
const JSONL = read('./fixtures/vocal-dialogue-call-response.jsonl');

/** Prompt système canonique du Chef d'Orchestre (identique à `push_training_message`, library.rs). */
const SYSTEM =
  "Tu es le Chef d'Orchestre d'AlcheMix II. À partir de la télémétrie des deux platines A/B et des règles métier actives, génère une partition d'arrangement JSON valide au format MashupArrangementScore (version 1.0). Réponds uniquement avec le JSON de la partition (sans balises Markdown).";

const rule = RULES.find((r) => r.id === SPECIALTY) as Record<string, string> | undefined;
const entry = BOOT.find((b) => b.specialty === SPECIALTY) as
  | { specialty: string; deckA: Record<string, unknown>; deckB: Record<string, unknown>; score: Record<string, unknown> }
  | undefined;

test('règle métier : vocal-dialogue-call-response présent et JSON strictement valide', () => {
  assert.ok(rule, 'règle absente de default_mashup_rules.json');
  assert.equal(rule!.specialty, SPECIALTY, 'la spécialité porte le même identifiant que la règle');
  assert.ok(Number(rule!.revision) >= 1, 'révision entière pour la migration des règles embarquées');
  assert.ok(rule!.name && rule!.prompt_directive && rule!.prompt_directive.length > 200, 'directive de prompt fournie');
  const cond = JSON.parse(rule!.conditions_json) as Record<string, unknown>;
  const dsp = JSON.parse(rule!.dsp_params_json) as Record<string, unknown>;

  // Alternance de tours + respiration entre les prises de parole.
  assert.equal(cond.dialogueTurns, true, 'alternance de tours de parole déclarée');
  assert.equal(cond.turnBars, 8, 'un tour de parole = 8 mesures');
  assert.equal(cond.breathBars, 4, 'respiration instrumentale = 4 mesures');
  assert.ok(Array.isArray(cond.genreMatch) && (cond.genreMatch as string[][]).length === 2, 'deux familles de genres (socle × voix)');
  assert.deepEqual(cond.bpmRange, [70, 115], 'fenêtre de tempo du dialogue vocal');
  assert.equal(cond.camelotInterval, 3, 'une quinte supplémentaire tolérée : les voix ne sonnent jamais ensemble');

  // Équilibre spectral demandé : HPF 115 Hz + creux médium modéré sur `other`.
  assert.equal(dsp.hpfHz, 115, 'passe-haut 115 Hz sur les voix');
  assert.equal(dsp.duckTarget, 'A.other', 'le creux porte sur le socle instrumental');
  assert.equal(dsp.duckFreqHz, 2000, 'autour de 2 000 Hz');
  assert.equal(dsp.duckGainDb, -3.0, 'atténuation modérée de −3,0 dB');
  assert.equal(dsp.duckQ, 1.2, 'Q du creux');
  assert.equal(dsp.blockBars, 8, 'bloc d’application de 8 mesures');

  // Transitions douces entre les tours.
  assert.equal(dsp.rampMsMin, 120, 'rampe minimale 120 ms');
  assert.equal(dsp.rampMsMax, 220, 'rampe maximale 220 ms');
  assert.ok(Number(dsp.rampMsMin) >= 120 && Number(dsp.rampMsMax) <= 220 && Number(dsp.rampMsMin) < Number(dsp.rampMsMax));

  // Souveraineté du DJ rappelée dans la directive.
  assert.ok(/override|DJ/i.test(rule!.prompt_directive), 'la directive rappelle le geste manuel du DJ');
});

test('partition d’amorçage : alternance mesurée, respiration et résolution propre', () => {
  assert.ok(entry, 'partition d’amorçage absente de bootstrap_scores.json');
  const score = entry!.score;
  const r = parseAndValidateArrangementScore(JSON.stringify(score));
  assert.equal(r.ok, true, r.ok ? '' : `partition refusée par le parseur canonique : ${r.error}`);
  if (!r.ok) return;
  const cues = r.score.timeline;
  assert.deepEqual(cues.map((c) => c.bar), [1, 9, 13, 21, 25, 33, 37, 45, 53, 61, 65], 'grille de mesures conservée');
  // Ouverture : socle instrumental complet + voix A.
  assert.deepEqual(cues[0].deckA, ['drums', 'bass', 'other', 'vocals']);
  assert.deepEqual(cues[0].deckB, []);
  // Tour de réponse : voix B SEULE, sur le socle de A (instruments A conservés).
  const response = cues.find((c) => c.bar === 13)!;
  assert.deepEqual(response.deckB, ['vocals'], 'la réponse de B est vocale seule');
  assert.deepEqual(response.deckA, ['drums', 'bass', 'other'], 'le socle de A reste en place sous la voix de B');
  // Alternance réelle : au moins deux tours de B et deux prises de parole de A (hors dialogue serré).
  const bTurns = cues.filter((c) => c.deckB.includes('vocals') && !c.deckA.includes('vocals')).length;
  const aTurns = cues.filter((c) => c.deckA.includes('vocals') && c.deckB.length === 0).length;
  assert.ok(bTurns >= 2, `tours de réponse de B : ${bTurns}`);
  assert.ok(aTurns >= 2, `prises de parole de A : ${aTurns}`);
  // Respiration : entre deux tours, un repère sans AUCUNE voix (socle instrumental nu).
  const breath = cues.filter((c) => !c.deckA.includes('vocals') && !c.deckB.includes('vocals') && c.bar < 61);
  assert.ok(breath.length >= 3, `respirations instrumentales : ${breath.length}`);
  for (const b of breath) assert.deepEqual(b.deckA, ['drums', 'bass', 'other'], 'respiration = socle nu');
  // Une seule superposition assumée : le dialogue serré.
  const together = cues.filter((c) => c.deckA.includes('vocals') && c.deckB.includes('vocals'));
  assert.equal(together.length, 1, 'une seule mesure de duo vocal simultané');
  assert.equal(together[0].bar, 45);
  // Résolution propre : socle seul puis silence total.
  assert.deepEqual(cues.at(-2)!.deckA, ['drums', 'bass', 'other']);
  assert.deepEqual(cues.at(-1)!.deckA, []);
  assert.deepEqual(cues.at(-1)!.deckB, []);
  // En-tête cohérent : tempo maître, entrée de B alignée sur son premier repère, EQ demandée.
  assert.equal(score.masterBpm, 96.0);
  assert.equal((score.deckB as Record<string, unknown>).entryBar, 13, 'entryBar aligné sur le premier tour de B');
  assert.deepEqual(score.eq, { duckTarget: 'A.other', duckFreqHz: 2000, duckGainDb: -3.0, duckQ: 1.2, hpfHz: 115 });
  // La paire de télémétrie accompagne la partition (jeu d'amorçage complet).
  assert.equal((entry!.deckA as Record<string, unknown>).camelot, '8A');
  assert.equal((entry!.deckB as Record<string, unknown>).camelot, '11B');
  assert.equal((entry!.deckA as Record<string, unknown>).vocalActivity, 0.72);
  assert.equal((entry!.deckB as Record<string, unknown>).vocalActivity, 0.8);
});

test('entrée .jsonl : une ligne ChatML valide qui reflète exactement la partition d’amorçage', () => {
  assert.ok(entry, 'entrée d’amorçage requise pour reconstruire la ligne d’export');
  const lines = JSONL.split('\n').filter((l) => l.trim() !== '');
  assert.equal(lines.length, 1, 'une ligne pour cette spécialité');
  const line = JSON.parse(lines[0]) as { messages: { role: string; content: string }[] };
  const roles = line.messages.map((m) => m.role);
  assert.deepEqual(roles, ['system', 'user', 'assistant'], 'schéma ChatML attendu par l’export LoRA');
  assert.equal(line.messages[0].content, SYSTEM, 'prompt système identique à la chaîne d’export');
  assert.ok(line.messages[1].content.includes(`Spécialité mashup : ${SPECIALTY}`), 'la spécialité est annoncée dans le tour utilisateur');
  assert.ok(line.messages[1].content.includes('Tempo maître (BPM) : 96.0'), 'tempo maître formaté comme l’export');
  assert.ok(line.messages[1].content.includes(`(${SPECIALTY}): `), 'les règles actives sont résumées dans le tour utilisateur');
  // Le tour assistant est le JSON de la partition, identique à l'entrée d'amorçage.
  const assistant = JSON.parse(line.messages[2].content) as Record<string, unknown>;
  assert.deepEqual(
    JSON.parse(JSON.stringify(assistant)),
    JSON.parse(JSON.stringify(entry!.score)),
    'le tour assistant reflète exactement la partition d’amorçage (l’ordre des clés est libre)'
  );
  // …et il repasse par le parseur canonique, donc il est réellement exploitable.
  const reparsed = parseAndValidateArrangementScore(line.messages[2].content);
  assert.equal(reparsed.ok, true, 'la partition assistant reste valide');
});

test('chaîne d’export : toute entrée d’amorçage produit une ligne .jsonl (câblage vérifié)', () => {
  const rust = read('../src-tauri/src/library.rs');
  // Le fichier de ressources est embarqué tel quel : ajouter une entrée suffit, aucun code à changer.
  assert.ok(rust.includes('include_str!("../resources/bootstrap_scores.json")'), 'bootstrap_scores.json embarqué');
  assert.ok(rust.includes('let boot: Vec<ResourceBootstrap> = serde_json::from_str(BOOTSTRAP_SCORES_RESOURCE)'), 'désérialisation de toutes les entrées');
  assert.ok(rust.includes('for b in &boot {'), 'une ligne d’entraînement par entrée d’amorçage');
  assert.ok(rust.includes('fn push_training_message('), 'constructeur ChatML de l’export');
  assert.ok(rust.includes('push_training_message(&mut out, &rules, &b.specialty, master_bpm, None, None, &b.score.to_string())'), 'appel par entrée de bootstrap');
  assert.ok(rust.includes('{"role": "system", "content": system}'), 'rôles ChatML system/user/assistant');
  assert.ok(rust.includes('messages'), 'schéma `messages` conservé');
  // Le fichier de règles porte la nouvelle spécialité (seed de la base par migration embarquée).
  assert.ok(rust.includes('include_str!("../resources/default_mashup_rules.json")'), 'règles embarquées');
  assert.ok(RULES.length >= 14, `règles embarquées : ${RULES.length}`);
  assert.ok(BOOT.length >= 16, `partitions d’amorçage : ${BOOT.length}`);
});
