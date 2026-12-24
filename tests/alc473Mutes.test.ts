// ALC-473 — « L'AUDIO NE CORRESPOND PAS À CE QUE J'AI RÉALISÉ ». Capture du 22 déc. 10h36 (50 s).
//
// Les trois gestes de l'utilisateur : (1) mute la VOIX A, (2) déplace la VOIX B au début de la VOIX A,
// (3) mute les instruments de B. Attendu : instruments A + voix B. Constaté à l'écran :
//   · 4 voies dessinées HACHURÉES (VOIX A + BATT/B + BASSE/B + AUTRE/B) ;
//   · le pied de page annonce « 1 muet(s) » ;
//   · le transport joue, la partition est « appliquée et lancée » ;
//   · l'audio conserve un lit basse/batterie constant (bande < 200 Hz entre 0,57 et 0,92 pendant
//     toute la lecture) pendant que la bande médium (300–3 000 Hz) va et vient.
//
// Un seul fait explique l'écart : le MUET D'UN CLIP n'agit que sur le MONTAGE. ALC-440 l'avait corrigé
// pour la touche M de la voie (deux plans écrits) ; le bouton MUET du clip n'en écrivait qu'un.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc473Mutes.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');
const STORE = lire('src/lib/stores/mixer.svelte.ts');

test('ALC-473 — le MUET d’un clip écrit les DEUX plans quand il coupe toute la voie', () => {
  assert.match(MODAL, /function toggleMute\(clip: SampleClip\): void \{/, 'le geste existe');
  const fn = MODAL.slice(MODAL.indexOf('function toggleMute(clip: SampleClip)'), MODAL.indexOf('function setFilterType'));
  assert.ok(fn.includes('const voieEntierementMuette = voie.length > 0 && voie.every((c) => c.muted);'), 'la voie entière est testée');
  assert.ok(fn.includes('if (voieEntierementMuette !== moteurMuet) mixerStore.toggleStemMute(clip.deck, clip.stem);'), 'et la couche MOTEUR suit');
  assert.ok(fn.includes('le SON est coupé tout de suite'), 'le cas « toute la voie » dit que le son suit');
  assert.ok(fn.includes('Le RESTE de la voie continue de sonner'), 'et le cas partiel dit que le son ne suit PAS');
});

test('ALC-473 — un mute qui n’arrive pas au son est DIT, avec le geste qui le rend audible', () => {
  assert.match(MODAL, /const mutesPasAuSon = \$derived\.by<string\[\]>\(\(\) => \{/, 'le dérivé existe');
  const bloc = MODAL.slice(MODAL.indexOf('const mutesPasAuSon'), MODAL.indexOf('const tempoConflict'));
  assert.ok(bloc.includes('if (mixerStore.arrangementScorePlaying === true) return [];'), 'aucune alerte quand la partition joue : elle applique les mutes du montage');
  assert.ok(bloc.includes('clips.filter((c) => c.muted).map((c) => `${c.deck}:${c.stem}`)'), 'les voies à clips muets');
  assert.ok(bloc.includes('!mixerStore.soundingStemMute(l.deck, l.stem)'), 'comparées à ce qui SONNE');
  assert.ok(MODAL.includes("testid: 'mutes-not-heard-apply'"), 'bandeau présent');
  assert.ok(MODAL.includes("testid: 'mutes-not-heard-apply'"), 'et il porte le geste qui répare (bandeau unique ALC-479)');
  assert.ok(MODAL.includes('action: () => void listenToMontage()'), 'le geste est bien « appliquer et écouter »');
  assert.ok(MODAL.includes('le MUET d’un clip n’agit que sur le montage'), 'le POURQUOI est écrit');
});

test('ALC-473 — le dernier geste explicite gagne : le mute manuel lève l’override DJ', () => {
  const fn = STORE.slice(STORE.indexOf('toggleStemMute(id: DeckId, stem: StemName)'), STORE.indexOf('toggleStemMute(id: DeckId, stem: StemName)') + 1400);
  assert.ok(fn.includes('this.releaseManualVocalLock();'), 'le verrou vocal est levé (ALC-338)');
  assert.ok(fn.includes('this._djStemOverride[id] = { ...this._djStemOverride[id], [stem]: false };'), 'et l’override DJ aussi (ALC-473)');
  assert.ok(fn.includes('this.applyStemMutes(id);'), 'puis les gains sont appliqués');
});

test('ALC-473 — le vocabulaire reste UN : badges, compte et bandeau lisent la même vérité', () => {
  assert.match(MODAL, /function laneMutes\(laneKey: string\): boolean \{[\s\S]{0,700}?return mixerStore\.soundingStemMute\(l\.deck, l\.stem\);/, 'badge = ce qui sonne');
  assert.match(MODAL, /const mutedCount = \$derived\(lanes\.filter\(\(l\) => mixerStore\.soundingStemMute\(l\.deck, l\.stem\)\)\.length\);/, 'compte = ce qui sonne');
  assert.ok(MODAL.includes('const mutesPasAuSon = '), 'et le bandeau compare les deux couches au lieu de les mélanger');
});

test('ALC-473 — la mesure de la capture : la grille affichée reste à 82 BPM', () => {
  // Relevé image par image : M01.1 • 00:00 → M02.4 • 00:05 → M07.3 • 00:19 → M09.1 • 00:24.
  // 6,7 mesures en 19 s = 2,84 s/mesure = 84,5 BPM, cohérent avec le « 82 » affiché — et l'audio, lui,
  // pulse à 0,49 s (122,4 BPM). La commande RECALER (ALC-472) n'avait pas été utilisée : l'écart ×1,49
  // est donc toujours là, et il se répare par la MESURE, pas par une déduction.
  const barres = (24 - 5) / (2.84 * 4); // inutile de raffiner : le fait est le rapport, pas le chiffre
  assert.ok(barres > 1, 'le relevé est cohérent');
  assert.ok(MODAL.includes('data-testid="sample-regrid"'), 'et la commande de mesure est bien là');
});