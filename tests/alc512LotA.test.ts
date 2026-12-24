// ALC-512 Lot A — les trois dernières sous-tâches d'ALC-485, verrouillées.
//
//   ALC-485-5  la hauteur libre du centre porte un repère CENTRÉ, plus un paragraphe collé en haut ;
//   ALC-485-6  les touches d'une même rangée partagent une largeur commune (grille) et la remplissent ;
//   ALC-485-7  l'en-tête se lit en DEUX groupes — identité à gauche, horloge encastrée à droite.
//
// Le contrat existant tests/alc485Ergo.test.ts reste inchangé : ce fichier ne le duplique pas.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc512LotA.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const VUE = lire('src/lib/components/WaveStudio.svelte');

/** Découpe le fichier entre deux ancres (bornes incluses). */
const entre = (a: string, b: string): string => {
  const i = VUE.indexOf(a);
  const j = VUE.indexOf(b, i);
  assert.notEqual(i, -1, `ancre absente : ${a}`);
  assert.notEqual(j, -1, `ancre absente : ${b}`);
  return VUE.slice(i, j);
};

test('ALC-512-8 — l’en-tête se lit en deux groupes : identité à gauche, horloge à droite', () => {
  const entete = entre('<header', '</header>');
  // Groupe IDENTITÉ : icône + titre + verdict de tempo, dans un conteneur qui peut se comprimer.
  assert.ok(entete.includes('<span class="flex items-center gap-2 min-w-0 shrink">'), 'un groupe identité comprimable');
  assert.ok(entete.includes('WAVE STUDIO'), 'le titre y vit');
  assert.ok(entete.includes('data-testid="wave-ratio"'), 'et le verdict de tempo aussi');
  // Groupe HORLOGE : compteur • chrono et BPM réunis dans un cadran encastré.
  assert.ok(entete.includes('data-testid="wave-clockgroup"'), 'un cadran d’horloge distinct');
  const cadran = entre('data-testid="wave-clockgroup"', '</header>');
  assert.ok(cadran.includes('data-testid="wave-clock"') && cadran.includes('data-testid="wave-bpm"'), 'compteur et BPM ensemble');
  assert.ok(/tabular-nums/.test(cadran), 'chiffres tabulaires');
  // Les deux groupes se suivent : l'horloge n'est plus mêlée au libellé.
  assert.ok(entete.indexOf('wave-ratio') < entete.indexOf('wave-clockgroup'), 'l’identité précède l’horloge');
});

test('ALC-512-9 — chaque rangée de touches est une GRILLE : une largeur commune, pas trois largeurs', () => {
  assert.ok(VUE.includes('grid grid-cols-3 items-center gap-1.5 min-w-0" data-testid="wave-transport"'), 'transport : trois colonnes égales');
  assert.ok(VUE.includes('grid grid-cols-2 items-center gap-1.5 min-w-0 rounded-lg'), 'calage : deux colonnes égales');
  // Chaque touche de ces rangées remplit sa colonne (`expand` → width:100% côté VzKey).
  for (const tid of ['wave-play', 'wave-stop', 'wave-clic', 'wave-align', 'wave-swap']) {
    const i = VUE.indexOf(`testid="${tid}"`);
    assert.notEqual(i, -1, `${tid} présent`);
    const debut = VUE.lastIndexOf('<VzKey', i);
    const balise = VUE.slice(debut, i);
    assert.ok(/expand/.test(balise), `${tid} remplit sa colonne`);
  }
});

test('ALC-512-10 — la hauteur libre du centre est nommée, pas abandonnée', () => {
  const vide = entre('<div class="flex h-full min-h-0 flex-col items-center justify-center gap-1.5 text-center px-3"', '{/if}');
  assert.ok(vide.includes('items-center') && vide.includes('justify-center'), 'le repère est centré');
  assert.ok(vide.includes('h-full min-h-0'), 'et occupe la hauteur disponible');
  assert.ok(vide.includes('role="status"'), 'il s’annonce aux lecteurs d’écran');
  assert.ok(vide.includes('Aucun montage appliqué'), 'le texte dit quoi faire');
  // Plus de paragraphe nu collé en haut du vide.
  assert.equal(VUE.includes('<p class="font-mono text-[11px] text-[#9b8f80] leading-relaxed">'), false, 'l’ancien paragraphe a disparu');
});

test('ALC-512-11 — les invariants de forme tiennent toujours', () => {
  assert.ok(VUE.includes('min-h-0') && VUE.includes('min-w-0'), 'les planchers de compression sont là');
  assert.ok(VUE.includes('truncate'), 'les libellés longs se tronquent');
  assert.ok(VUE.includes('flex-wrap'), 'l’en-tête peut passer à la ligne');
  assert.equal(VUE.includes('h-screen'), false, 'la vue ne redéfinit pas la hauteur d’écran');
  assert.ok(VUE.includes('tabular-nums') && VUE.includes('whitespace-nowrap'), 'chiffres tabulaires, pas de retour à la ligne');
  // La touche SAUVEGARDER et son état restent en place (Lot A interrompu puis repris).
  assert.ok(VUE.includes('testid="wave-save"'), 'la touche de sauvegarde (prop `testid` de VzKey)');
  assert.ok(VUE.includes('data-testid="wave-save-state"'), 'et l’état de sauvegarde, qui est un span');
  assert.ok(VUE.includes("from '$lib/ipc/client'"), 'et l’IPC de sauvegarde est importé');
});
