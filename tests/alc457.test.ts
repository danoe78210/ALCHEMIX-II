// ALC-457 — TROIS INCOHÉRENCES DE L'ÉDITEUR VOCAL, ET LEURS GARDE-FOUS.
// (1) ALIGNER B SUR A-DÉBUT / CADRER B DANS [A-DÉBUT, A-FIN] étaient actifs avant la pose des repères :
//     l'utilisateur cliquait dans le vide. (2) La barre d'édition de plage s'insérait dynamiquement
//     au-dessus des voies et déplaçait verticalement les huit canaux. (3) Le guide des repères était un
//     trait plein, confondu avec la grille de mesures.
// ALC-468 : le point (1) est SANS OBJET — les deux gestes manuels ont été RETIRÉS (doublon de
//     « CALER SUR LA VOIX A », qui lit désormais le début AUDIBLE de la voix). Les garde-fous (2) et (3)
//     restent en vigueur, et le guide pointe la voix, pas le bord du clip.
// Lancement : node --import ./tests/loader.mjs --test tests/alc457.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lf = (s: string) => s.replace(/\r\n?/g, '\n');
const MODAL = lf(readFileSync(fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)), 'utf8'));

test('ALC-457 / ALC-463 — la barre de plage est CONTEXTUELLE et ne déplace plus les voies', () => {
  // ALC-463 : la barre n'apparaît qu'avec une plage. Le saut vertical qu'ALC-457 redoutait ne peut plus
  // se produire : la barre vit dans le TIROIR, qui défile, et non plus au-dessus des huit voies.
  assert.match(MODAL, /\{#if selection\}\s*\n?\s*<fieldset[\s\S]{0,200}?data-testid="sample-range-bar"/, 'la barre n’existe qu’avec une plage');
  assert.match(MODAL, /<\/fieldset>/, 'et elle est refermée');
  assert.match(MODAL, /AUCUNE PLAGE — tracez une zone à l’outil PLAGE/, 'l’état sans plage est dit, pas muet');
  assert.match(MODAL, /data-testid="sample-range-empty"/, 'sans plage, une seule ligne remplace la barre grisée');
  assert.match(MODAL, /fieldset\.erange \{ border: 0; margin: 0;[^}]*min-height: 30px; \}/, 'hauteur PLANCHER conservée');
  assert.match(MODAL, /\.erangelbl \{ flex: 1 0 100%; \}/,
    'le libellé occupe sa propre ligne : la hauteur de la barre ne dépend plus du texte de sélection');
});

test('ALC-457 — le guide des repères est POINTILLÉ, discret, et traverse bien jusqu’à VOIX B', () => {
  assert.match(MODAL, /\.eguide \{[^}]*repeating-linear-gradient\(180deg, rgba\(214,200,184,\.5\) 0 3px, transparent 3px 7px\);/,
    'le guide est un pointillé, plus un trait plein confondu avec la grille');
  assert.match(MODAL, /\.eguide\.end \{[^}]*repeating-linear-gradient\(180deg, rgba\(255,180,171,\.42\)/,
    'le repère FIN garde sa teinte propre, en pointillé plus sourd');
  // le guide est rendu DANS la boucle des voies : chaque voie en dessine son segment à la même abscisse,
  // d'où un trait continu qui prolonge les repères de VOIX A jusqu'à VOIX B.
  const iLanes = MODAL.indexOf('{#each visibleLanes as lane (lane.key)}');
  const iGuides = MODAL.indexOf('{#each vocalGuides as g (');
  const iFin = MODAL.indexOf('{/each}', MODAL.indexOf('{#each lane.clips as clip'));
  assert.ok(iLanes > 0 && iGuides > iLanes, 'le guide est rendu par voie, après l’ouverture de la boucle des voies');
  assert.ok(iFin > iGuides, 'et il est bien à l’intérieur du corps de chaque voie');
  assert.match(MODAL, /data-guide=\{g\.label\}/, 'chaque segment porte le nom du repère qu’il prolonge');
  // ALC-457-5 : le nom est porté par chaque segment, mais PEINT une seule fois — sur la voie qui porte
  // le repère. Répété, il écrivait « VOIX A » sur les voies de B et brouillait le coin de chaque clip.
  assert.match(MODAL, /\.eguide::after \{ content: none; \}/, 'le nom n’est plus peint sur tous les segments');
  assert.match(MODAL, /\.erow\[data-lane='A:vocals'\] \.eguide::after \{ content: attr\(data-guide\);/,
    'il n’est peint que sur la voie qui porte les repères');
});
