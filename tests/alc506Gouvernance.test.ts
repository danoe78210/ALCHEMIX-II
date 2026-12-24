// ALC-506 — Les règles d'agent portent le routage autonome Front / Back / Complexité et les réglages LLM.
//
// Livrable : `.clinerules/00-routage-agents-et-llm.md` (règle active), `AGENTS.md` (point d'entrée),
// renvois depuis 01/02/03 — et ce contrat qui vérifie qu'elles ne peuvent pas se perdre.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc506Gouvernance.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ROUTAGE = lire('.clinerules/00-routage-agents-et-llm.md');
const AGENTS = lire('AGENTS.md');

test('ALC-506 — la matrice de routage est écrite, avec les cinq cas', () => {
  // ALC-507 : la matrice est passée en tableau déterministe (cas 1..5bis). Les voies restent nommées.
  assert.ok(ROUTAGE.includes('`FRONT`') && ROUTAGE.includes('`BACK`') && ROUTAGE.includes('`TRANSVERSE`'), 'les trois voies');
  assert.ok(ROUTAGE.includes('`LOW`') && ROUTAGE.includes('`MED`') && ROUTAGE.includes('`HIGH`'), 'les trois complexités');
  assert.ok(ROUTAGE.includes('Gouvernance') && ROUTAGE.includes('Front ciblé') && ROUTAGE.includes('Front étendu'), 'les cas 1, 2 et 3');
  assert.ok(ROUTAGE.includes('Back Rust') && ROUTAGE.includes('Back critique'), 'les cas 4 et 4bis');
  assert.ok(ROUTAGE.includes('Architecte'), 'relecture / critique → Architecte');
  assert.ok(ROUTAGE.includes('`deepseek/deepseek-v4.1-flash`') && ROUTAGE.includes('`z-ai/glm-5.3`'), 'profil Éco nommé');
  assert.ok(ROUTAGE.includes('`openai/gpt-6.2-sol`'), 'escalade Frontier nommée');
});

test('ALC-506 — l’escalade automatique et sa condition sont explicites', () => {
  assert.ok(ROUTAGE.includes('2 échecs de test consécutifs'), 'déclencheur chiffré');
  assert.ok(ROUTAGE.includes('dépassement de périmètre'), 'second déclencheur');
  assert.ok(ROUTAGE.includes('un seul écrivain, en série'), 'un écrivain par fichier');
  assert.ok(ROUTAGE.includes('`/dag-ulw`'), 'la règle de parallélisme');
  assert.ok(/strictement\s+disjoints/.test(ROUTAGE), 'et sa condition');
  assert.ok(ROUTAGE.includes('rapport de blocage'), 'l’arrêt en rapport de blocage');
});

test('ALC-506 — les réglages LLM de chef_llm.rs sont rappelés, pas réinventés', () => {
  for (const attendu of ['json_object', '0.2 – 0.3', '"low"', '6000', 'STATIQUE', 'jamais journalisée']) {
    assert.ok(ROUTAGE.includes(attendu), `paramètre rappelé : ${attendu}`);
  }
  assert.ok(AGENTS.includes('response_format'), 'AGENTS.md reprend le bloc');
  assert.ok(AGENTS.includes('SYSTEM_PROMPT'), 'et son invariant');
});

test('ALC-506 — `models/` exclu et caches de stems intouchables', () => {
  assert.ok(ROUTAGE.includes('`models/` est EXCLU'), 'exclusion de models/');
  assert.ok(ROUTAGE.includes('stems-v7') && ROUTAGE.includes('stems-studio'), 'les deux caches nommés');
  assert.ok(/sha256 des\s+octets/.test(ROUTAGE), 'clé = sha256 des octets');
  assert.ok(ROUTAGE.includes('mutate=true'), 'interdiction de la sonde mutante');
  assert.ok(ROUTAGE.includes('scripts/stems-cache-probe.mjs'), 'outil de diagnostic cité');
});

test('ALC-506 — AGENTS.md existe et renvoie vers les règles', () => {
  assert.ok(existsSync(fileURLToPath(new URL('../AGENTS.md', import.meta.url))), 'AGENTS.md créé');
  assert.ok(AGENTS.includes('00-routage-agents-et-llm.md'), 'renvoi vers la règle de routage');
  assert.ok(AGENTS.includes('Périmètre'), 'AGENTS.md porte le contrat de périmètre');
  assert.ok(AGENTS.includes('src-tauri/'), 'périmètre Rust rappelé');
  assert.ok(AGENTS.includes('BeatgridView.svelte'), 'fichiers figés rappelés');
  // Les fichiers de règles restants renvoient vers la règle de routage.
  for (const f of ['.clinerules/01-architecte-technique.md', '.clinerules/03-ui-ux-et-depot.md']) {
    assert.ok(lire(f).includes('00-routage-agents-et-llm.md'), `renvoi depuis ${f}`);
  }
});

test('ALC-506 — plus aucun suivi de tickets dans le dépôt, la règle reste courte', () => {
  assert.ok(!existsSync(fileURLToPath(new URL('../project-tracker', import.meta.url))), 'aucun dossier project-tracker');
  assert.ok(!existsSync(fileURLToPath(new URL('../.clinerules/02-kanban-et-journaux.md', import.meta.url))), 'règle kanban supprimée');
  assert.ok(ROUTAGE.includes('un même fichier = un seul écrivain'), 'la discipline d’écriture reste écrite');
  assert.ok(AGENTS.includes('Aucun suivi de tickets'), 'AGENTS.md dit l’absence de tracker');
});
