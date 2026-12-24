// ALC-517 — Fin du « chapelet de rectangles » sous PLATINE A et PLATINE B.
//
// Constat post-ALC-516 sur capture réelle : malgré la suppression des textes, la rangée restait une
// file de cases bordées, une par mesure — l'œil lit une grille, pas un montage.
//
// Ce que ce contrat verrouille :
//   · aucun interstice et aucune bordure entre deux mesures d'un même clip → un RAIL continu ;
//   · l'arrondi ne marque que les deux extrémités réelles du clip ;
//   · la case reste une cible de 26 px, transparente (le dessin vit dans le segment) ;
//   · les repères de mesure s'espacent de 8 en 8 (M1, M9, M17, M25…) ;
//   · `workshop-inspect` reste la seule inspection.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc517Rail.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');

test('ALC-517-1 — plus d’interstice : le rail est continu d’une mesure à l’autre', () => {
  assert.ok(ATELIER.includes('<div class="flex gap-0">'), 'la rangée n’a plus d’interstice');
  assert.equal(ATELIER.includes('<div class="flex gap-[2px]">'), false, 'l’ancien `gap-[2px]` a disparu');
});

test('ALC-517-2 — aucune bordure par mesure : la case est une zone de clic transparente', () => {
  assert.ok(ATELIER.includes('class="relative h-[26px] flex-1 min-w-0 border-0 bg-transparent flex items-center justify-center"'),
    'la case ne dessine plus rien');
  assert.equal(ATELIER.includes('rounded-sm border flex items-center justify-center'), false, 'plus de case bordée');
  // La cible garde ses 26 px : la charte exige ≥ 24 px.
  assert.ok(ATELIER.includes('h-[26px] flex-1 min-w-0 border-0'), 'la cible de clic est conservée');
  // Le style de la case ne porte plus de bordure, seulement la sélection.
  const i = ATELIER.indexOf('style="outline:{selection === clipDe(d, bar)?.id');
  assert.notEqual(i, -1, 'le style de la case ne porte que l’outline de sélection');
  const fin = ATELIER.indexOf('"', i + 7);
  assert.equal(/border-color/.test(ATELIER.slice(i, fin)), false, 'aucune bordure dynamique par case');
});

test('ALC-517-3 — les BORNES du clip sont calculées par une loi (ALC-518 : plus d’arrondi de bande)', () => {
  // ALC-518 a remplacé l'arrondi de ruban par une règle neutre : ce sont les BORNES qui marquent le clip.
  assert.ok(ATELIER.includes("function borneDe(d: 'A' | 'B', bar: number): 'debut' | 'fin' | 'deux' | null {"),
    'les bornes sont calculées par une loi');
  const i = ATELIER.indexOf('function borneDe');
  const bloc = ATELIER.slice(i, i + 700);
  assert.ok(bloc.includes('const debut = Math.round(clip.targetStartBar);'), 'borne gauche du clip');
  assert.ok(bloc.includes('const fin = Math.round(clip.targetStartBar + clip.durationBars - 1);'), 'borne droite');
  assert.ok(bloc.includes("if (gauche && droite) return 'deux';"), 'clip d’une seule mesure : deux bornes');
  assert.ok(bloc.includes("if (gauche) return 'debut';"), 'début de clip');
  assert.ok(bloc.includes("if (droite) return 'fin';"), 'fin de clip');
  assert.ok(bloc.includes('return null;'), 'au milieu : aucune borne, la règle reste neutre');
});

test('ALC-517-4 — la règle mesure 14 px, la case garde 26 px (ALC-518 : filet neutre)', () => {
  assert.ok(ATELIER.includes('class="relative flex h-[14px] w-full items-center" data-regle="neutre"'), 'règle de 14 px, neutre');
  assert.ok(ATELIER.includes('height:{hauteurCase(clipDe(d, bar))}'), 'hauteur du muet par la loi (40 %)');
  assert.ok(ATELIER.includes('opacity:{opaciteCase(clipDe(d, bar))}'), 'atténuation du muet');
  assert.ok(ATELIER.includes('<span class="absolute inset-x-0 h-[2px]" style="background:#4f4539"></span>'), 'le filet laiton continu');
});

test('ALC-517-5 — repères espacés de 8 mesures, inspection intacte', () => {
  assert.ok(ATELIER.includes('{@const repere = ph.bars.find((b) => (b - 1) % 8 === 0)}'), 'un repère toutes les 8 mesures');
  assert.ok(ATELIER.includes('{#if repere !== undefined}'), 'et seulement quand la phrase en contient un');
  assert.ok(ATELIER.includes('>M{repere}</span>'), 'écrit M<n>');
  assert.ok(ATELIER.includes('data-testid="workshop-inspect"'), 'workshop-inspect conservé');
  assert.ok(ATELIER.includes("return 'SURVOLEZ UNE CASE POUR L’INSPECTION';"), 'et son état vide');
});

test('ALC-517-6 — la charte tient et rien n’est animé', () => {
  assert.ok(ATELIER.includes('tabular-nums') && ATELIER.includes('whitespace-nowrap'), 'chiffres tabulaires, pas de retour');
  assert.equal((ATELIER.match(/h-screen/g) ?? []).length, 1, 'un seul h-screen, sur la surcouche');
  assert.equal(/@keyframes/.test(ATELIER), false, 'aucune animation');
  assert.equal(ATELIER.includes('data-skeuo="off"'), false, 'aucune échappatoire');
});
