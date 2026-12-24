// ALC-515 — Refonte de lisibilité de l'ATELIER : hauteur des 8 waveforms, contraste, blocs de clips.
//
// Trois constats faits sur une capture réelle de l'atelier :
//   1. les 8 pistes (VOIX / BATT / BASSE / AUTRE × 2 platines) faisaient ~20 px de haut — les attaques
//      de batterie et les entrées vocales ne se lisaient plus ;
//   2. sous M1…M29, tous les rectangles se ressemblaient : aucun libellé, aucune distinction entre
//      actif, muet, fondu et sélectionné ;
//   3. un vide noir inutilisé occupait le bas de la fenêtre.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc515Atelier.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');
const CANVAS = lire('src/lib/components/WaveCanvas.svelte');

test('ALC-515-1 — les deux voies SE PARTAGENT la hauteur, plus de vide noir en bas', () => {
  assert.ok(ATELIER.includes('<section class="min-h-0 flex-1 flex flex-col gap-1" data-testid={`workshop-lane-${d}`}>'),
    'chaque voie prend sa part de la hauteur');
  assert.ok(ATELIER.includes('flex-1 min-h-0 grid grid-rows-4 gap-[2px]" data-testid={`workshop-waves-${d}`}'),
    'les 4 registres occupent cette hauteur en 4 rangées égales');
  // Plus de bloc tassé en haut : la rangée des ondes n'est plus `shrink-0` sur une hauteur fixe.
  assert.equal(ATELIER.includes('<div class="flex flex-col gap-[2px] shrink-0" data-testid={`workshop-waves-${d}`}>'), false,
    'l’ancien empilement figé a disparu');
  assert.ok(ATELIER.includes('min-w-0 min-h-0'), 'les rangées peuvent se comprimer sans ascenseur global');
});

test('ALC-515-2 — le canvas REMPLIT sa boîte et suit le devicePixelRatio à la nouvelle hauteur', () => {
  assert.ok(ATELIER.includes('fill\n') || ATELIER.includes('fill}'), 'l’atelier passe `fill` au canvas');
  assert.equal(ATELIER.includes('height={20}'), false, 'la hauteur figée de 20 px a disparu');
  assert.ok(CANVAS.includes('fill?: boolean'), 'le canvas accepte le mode remplissage');
  assert.ok(CANVAS.includes('const hCourante = fill ? Math.max(8, el.clientHeight || height) : height;'),
    'la hauteur mesurée remplace la constante');
  assert.ok(CANVAS.includes('el.height = Math.max(1, Math.round(hCourante * dpr));'),
    'le bitmap haute densité suit cette hauteur');
  assert.ok(CANVAS.includes("style={fill ? 'height:100%' : `height:${height}px`}"), 'et le style suit aussi');
  // Le redessin sur changement de taille existe déjà (ResizeObserver) — il est ce qui rend le fill vivant.
  assert.ok(CANVAS.includes('ResizeObserver'), 'le redimensionnement redessine');
});

test('ALC-515-3 — contraste relevé, gain visuel déclaré et monotone', () => {
  assert.ok(CANVAS.includes('globalAlpha = 0.42'), 'corps RMS densifié (0,34 → 0,42)');
  assert.ok(CANVAS.includes('? 1 : 0.85'), 'crête ordinaire relevée (0,72 → 0,85)');
  assert.ok(CANVAS.includes('Math.min(1, colonnes[x].rms * 1.3)'), 'gain ×1,30 sur le corps, borné');
  assert.ok(CANVAS.includes('Math.min(1, colonnes[x].peak * 1.15)'), 'gain ×1,15 sur les crêtes, borné');
  // Le gain est appliqué APRÈS la calibration par registre, et le seuil de transitoire ne bouge pas.
  const iCal = CANVAS.indexOf('calibrerColonnes(brutes, cible)');
  const iGain = CANVAS.indexOf('colonnes[x].rms * 1.3');
  assert.ok(iCal !== -1 && iGain > iCal, 'la calibration précède le gain');
  assert.ok(CANVAS.includes('indiceTransitoire(colonnes[x]) > 0.45'), 'le seuil de transitoire est inchangé');
});

test('ALC-515-4 — chaque état de case a sa MATIÈRE, pas seulement sa couleur', () => {
  // actif → aplat du canal ; muet → hachures et pas d'aplat ; fondu → triangles dorés aux coins.
  assert.ok(ATELIER.includes('function fondCase('), 'le fond est composé en couches');
  assert.ok(ATELIER.includes("linear-gradient(135deg,#edbf7a 0 5px,transparent 5px)"), 'fondu d’ENTRÉE : triangle au coin haut-gauche');
  assert.ok(ATELIER.includes("linear-gradient(225deg,#edbf7a 0 5px,transparent 5px)"), 'fondu de SORTIE : triangle au coin haut-droit');
  // ALC-516 a remplacé les hachures par la géométrie : le contrat vérifie la hauteur réduite.
  assert.ok(ATELIER.includes("function hauteurCase(clip: SampleClip | null): string { return clip?.muted ? '40%' : '100%'; }"), 'muet : hauteur réduite');
  assert.ok(ATELIER.includes("function opaciteCase(clip: SampleClip | null): number { return clip?.muted ? 0.45 : 1; }"), 'muet : atténué');
  // Les triangles sont posés AVANT les hachures, sinon un clip muet les masquerait.
  const iIn = ATELIER.indexOf('linear-gradient(135deg)');
  const iIn2 = ATELIER.indexOf('linear-gradient(135deg,', ATELIER.indexOf('function fondCase'));
  assert.ok(iIn2 !== -1, 'les triangles de fondu sont dans `fondCase`');
  assert.equal(/repeating-linear-gradient\(45deg/.test(ATELIER), false, 'ALC-516 : plus aucune hachure');
  // sélectionné → bordure or, portée par `outline` et non par le fond.
  assert.ok(ATELIER.includes("outline:{selection === clipDe(d, bar)?.id ? '2px solid #edbf7a' : 'none'}"), 'sélection : bordure or');
  assert.ok(ATELIER.includes('background-color:{couleurCase(d, clipDe(d, bar))}'), 'le fond passe par la loi de couleur');
  assert.ok(ATELIER.includes('background-image:{fondCase(d, clipDe(d, bar))}'), 'et par la loi de couches');
});

test('ALC-515-5 — chaque phrase porte un repère concis : rôle, plage, durée', () => {
  // ALC-516 : plus AUCUN texte dans les segments — l'inspection vit dans la barre supérieure.
  assert.equal(ATELIER.includes('workshop-phrase-label'), false, 'aucun libellé dans les segments');
  assert.ok(ATELIER.includes('function resumePhrase('), 'la loi de résumé existe toujours');
  assert.ok(ATELIER.includes('`${role} · M${premier}–M${dernier} · ${n} mes.`'), 'rôle + plage + nombre de mesures');
  // …et il est porté par la barre, où il ne peut pas être tronqué par une case de 18 px.
  assert.ok(ATELIER.includes('data-testid="workshop-inspect"'), 'l’inspection est dans la barre');
  const i = ATELIER.indexOf('workshop-inspect');
  const bloc = ATELIER.slice(Math.max(0, i - 260), i + 200);
  assert.ok(bloc.includes('tabular-nums') && bloc.includes('whitespace-nowrap') && bloc.includes('truncate'),
    'chiffres tabulaires, pas de retour à la ligne, troncature propre');
  assert.ok(bloc.includes('min-w-0'), 'et il ne pousse jamais la barre');
});

test('ALC-515-6 — les invariants de la charte tiennent', () => {
  // L'atelier EST une surcouche plein écran (`fixed inset-0 z-50 h-screen`) : c'est sa raison d'être.
  // Ce qui est interdit, c'est un `h-screen` imbriqué dans une cellule — il n'y en a qu'un.
  assert.equal((ATELIER.match(/h-screen/g) ?? []).length, 1, 'un seul h-screen, sur la surcouche');
  assert.ok(ATELIER.includes('fixed inset-0 z-50 h-screen overflow-hidden'), 'et il porte overflow-hidden');
  assert.ok(ATELIER.includes('overflow-hidden'), 'aucun débordement introduit');
  assert.ok(ATELIER.includes('tabular-nums') && ATELIER.includes('whitespace-nowrap'), 'charte respectée');
  assert.equal(/@keyframes|animate-\[/.test(CANVAS), false, 'aucune animation de forme d’onde');
  assert.ok(CANVAS.includes('pixelRatio('), 'la densité reste bornée par la loi');
});
