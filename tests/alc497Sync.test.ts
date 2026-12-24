// ALC-497 — La pile d'édition vivait dans des fermetures : Svelte ne la voyait jamais changer.
//
// Symptôme relevé : « TRAME A/B posée — 8 clip(s), 166 mesures » dans le bandeau, alors que le
// compteur restait figé à « 0 clips · 1 mesures » et que l'écran d'accueil vide demeurait monté.
//
// Cause : `createEditHistory` tient son état dans deux tableaux de fermeture (`past` / `future`).
// Svelte 5 ne suit pas une fermeture. Enveloppée dans `$state`, la pile ne notifiait donc RIEN :
// `clips = $derived(historique.present)` ne se recalculait jamais. Le bandeau, lui, lit `note` —
// un vrai `$state` : il disait la vérité. Deux vérités contradictoires sur la même action.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc497Sync.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createEditHistory } from '$lib/utils/clipEdit';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');
const COLONNE = lire('src/lib/components/WaveDeckColumn.svelte');
const STUDIO = lire('src/lib/components/WaveStudio.svelte');

test('ALC-497 — la pile d’édition ne vit plus dans un $state qui l’ignorait', () => {
  // La pile est un objet à fermetures : la rendre réactive était illusoire.
  assert.equal(ATELIER.includes('let historique = $state<EditHistory<SampleClip[]>>'), false, 'la pile ne porte plus $state');
  assert.ok(ATELIER.includes('let historique = createEditHistory<SampleClip[]>(amorce());'), 'elle est créée nue');
  // Son sommet est PUBLIÉ dans un vrai $state, à chaque pas.
  assert.ok(ATELIER.includes('let clips = $state<SampleClip[]>(historique.present);'), 'le sommet vit dans un $state');
  assert.ok(ATELIER.includes('let profondeur = $state<{ past: number; future: number }>(historique.depth());'), 'la profondeur aussi');
  assert.ok(ATELIER.includes('function publier(): void {'), 'un seul point de publication');
  assert.ok(ATELIER.includes('clips = historique.present;'), 'il écrit le sommet');
  // Les TROIS pas de la pile publient : sinon on retombe sur le même défaut par un autre chemin.
  const geste = ATELIER.slice(ATELIER.indexOf('function geste('), ATELIER.indexOf('function publier(') + 1);
  const corpsGeste = ATELIER.slice(ATELIER.indexOf('function geste('), ATELIER.indexOf('function geste(') + 260);
  assert.ok(corpsGeste.includes('publier()'), 'geste() publie');
  const annuler = ATELIER.slice(ATELIER.indexOf('function annuler()'), ATELIER.indexOf('function annuler()') + 200);
  assert.ok(annuler.includes('publier()'), 'annuler() publie');
  const retablir = ATELIER.slice(ATELIER.indexOf('function retablir()'), ATELIER.indexOf('function retablir()') + 200);
  assert.ok(retablir.includes('publier()'), 'rétablir() publie');
  void geste;
});

test('ALC-497 — le compteur, la portée et la grille lisent le MÊME état réactif', () => {
  assert.ok(ATELIER.includes('const portee = $derived(montageBars(clips));'), 'la portée suit les clips');
  assert.ok(ATELIER.includes('const pas = $derived(profondeur.past);'), 'le compteur de pas suit la profondeur');
  assert.ok(ATELIER.includes('{clips.length} clips · {portee} mesures'), 'le compteur lit le montage');
  assert.ok(ATELIER.includes('{#if clips.length}'), 'la grille et l’état vide se partagent le même discriminant');
  assert.ok(ATELIER.includes('data-testid="workshop-empty"'), 'l’état vide existe toujours');
});

test('ALC-497 — le geste et le message ne peuvent plus se contredire', () => {
  // `note` décrivait la trame pendant que `clips` montrait encore l'ancien état. Le message est
  // désormais écrit APRÈS la publication.
  const corps = ATELIER.slice(ATELIER.indexOf('function geste('), ATELIER.indexOf('function geste(') + 240);
  const iPublier = corps.indexOf('publier()');
  const iNote = corps.indexOf('note = message');
  assert.ok(iPublier >= 0 && iNote > iPublier, 'on publie AVANT de dire ce qui a été fait');
});

test('ALC-497 — la pile reste pure : la publication ne change pas sa sémantique', () => {
  const h = createEditHistory<number[]>([1]);
  assert.equal(h.present.length, 1);
  h.push([1, 2]);
  assert.equal(h.present.length, 2, 'push avance');
  h.undo();
  assert.equal(h.present.length, 1, 'undo revient');
  h.redo();
  assert.equal(h.present.length, 2, 'redo rejoue');
  assert.equal(h.depth().past, 2, 'la profondeur suit');
});

test('ALC-497 — Titre puis Artiste sur deux lignes, hauteur fixe et alignement symétrique', () => {
  assert.ok(COLONNE.includes('data-testid={`wave-title-${deck}`}'), 'un bloc titre par platine');
  // Ligne 1 : le titre en ivoire, tronqué proprement, infobulle complète.
  assert.ok(COLONNE.includes('text-[#ece0da] truncate min-w-0'), 'titre ivoire, tronqué');
  assert.ok(COLONNE.includes('title={d.trackTitle || \'Aucune piste chargée\'}'), 'infobulle du titre');
  // Ligne 2 : l'artiste en bronze discret, seulement s'il existe.
  assert.ok(COLONNE.includes('{#if d.artist}'), 'pas de ligne morte quand l’artiste est absent');
  assert.ok(COLONNE.includes('text-[#9b8f80] truncate min-w-0'), 'artiste bronze, tronqué');
  assert.ok(COLONNE.includes('title={d.artist}'), 'infobulle de l’artiste');
  // Hauteur FIXE : les deux colonnes restent alignées même si une seule a un artiste.
  assert.ok(COLONNE.includes('h-[46px] flex flex-col justify-center'), 'hauteur fixe, alignement symétrique');
  assert.equal(COLONNE.includes('text-[#e8e0d2] truncate'), false, 'l’ancienne ligne unique a disparu');
});

test('ALC-497 — le pied MIXAGE n’est pas poussé hors de l’écran par la vue', () => {
  // ALC-493 : la vue se pose dans sa cellule et ne déclare plus de hauteur d'écran.
  assert.equal(STUDIO.includes('h-screen'), false, 'la vue ne redéclare pas la hauteur d’écran');
  assert.ok(STUDIO.includes('absolute inset-0 flex flex-col overflow-hidden'), 'elle remplit sa cellule');
  // La hauteur ajoutée est fixe (46 px), pas élastique : elle ne pousse pas le reste.
  const bloc = COLONNE.slice(COLONNE.indexOf('wave-title-'), COLONNE.indexOf('wave-title-') + 500);
  assert.equal(bloc.includes('flex-1'), false, 'aucune élasticité dans le bloc titre');
});
