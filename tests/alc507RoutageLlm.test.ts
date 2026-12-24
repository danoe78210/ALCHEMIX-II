// ALC-507 — Les réglages LLM des règles d'exécution : modèle, effort et parallélisme par cas.
//
// Six cas déterministes, chacun avec SON modèle et SON effort. Ce contrat vérifie que la règle écrite
// ne peut pas dériver sans qu'on le voie — et que les interdits permanents restent attachés.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc507RoutageLlm.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ROUTAGE = lire('.clinerules/00-routage-agents-et-llm.md');
const AGENTS = lire('AGENTS.md');

test('ALC-507 — cas 1 : gouvernance / docs / micro-correctif → Éco, mono-agent', () => {
  assert.ok(/Gouvernance/.test(ROUTAGE), 'le cas est nommé');
  assert.ok(ROUTAGE.includes('`z-ai/glm-5.3`') && ROUTAGE.includes('`deepseek/deepseek-v4.1-flash`'), 'les deux modèles Éco');
  assert.ok(ROUTAGE.includes('`low` / `quick`'), 'effort low/quick');
  assert.ok(ROUTAGE.includes('**mono-agent** (ni `/dag-ulw`, ni sous-agents)'), 'mono-agent explicite');
});

test('ALC-507 — cas 2 : front ciblé → deepseek-v4.1-flash, effort medium', () => {
  assert.ok(ROUTAGE.includes('Front ciblé'), 'le cas est nommé');
  assert.ok(/Front ciblé[^\n]*\|[^\n]*`deepseek\/deepseek-v4\.1-flash`[^\n]*\|[^\n]*`medium`/.test(ROUTAGE), 'modèle et effort sur la même ligne');
});

test('ALC-507 — cas 3 : front étendu → gpt-6.2-sol, high, relecture Architecte, fichiers figés', () => {
  assert.ok(ROUTAGE.includes('Front étendu'), 'le cas est nommé');
  assert.ok(ROUTAGE.includes('`openai/gpt-6.2-sol`'), 'modèle Frontier nommé');
  assert.ok(/Front étendu[^\n]*`high`/.test(ROUTAGE), 'effort high');
  assert.ok(ROUTAGE.includes('relecture Architecte'), 'relecture imposée');
  assert.ok(ROUTAGE.includes('`BeatgridView.svelte`') && ROUTAGE.includes('`SampleEditorModal.svelte`'), 'fichiers figés nommés');
});

test('ALC-507 — cas 4 / 4bis : Back Rust en lecture seule, escalade nommée pour chef_llm.rs', () => {
  assert.ok(ROUTAGE.includes('Back Rust') && ROUTAGE.includes('Back critique'), 'les deux cas');
  assert.ok(ROUTAGE.includes('`deepseek/deepseek-v4-pro-0813`'), 'modèle de l’escalade Rust');
  assert.ok(ROUTAGE.includes('`chef_llm.rs`'), 'le fichier critique est nommé');
  assert.ok(ROUTAGE.includes('lecture seule par défaut'), 'lecture seule rappelée');
  assert.ok(ROUTAGE.includes('cargo check') && ROUTAGE.includes('cargo test --lib'), 'portes Rust rappelées');
});

test('ALC-507 — cas 5 : DAG seulement si fichiers strictement disjoints, sinon mono-agent', () => {
  assert.ok(ROUTAGE.includes('Transverse / DAG'), 'le cas est nommé');
  assert.ok(ROUTAGE.includes('strictement'), 'la condition de disjonction');
  assert.ok(ROUTAGE.includes('mono-agent séquentiel'), 'le retour automatique');
  assert.ok(ROUTAGE.includes('un même fichier = un seul écrivain'), 'la raison');
});

test('ALC-507 — escalade et interdits permanents', () => {
  assert.ok(ROUTAGE.includes('2 échecs de test consécutifs'), 'déclencheur 1');
  assert.ok(ROUTAGE.includes('dépassement de périmètre'), 'déclencheur 2');
  assert.ok(ROUTAGE.includes('rapport de blocage'), 'arrêt explicite');
  for (const interdit of ['Chromium headless', "réécriture de l'historique Git", 'clé API journalisée']) {
    assert.ok(ROUTAGE.includes(interdit), `interdit rappelé : ${interdit}`);
  }
});

test('ALC-507 — AGENTS.md porte la même matrice, sans divergence de modèle', () => {
  for (const modele of ['`z-ai/glm-5.3`', '`deepseek/deepseek-v4.1-flash`', '`openai/gpt-6.2-sol`', '`deepseek/deepseek-v4-pro-0813`']) {
    assert.ok(AGENTS.includes(modele), `AGENTS.md nomme ${modele}`);
    assert.ok(ROUTAGE.includes(modele), `la règle nomme ${modele}`);
  }
  assert.ok(AGENTS.includes('mono-agent'), 'le parallélisme est dit');
  assert.ok(AGENTS.includes('rapport de blocage'), 'et l’arrêt');
});
