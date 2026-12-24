// ALC-482 — Révision skeuomorphique de TOUTES les interfaces : la couche de rattrapage universelle.
//
// Pourquoi une couche CSS et pas 125 balises réécrites : l'inventaire d'ALC-481 compte 125 boutons plats
// et 11 sliders natifs sur 11 composants. Réécrire chaque balise à l'aveugle casserait des mises en page
// que l'auteur du patch ne peut pas voir. Une couche unique donne la matière physique à TOUT contrôle qui
// n'en a pas — sans toucher une seule structure.
//
// Ce que ce contrat vérifie : la couche existe, elle couvre les bons sélecteurs, elle n'anime JAMAIS
// `box-shadow`, elle respecte `prefers-reduced-motion`, elle offre une échappatoire documentée, et elle
// ne se bat pas contre le socle `VzKey`.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc482SkeuoUniversel.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const CSS = lire('src/app.css');
const DEBUT = CSS.indexOf('ALC-482 — SOCLE SKEUOMORPHIQUE');
const COUCHE = CSS.slice(DEBUT);

test('ALC-482 — la couche universelle existe et couvre tous les objets de contrôle', () => {
  assert.ok(DEBUT > 0, 'la couche est présente dans src/app.css');
  for (const selecteur of ["button:not(.vz-key)", "[role='switch']", "[role='radio']", "[role='tab']", 'summary', "input[type='range']"]) {
    assert.ok(COUCHE.includes(selecteur), `la couche couvre : ${selecteur}`);
  }
  assert.ok(COUCHE.includes("data-skeuo='off'"), 'échappatoire documentée pour un contrôle qui doit rester nu');
});

test('ALC-482 — matière physique : relief, chanfrein, LED d’état, enfoncement', () => {
  assert.ok(COUCHE.includes('linear-gradient(180deg'), 'le capot a une matière (dégradé vertical)');
  assert.ok(COUCHE.includes('::before'), 'le chanfrein passe par un pseudo-élément');
  assert.ok(COUCHE.includes('::after'), 'la LED aussi');
  assert.ok(COUCHE.includes(":is([aria-pressed='true'], [aria-checked='true'], .on)::after"), 'la LED s’allume sur les états ACTIFS');
  assert.ok(COUCHE.includes(':active') && COUCHE.includes('transform: translateY(1px)'), 'enfoncement mécanique');
  assert.ok(COUCHE.includes(':focus-visible') && COUCHE.includes('outline: 2px solid var(--vz-gold'), 'focus visible, jamais supprimé');
  assert.ok(COUCHE.includes("[aria-disabled='true']"), 'état désactivé traité');
});

test('ALC-482 — performance : aucune box-shadow animée à 60 fps', () => {
  const transitions = COUCHE.match(/transition:[^;]+;/g) ?? [];
  assert.ok(transitions.length > 0, 'la couche déclare ses transitions explicitement');
  for (const t of transitions) {
    assert.ok(!t.includes('box-shadow'), `transition interdite : ${t.trim()}`);
    assert.ok(!t.includes('all'), `transition « all » interdite : ${t.trim()}`);
  }
  assert.ok(!/animation:[^;]*box-shadow/.test(COUCHE), 'aucune animation d’ombre');
  // Les ombres présentes sont STATIQUES (relief) : elles ne figurent dans aucune transition.
  assert.ok(COUCHE.includes('box-shadow:'), 'le relief statique reste permis');
});

test('ALC-482 — mouvement réduit : les transitions sont coupées, le contrôle reste lisible', () => {
  const garde = COUCHE.slice(COUCHE.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.ok(garde.length > 0, 'la garde existe dans la couche');
  assert.ok(garde.includes('transition: none'), 'les transitions sont coupées');
  assert.ok(garde.includes('transform: none'), 'et l’enfoncement aussi');
});

test('ALC-482 — sliders : rail encastré et cabochon, plus jamais le widget natif', () => {
  assert.ok(COUCHE.includes('-webkit-appearance: none'), 'apparence native retirée');
  assert.ok(COUCHE.includes('::-webkit-slider-runnable-track') && COUCHE.includes('::-moz-range-track'), 'rail encastré sur les deux moteurs');
  assert.ok(COUCHE.includes('::-webkit-slider-thumb') && COUCHE.includes('::-moz-range-thumb'), 'cabochon sur les deux moteurs');
  assert.ok(COUCHE.includes('inset 0 2px 4px rgba(0, 0, 0, 0.9)'), 'le rail est CREUSÉ (ombre intérieure)');
});

test('ALC-482 — la couche ne se bat pas contre le socle VzKey', () => {
  assert.ok(COUCHE.includes(':not(.vz-key)'), 'VzKey est exclu de la couche de rattrapage');
  assert.ok(COUCHE.includes(':not(.venezia-key)'), 'et la primitive historique aussi');
  // L'audit n'a trouvé AUCUN doublon conflictuel : app.css ne définit que les jetons --vz-key-*,
  // la classe .vz-key vit dans VzKey.svelte (scoped). On le verrouille ici.
  assert.ok(!/^\.vz-key\s*\{/m.test(CSS), 'app.css ne redéfinit pas la classe du socle');
  assert.ok(CSS.includes('--vz-key-h:'), 'il ne porte que les jetons de hauteur du socle');
  assert.ok(lire('src/lib/components/VzKey.svelte').includes('  .vz-key {'), 'la classe du socle vit dans son composant');
});

/**
 * ALC-483 — GARDE-FOU DE RÉGRESSION SUR LES ÉCHAPPATOIRES.
 *
 * `data-skeuo="off"` retire un contrôle de la couche skeuomorphique. C'est une exception, pas un
 * raccourci : chaque emploi doit être justifié et déclaré ici. Le compte ne peut pas augmenter sans
 * qu'une raison soit écrite — sinon la règle d'ALC-481 se vide par la petite porte.
 */
const ECHAPPATOIRES_JUSTIFIEES: Record<string, string> = {
  // 'Composant.svelte': 'raison — quel contrôle, et pourquoi il doit rester nu',
};

test('ALC-483 — aucune échappatoire data-skeuo="off" non déclarée', () => {
  const dossiers = ['src/lib/components', 'src/routes'];
  const trouves: string[] = [];
  for (const dossier of dossiers) {
    for (const fichier of readdirSync(fileURLToPath(new URL(`../${dossier}`, import.meta.url)))) {
      if (!fichier.endsWith('.svelte')) continue;
      const source = lire(`${dossier}/${fichier}`);
      const n = (source.match(/data-skeuo="off"/g) ?? []).length;
      if (n > 0) trouves.push(`${fichier} ×${n}`);
    }
  }
  const declarees = Object.keys(ECHAPPATOIRES_JUSTIFIEES);
  const nonDeclarees = trouves.filter((t) => !declarees.some((d) => t.startsWith(d)));
  assert.deepEqual(nonDeclarees, [], 'toute échappatoire doit être déclarée avec sa raison');
  assert.deepEqual(trouves, [], 'aucune échappatoire en service : la couche couvre tout');
});
