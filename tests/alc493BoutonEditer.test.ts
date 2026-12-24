// ALC-493 — Le bouton ÉDITER ne réagissait plus : diagnostic mesuré au navigateur, et correctifs.
//
// Ce qui a été MESURÉ (build servi, Chromium, 1440×900) avant correction :
//   · `[data-testid="wave-edit-open"]` existait, n'était PAS désactivé, et un clic JS l'ouvrait ;
//   · mais un clic POINTEUR au centre du bouton tombait sur un AUTRE élément : l'en-tête débordait de
//     66 px hors de sa colonne (clientWidth 350, scrollWidth 416) et les deux touches d'action
//     passaient SOUS la cellule voisine ;
//   · la vue déclarait `h-screen` (900 px) alors que sa cellule en fait 407 → 494 px de débordement,
//     qui rognaient le pied MIXAGE (mesuré à y 673–714 pour une cellule finissant à 421).
//
// Trois causes, trois correctifs, et chacun est verrouillé ici.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc493BoutonEditer.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tempoVerdict } from '$lib/utils/tempo';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const STUDIO = lire('src/lib/components/WaveStudio.svelte');
const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');
const MIXER = lire('src/lib/components/MixerCenter.svelte');
const COQUE = lire('src/routes/+page.svelte');

test('ALC-493 — la vue remplit SA cellule : plus de h-screen dans une cellule de 407 px', () => {
  assert.equal(STUDIO.includes('h-screen'), false, 'la vue ne redéclare plus la hauteur d’écran');
  assert.ok(STUDIO.includes('absolute inset-0 flex flex-col overflow-hidden'), 'elle se pose dans sa cellule');
  assert.ok(MIXER.includes('relative min-h-0 w-full h-full overflow-hidden'), 'et la cellule est positionnée et bornée');
  // L'invariant d'écran de la charte n'est pas perdu : il appartient à la coque de l'app.
  assert.ok(COQUE.includes('h-screen overflow-hidden bg-background'), 'la coque porte h-screen + overflow-hidden');
});

test('ALC-493 — l’atelier est un VRAI plein écran : `relative` ne doit jamais écraser `fixed`', () => {
  const racine = ATELIER.slice(ATELIER.indexOf('role="dialog"'), ATELIER.indexOf('role="dialog"') + 400);
  assert.ok(ATELIER.includes('class="fixed inset-0 z-50 h-screen overflow-hidden'), 'la couche est fixe et plein écran');
  assert.equal(/class="fixed[^"]*\brelative\b/.test(ATELIER), false, 'la classe relative n’est pas ajoutée à la racine');
  // La raison est écrite dans le composant : c’est ce qui empêche la faute de revenir.
  assert.ok(ATELIER.includes('NE JAMAIS ajouter `relative` ici'), 'la mise en garde est dans le code');
  assert.ok(ATELIER.includes('établit déjà le bloc conteneur'), 'et elle explique pourquoi `fixed` suffit');
  // Le tiroir PRÉCISION s’ancre sur ce bloc conteneur sans avoir besoin de `relative`.
  assert.ok(ATELIER.includes('class="absolute top-[72px] right-0 bottom-[28px]'), 'le tiroir est absolu dans l’atelier');
});

test('ALC-493 — l’en-tête ne déborde plus : il passe à la ligne au lieu de sortir de la colonne', () => {
  const entete = STUDIO.slice(STUDIO.indexOf('<header'), STUDIO.indexOf('</header>'));
  assert.ok(entete.includes('flex-wrap'), 'les éléments passent à la ligne');
  assert.ok(entete.includes('min-h-[46px]'), 'la hauteur minimale est préservée');
  assert.ok(entete.includes('min-w-0'), 'et la barre peut se comprimer');
  assert.ok(entete.includes('overflow-hidden'), 'rien ne peut plus dépasser');
  // Les deux touches d’action restent insécables : elles ne se coupent pas en deux lignes.
  // Les deux touches d'action sont enveloppées dans un groupe insécable (shrink-0) : elles ne se
  // coupent pas, et le passage à la ligne se fait AVANT elles, pas au milieu.
  // ALC-512 : une TROISIÈME touche est apparue — SAUVEGARDER (état de compilation/sauvegarde lisible).
  // Elle est, comme les deux autres, dans son propre groupe insécable : 2 → 3.
  assert.equal((entete.match(/<span class="shrink-0">/g) ?? []).length, 3, 'les trois touches sont des groupes insécables');
  assert.ok(entete.includes('cap="copper"') && entete.includes('testid="wave-diagnostic"'), 'les deux touches d’origine');
  assert.ok(entete.includes('testid="wave-save"'), 'et la touche de sauvegarde');
});

test('ALC-493 — le bouton ÉDITER ouvre l’atelier, et n’appelle AUCUNE vue de l’ancien monde', () => {
  assert.ok(STUDIO.includes('testid="wave-edit-open"'), 'le bouton existe');
  assert.ok(STUDIO.includes('onclick={() => (editionOuverte = true)}'), 'il arme l’ouverture');
  assert.ok(STUDIO.includes('<WaveStudioWorkshop bind:open={editionOuverte} />'), 'l’atelier est monté, lié à cet état');
  assert.equal(/disabled=/.test(STUDIO.slice(STUDIO.indexOf('testid="wave-edit-open"') - 260, STUDIO.indexOf('testid="wave-edit-open"'))), false, 'il n’est jamais désactivé');
  // Isolation stricte : aucune vue de l'ancien monde n'est importée ni montée.
  for (const ancien of ['SampleEditorModal', 'BeatgridView', 'ArrangementEditorModal']) {
    assert.equal(STUDIO.includes(`import ${ancien}`), false, `Wave Studio n’importe pas ${ancien}`);
    assert.equal(new RegExp(`<${ancien}[\\s/>]`).test(STUDIO), false, `et ne le monte pas`);
  }
  // L'atelier, lui, porte bien son plein écran et son état vide.
  assert.ok(ATELIER.includes('{#if open}'), 'il se monte sur son état d’ouverture');
  assert.ok(ATELIER.includes('data-testid="workshop-empty"'), 'avec un état vide propre');
  assert.ok(ATELIER.includes('h-screen overflow-hidden'), 'sans barre de défilement');
});

test('ALC-493 — ratioLabel : un ratio n’est affiché QUE s’il est jouable', () => {
  // Le cas signalé : 81,7 ↔ 139,1 (rapport réel 1,70, pas 1,5). Hors tolérance.
  const fort = tempoVerdict({ bpmA: 81.7, bpmB: 139.1 });
  assert.equal(fort.playable, false, '13,5 % d’écart : hors tolérance');
  assert.ok(!/RATIO 3:2/.test(fort.label), 'le libellé n’affirme plus 3:2');
  assert.match(fort.label, /AUCUN RAPPORT · 81,7 ↔ 139,1/, 'il dit l’absence ET la mesure réelle');
  assert.match(fort.label, /STRETCH ~\d+ % OU MESURES/, 'et nomme les deux issues');
  assert.match(fort.detail, /meilleure relation reste 3:2/, 'l’hypothèse reste dans l’infobulle');
  // Le cas symétrique.
  const inverse = tempoVerdict({ bpmA: 139.1, bpmB: 81.7 });
  assert.match(inverse.label, /AUCUN RAPPORT · 139,1 ↔ 81,7/);
  // Et quand le rapport tient, il est affirmé — on n'a pas rendu le libellé muet.
  const bon = tempoVerdict({ bpmA: 82, bpmB: 122.4 });
  assert.equal(bon.playable, true);
  assert.match(bon.label, /RATIO 3:2 · JOUABLE/);
  const meme = tempoVerdict({ bpmA: 120, bpmB: 120 });
  assert.match(meme.label, /MÊME TEMPO · JOUABLE/);
});
