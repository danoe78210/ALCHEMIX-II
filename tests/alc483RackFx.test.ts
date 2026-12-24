// ALC-483 — Migration structurelle skeuomorphique du RACK FX.
//
// Cible : `FxRackView.svelte` portait 18 `<button>` sans socle et 10 `input[type=range]` natifs.
// Le cliquet d'ALC-481 devait descendre de 28 à 0 : il y est.
//
// Ce que ce contrat verrouille :
//   · plus aucun `<button>` plat, plus aucun slider natif dans le rack ;
//   · les 10 paramètres passent par `VzRail`, qui PORTE la valeur sur son cabochon ;
//   · les contrôles trop courts pour une touche de 32 px (pastilles de mode, cabochons LED, pavés ±)
//     utilisent les primitives sœurs `.vz-chip` / `.vz-led` / `.vz-pad` — mêmes matière et laiton,
//     hauteur préservée, donc la grille du rack et `h-screen overflow-hidden` ne bougent pas ;
//   · chaque contrôle expose un `data-testid` : le rack était le seul composant sans aucun identifiant.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc483RackFx.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const RACK = lire('src/lib/components/FxRackView.svelte');
const RAIL = lire('src/lib/components/VzRail.svelte');
const CSS = lire('src/app.css');

test('ALC-483 — le rack n’a plus un seul contrôle plat ni un seul slider natif', () => {
  const tags = (() => {
    const out: string[] = [];
    let i = 0;
    while (true) {
      i = RACK.indexOf('<button', i);
      if (i < 0) break;
      let j = i + 7;
      while (j < RACK.length && !(RACK[j] === '>' && RACK[j - 1] !== '=')) j += 1;
      out.push(RACK.slice(i, j + 1));
      i = j + 1;
    }
    return out;
  })();
  const marqueurs = ['vz-chip', 'vz-led', 'vz-pad', 'VzKey', 'brass', 'oxblood'];
  const plats = tags.filter((t) => !marqueurs.some((m) => t.includes(m)));
  assert.deepEqual(plats, [], 'aucun <button> nu dans le rack');
  assert.equal(RACK.includes('type="range"'), false, 'aucun slider natif : les 10 paramètres passent par VzRail');
  assert.equal((RACK.match(/<VzRail/g) ?? []).length, 10, 'les 10 paramètres du rack sont des rails');
});

test('ALC-483 — le rail porte la valeur : cabochon, remplissage, valeur lisible', () => {
  assert.ok(RAIL.includes('vz-rail-well'), 'le rail est creusé');
  assert.ok(RAIL.includes('vz-rail-fill'), 'la portion parcourue est en laiton');
  assert.ok(RAIL.includes('vz-rail-knob'), 'un cabochon court sur le rail');
  assert.ok(RAIL.includes('vz-rail-value'), 'la VALEUR est affichée sur le contrôle');
  assert.ok(RAIL.includes('tabular-nums') === false, 'la tabularité est portée par le CSS, pas par le gabarit');
  assert.ok(CSS.includes('font-variant-numeric: tabular-nums'), 'et le CSS la pose');
  assert.ok(RAIL.includes('type="range"'), 'l’input natif reste dessous : clavier et lecteur d’écran intacts');
  assert.ok(RAIL.includes('opacity: 0') === false || CSS.includes('.vz-rail-input'), 'il est rendu transparent par le CSS');
  assert.ok(CSS.includes('.vz-rail-input') && CSS.includes('opacity: 0'), 'transparent, mais plein cadre');
  assert.ok(RAIL.includes('aria-label={label}'), 'chaque rail porte un nom accessible');
});

test('ALC-483 — les primitives sœurs préservent la hauteur du rack', () => {
  // Une touche VzKey fait 32 px au minimum : elle ne peut pas remplacer une pastille de 20 px dans une
  // carte à `overflow-hidden` sans clipper la grille. D'où .vz-chip / .vz-led / .vz-pad.
  for (const classe of ['.vz-chip', '.vz-led', '.vz-pad']) {
    assert.ok(CSS.includes(classe), `la primitive ${classe} existe`);
  }
  assert.ok(CSS.includes(".vz-chip[aria-pressed='true']"), 'la pastille retenue est dorée : l’état se lit SUR elle');
  assert.ok(CSS.includes(".vz-led[aria-pressed='true']::after"), 'le cabochon s’allume sur aria-pressed');
  assert.ok(CSS.includes('--led'), 'et prend la couleur de son slot');
  assert.ok(RACK.includes('class="vz-led shrink-0"'), 'les 3 cabochons gardent leur taille d’origine');
  assert.ok(RACK.includes('class="vz-chip'), 'les pastilles de mode aussi');
  assert.ok(RACK.includes('class="vz-pad'), 'les pavés ± aussi');
});

test('ALC-483 — l’état est dit, pas seulement coloré', () => {
  assert.equal((RACK.match(/aria-pressed=/g) ?? []).length >= 8, true, 'les pastilles et cabochons portent aria-pressed');
  assert.ok(RACK.includes('reason='), 'le contrôle désactivé porte sa raison écrite');
  assert.ok(RACK.includes('Aucun enregistrement FX à envoyer'), 'et la raison est explicite');
  // 14 `data-testid` sur les boutons + 10 `testid` passés aux rails : le rack, qui n'avait AUCUN
  // identifiant avant cette passe, en expose désormais sur chaque contrôle.
  // ALC-483 Étape 5 (Lot C) : +3 — les badges « INACTIF — CLIQUER POUR ACTIVER » étaient des <span>
  // dans un <label>, donc ils INVITAIENT au clic sans être cliquables. Ils sont devenus de vrais
  // boutons (aria-pressed, data-testid, clavier) : 14 → 17.
  assert.equal((RACK.match(/data-testid/g) ?? []).length, 17, 'les boutons du rack sont identifiables');
  assert.equal((RACK.match(/testid="fx-rail-/g) ?? []).length, 10, 'et les 10 rails aussi');
});

test('ALC-483 — la grille du rack et l’écran ne bougent pas', () => {
  assert.ok(RACK.includes('grid grid-cols-3 gap-1 flex-1 min-h-0'), 'la grille 3 colonnes est intacte');
  assert.ok(RACK.includes('flex flex-col gap-1 flex-1 min-h-0 overflow-hidden'), 'la colonne reste bornée et sans débordement');
  assert.ok(RACK.includes('overflow-hidden'), 'aucun débordement introduit');
  assert.ok(!RACK.includes('h-screen'), 'le rack ne redéfinit pas la hauteur d’écran');
  assert.ok(RACK.includes('tabular-nums'), 'les compteurs restent tabulaires');
  assert.ok(RACK.includes('whitespace-nowrap'), 'et les libellés restent sur une ligne');
});
