// ALC-339 : pupitre Mashup & IA épuré — recette et profil en symboles Material Symbols, suppression
// des trois commandes redondantes (AUTO VOIX / INST → VOIX / RELAIS → B).
// Lancement : node --import ./tests/loader.mjs --test tests/beatgridMashupSymbols.test.ts
//
// Le composant ne s'importe pas sous `node --test` : le contrat vérifié ici est celui du MARKUP livré.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PATH = fileURLToPath(new URL('../src/lib/components/BeatgridView.svelte', import.meta.url));
const raw = readFileSync(PATH, 'utf8');

/** Retire les commentaires (HTML `<!-- -->` et lignes `//`) : seuls comptent le markup et le code. */
function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .filter((l) => !l.trim().startsWith('//'))
    .join('\n');
}

const SRC = stripComments(raw);

test('les trois commandes redondantes ont disparu du pupitre (markup et code)', () => {
  assert.equal(SRC.includes('AUTO VOIX'), false, 'plus de commande AUTO VOIX');
  assert.equal(SRC.includes('INST → VOIX'), false, 'plus de commande INST → VOIX');
  assert.equal(SRC.includes('RELAIS →'), false, 'plus de commande RELAIS → B / → A');
  // Le code mort associé est retiré (aucun handler orphelin, aucune dérivée vide).
  assert.equal(SRC.includes('launchAutoVocalSync'), false, 'le bouton ne consomme plus launchAutoVocalSync');
  assert.equal(SRC.includes('manualHandler'), false, 'le handler Inst → Voix est supprimé');
  assert.equal(SRC.includes('relayButtonLabel'), false, 'le libellé du bouton relais est supprimé');
});

test('rail de recette : platine + symboles, sémantique portée par aria-label et title', () => {
  assert.ok(SRC.includes('aria-label="Musique A + Voix B"'), 'aria-label complet de la recette 1');
  assert.ok(SRC.includes('aria-label="Voix A + Musique B"'), 'aria-label complet de la recette 2');
  assert.ok(SRC.includes('aria-label="Musique A + Voix B"><span class="vz-rail-deck" aria-hidden="true">A</span>'), 'platine A nommée avant son symbole');
  // Les deux recettes portent les deux mêmes symboles, dans l'ordre inverse (musique/voix ⇄ voix/musique).
  const recipe1 = SRC.slice(SRC.indexOf('aria-label="Musique A + Voix B"'), SRC.indexOf('aria-label="Voix A + Musique B"'));
  const recipe2 = SRC.slice(SRC.indexOf('aria-label="Voix A + Musique B"'), SRC.indexOf('aria-label="Voix A + Musique B"') + 900);
  assert.ok(recipe1.includes('music_note') && recipe1.includes('mic'), 'recette 1 : musique puis voix');
  assert.ok(recipe1.indexOf('music_note') < recipe1.indexOf('mic'), 'recette 1 : la musique précède la voix');
  assert.ok(recipe2.includes('mic') && recipe2.includes('music_note'), 'recette 2 : voix puis musique');
  assert.ok(recipe2.indexOf('mic') < recipe2.indexOf('music_note'), 'recette 2 : la voix précède la musique');
  assert.ok(SRC.includes('vz-rail-plus'), 'séparateur « + » entre les deux platines');
  // Plus aucun libellé textuel long dans le rail.
  assert.equal(SRC.includes('>Musique A + Voix B</button>'), false, 'plus de texte long dans le rail');
  assert.equal(SRC.includes('>Voix A + Musique B</button>'), false, 'plus de texte long dans le rail');
});

test('rail de profil : Club et Cinéma / OST en symboles dédiés', () => {
  assert.ok(SRC.includes('aria-label="Profil Club"'), 'aria-label du profil Club');
  assert.ok(SRC.includes('aria-label="Profil Cinéma / OST"'), 'aria-label du profil Cinéma / OST');
  assert.ok(SRC.includes('title={mixerStore.ostProfileManual ? \'Profil Club'), 'title complet du profil Club');
  assert.ok(SRC.includes('aria-label="Profil Club" onclick={() => mixerStore.setMashupStyleProfile(\'standard\')}><span class="material-symbols-outlined vz-rail-ico" aria-hidden="true">nightlife</span>'), 'icône nightlife du profil Club');
  assert.ok(SRC.includes('aria-hidden="true">movie</span></button>'), 'icône movie du profil Cinéma / OST');
  assert.equal(SRC.includes('>Club</button>'), false, 'plus de texte « Club » nu');
  assert.equal(SRC.includes('Cinéma / OST</button>'), false, 'plus de texte « Cinéma / OST » nu');
  // Bouton = icône seule : le `span` du symbole suit immédiatement la balise ouvrante et la referme
  // juste avant `</button>` — aucun nœud texte visible (le nom accessible vient de l'aria-label).
  assert.ok(
    SRC.includes(
      'aria-label="Profil Club" onclick={() => mixerStore.setMashupStyleProfile(\'standard\')}><span class="material-symbols-outlined vz-rail-ico" aria-hidden="true">nightlife</span></button>'
    ),
    'bouton Club : icône nightlife seule'
  );
  assert.ok(
    SRC.includes(
      'aria-label="Profil Cinéma / OST" onclick={() => mixerStore.setMashupStyleProfile(\'ost-cinema\')}><span class="material-symbols-outlined vz-rail-ico" aria-hidden="true">movie</span></button>'
    ),
    'bouton Cinéma / OST : icône movie seule'
  );
});

test('le bouton direct VOIX A + INST A (COUPER B) reste présent juste sous la recette', () => {
  const iRecipe = SRC.indexOf('aria-label="Voix A + Musique B"');
  const iSolo = SRC.indexOf('VOIX A + INST A (COUPER B)');
  assert.ok(iSolo > iRecipe, 'le bouton direct suit la ligne de recette');
  assert.ok(SRC.slice(iRecipe, iSolo).includes('switchToFullDeckAVocalsCutB'), 'même action store');
});

test('tiroir Outils avancés : ne gardent que les commandes utiles', () => {
  const drawer = SRC.slice(SRC.indexOf('id="vz-advanced-panel"'), SRC.indexOf('id="vz-panel-cues"'));
  assert.ok(drawer.includes('Auto-Mashup 1‑Clic'), 'pipeline Auto-Mashup conservé');
  // ALC-340 : le collage de partition a quitté le tiroir pour le niveau principal du pupitre —
  // le tiroir ne garde que le pipeline Auto-Mashup et les réglages IA.
  assert.equal(drawer.includes('Coller Partition'), false, 'plus de collage enfoui dans le tiroir');
  assert.ok(drawer.includes("aria-label=\"Configurer l'IA Chef d'Orchestre\""), 'réglages IA (tune) conservés');
  assert.ok(!drawer.includes('grid-cols-3'), 'plus de grille à 3 colonnes laissée vide');
  // Aucune règle CSS laissée orpheline par la suppression.
  assert.ok(!SRC.includes('.vz-advanced-panel > .grid'), 'aucun sélecteur CSS mort');
});
