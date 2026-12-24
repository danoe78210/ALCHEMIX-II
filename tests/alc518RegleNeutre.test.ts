// ALC-518 — Règle neutre : le ruban coloré disparaît, seules les bornes restent.
//
// Après ALC-517, la rangée n'était plus une file de cases — mais elle restait un RUBAN teinté sur
// toutes les mesures : la règle entière était colorée, donc elle ne montrait plus rien en particulier.
//
// Ce que ce contrat verrouille :
//   · un filet laiton CONTINU et NEUTRE (#4f4539, 2 px) porte la règle ;
//   · seuls trois faits s'y matérialisent — BORNES de coupe (trait doré), état MUET (atténuation
//     claire), clip SÉLECTIONNÉ (cadre doré) ;
//   · l'actif n'a plus aucun aplat ;
//   · plus de `title` natif sur les cases : l'inspection est dans la barre, et un tooltip flottant
//     masquait le centre entre A et B ;
//   · les zones de clic/survol restent une par mesure, à 26 px (≥ 24 px de la charte).
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc518RegleNeutre.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');

test('ALC-518-1 — la règle est un filet laiton neutre, pas un ruban coloré', () => {
  assert.ok(ATELIER.includes('class="relative flex h-[14px] w-full items-center" data-regle="neutre"'),
    'la règle est identifiée comme neutre');
  assert.ok(ATELIER.includes('<span class="absolute inset-x-0 h-[2px]" style="background:#4f4539"></span>'),
    'filet continu de 2 px, couleur laiton sombre');
  // Plus aucun aplat de canal sur une mesure active.
  assert.equal(ATELIER.includes("data-segment={clipDe(d, bar)?.muted ? 'muet' : 'actif'}"), false,
    'l’actif ne porte plus de segment');
  assert.equal(/background-color:\{couleurCase\(d, clipDe\(d, bar\)\)\}/.test(ATELIER), true,
    'la couleur ne sert plus qu’au muet');
  const i = ATELIER.indexOf('data-segment="muet"');
  assert.ok(ATELIER.slice(i, i + 260).includes('couleurCase'), 'et c’est bien le muet qui la porte');
});

test('ALC-518-2 — seules les BORNES de coupe marquent le clip', () => {
  assert.ok(ATELIER.includes("function borneDe(d: 'A' | 'B', bar: number): 'debut' | 'fin' | 'deux' | null {"),
    'les bornes sont calculées par une loi');
  assert.ok(ATELIER.includes("data-borne=\"debut\""), 'borne de début');
  assert.ok(ATELIER.includes("data-borne=\"fin\""), 'borne de fin');
  const i = ATELIER.indexOf('data-borne="debut"');
  const bloc = ATELIER.slice(Math.max(0, i - 200), i + 200);
  assert.ok(bloc.includes('w-[2px]') && bloc.includes('#edbf7a'), 'trait doré de 2 px');
  assert.ok(bloc.includes('left-0'), 'posé au bord gauche de la mesure');
  // Un clip d'une seule mesure porte les DEUX bornes.
  assert.ok(ATELIER.includes("borneDe(d, bar) === 'debut' || borneDe(d, bar) === 'deux'"), 'les deux bornes gérées');
});

test('ALC-518-3 — le muet s’atténue, il ne se colore pas', () => {
  const i = ATELIER.indexOf('data-segment="muet"');
  const bloc = ATELIER.slice(i, i + 300);
  assert.ok(bloc.includes('height:{hauteurCase(clipDe(d, bar))}'), 'hauteur réduite par la loi');
  assert.ok(bloc.includes('opacity:{opaciteCase(clipDe(d, bar))}'), 'atténuation par la loi');
  assert.ok(ATELIER.includes("return clip?.muted ? '40%' : '100%';"), '40 % quand muet');
  assert.ok(ATELIER.includes('return clip?.muted ? 0.45 : 1;'), '45 % d’opacité');
});

test('ALC-518-4 — plus aucun tooltip flottant : l’inspection est dans la barre', () => {
  assert.equal(ATELIER.includes('title={`M${bar} · '), false, 'aucun title natif sur les cases');
  assert.ok(ATELIER.includes('data-testid="workshop-inspect"'), 'inspection dans la barre supérieure');
  // Le nom accessible reste, lui : un lecteur d'écran ne dépend pas d'un tooltip.
  assert.ok(ATELIER.includes('aria-label={clipDe(d, bar) ? `${clipDe(d, bar)?.label} mesure ${bar}'),
    'nom accessible conservé sur la case');
  assert.ok(ATELIER.includes('onmouseenter={() => (survol = { deck: d, bar })}'), 'le survol alimente l’inspection');
});

test('ALC-518-5 — les gestes restent possibles mesure par mesure', () => {
  assert.ok(ATELIER.includes('class="relative h-[26px] flex-1 min-w-0 border-0 bg-transparent flex items-center justify-center"'),
    'cible de 26 px (≥ 24 px)');
  assert.ok(ATELIER.includes('onclick={(e) => (e.altKey ? glisserSource(bar) : clicBande(d, bar))}'),
    'clic et Alt+clic conservés');
  assert.ok(ATELIER.includes('data-testid={`workshop-cell-${d}-${bar}`}'), 'identifiants de case intacts');
});

test('ALC-518-6 — repères espacés et charte', () => {
  assert.ok(ATELIER.includes('ph.bars.find((b) => (b - 1) % 8 === 0)'), 'un repère toutes les 8 mesures');
  assert.ok(ATELIER.includes('>M{repere}</span>'), 'écrit M<n>');
  assert.ok(ATELIER.includes('tabular-nums') && ATELIER.includes('whitespace-nowrap'), 'charte');
  assert.equal((ATELIER.match(/h-screen/g) ?? []).length, 1, 'un seul h-screen, sur la surcouche');
  assert.equal(/@keyframes/.test(ATELIER), false, 'aucune animation');
});
