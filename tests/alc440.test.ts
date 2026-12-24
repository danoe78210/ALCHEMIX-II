// ALC-440 : « les boutons M (mute) et S (solo) ne fonctionnent pas » + « il doit être possible de déplacer
// chaque forme d'onde vers la gauche ou la droite pour la caler à un référentiel que l'on choisit ».
// Deux causes : le mute/solo de voie ne touchait QUE les clips (l'état changeait, le son non — il fallait
// appliquer la partition pour l'entendre) ; et le placement des clips était « recollé » en file, donc
// impossible de caler librement. Ici : M/S passent par les mêmes chemins que les panneaux de platine
// (son immédiat + montage), et un clip se POSE à la mesure voulue — au clavier, aux boutons, au champ.
// Lancement : node --import ./tests/loader.mjs --test tests/alc440.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');
const STORE = lire('src/lib/stores/mixer.svelte.ts');

test('ALC-440 — le M d’une voie coupe le SON tout de suite (même chemin que les platines)', () => {
  assert.match(
    MODAL,
    /function toggleLaneMute\(lane: Lane\): void \{[\s\S]{0,700}?if \(storeMuted !== target\) mixerStore\.toggleStemMute\(lane\.deck, lane\.stem\);/,
    'le mute de voie passe par `toggleStemMute` du store — le son change à l’instant',
  );
  assert.match(
    MODAL,
    /function toggleLaneMute[\s\S]{0,400}?const storeMuted = !!deckState\(lane\.deck\)\.stemMutes\[lane\.stem\];/,
    'et il lit l’état RÉEL du store, sinon les deux vérités divergent au deuxième clic',
  );
  assert.ok(
    MODAL.includes('clips = setLaneMuted(clips, lane.deck, lane.stem, target);'),
    'le mute est AUSSI écrit dans les clips (loi `setLaneMuted`) — c’est lui qui écrit le silence du montage',
  );
  assert.match(
    STORE,
    /toggleStemMute\(id: DeckId, stem: StemName\) \{[\s\S]{0,1400}?this\.applyStemMutes\(id\);/,
    'le chemin du store applique réellement les gains (une seule source de vérité)',
  );
});

test('ALC-440 — le S isole pour de vrai, et rend l’état d’avant à l’identique', () => {
  assert.match(
    MODAL,
    /function toggleLaneSolo\(lane: Lane\): void \{/,
    'le solo existe',
  );
  assert.match(
    MODAL,
    /soloSnapshot = \{ lane: lane\.key, clips: clipSnap, stems: stemsSnap \};/,
    'il prend un instantané des DEUX plans (clips ET stems du store) et retient LA voie isolée',
  );
  assert.ok(
    MODAL.includes('for (const cible of soloStemMuteTargets(lane.deck, lane.stem))') &&
      MODAL.includes('mixerStore.toggleStemMute(cible.deck, cible.stem)'),
    'et les autres stems sont réellement coupés dans le store (donc à l’oreille), selon le plan de la loi',
  );
  assert.match(
    MODAL,
    /const before = snap0\.stems\[deck\]\[stem\];\s*if \(!!deckState\(deck\)\.stemMutes\[stem\] !== before\) mixerStore\.toggleStemMute\(deck, stem\);/,
    'la sortie du solo remet chaque stem exactement dans son état d’avant',
  );
  assert.ok(
    MODAL.includes('class:on={soloSnapshot?.lane === lane.key}'),
    'seule la voie ISOLÉE porte la marque de solo — huit S allumés n’annoncent rien',
  );
});

test('ALC-440 — un clip se place LIBREMENT : plus de voie « recollée » en file', () => {
  // ALC-447 : la signature porte le LIBELLÉ du point de retour (« déplacement de V3 » dans l'historique).
  assert.ok(
    // ALC-468 : la signature gagne `exact` — le calage des voix se pose au millième, sans aimant ni grille.
    MODAL.includes("function placeClip(id: string, lane: Lane, bar: number, label = 'déplacement', exact = false): void {") &&
      MODAL.includes('const maxBar = Math.max(1, axisBars - clip.durationBars + 1);') &&
      MODAL.includes('const axisBars = Math.max(totalBars, Math.min(SAMPLE_CLIP_LIMITS.maxBar, Math.ceil(wantedEnd)));'),
    'le placement laisse le clip entier dedans, et l’axe s’allonge si le clip est poussé plus loin (ALC-460)',
  );
  assert.ok(
    MODAL.includes('targetStartBar: target') && MODAL.includes('SEQ'),
    'la position de séquence devient la décision de l’auteur',
  );
  for (const mort of ['function repackLane(', 'function relayoutLane(', 'function laneOrder(']) {
    assert.ok(!MODAL.includes(mort), `aucun recollage de voie ne subsiste : ${mort}`);
  }
  assert.match(
    MODAL,
    /function removeClip\(clip: SampleClip\): void \{[\s\S]{0,400}?devient un silence/,
    'supprimer un clip laisse un TROU — un silence est une écriture, pas un accident',
  );
  assert.match(
    MODAL,
    /function duplicateClip\(clip: SampleClip\): void \{[\s\S]{0,600}?les autres clips n’ont pas bougé/,
    'et dupliquer ne déplace aucun voisin',
  );
});

test('ALC-440 — trois façons de décaler la forme d’onde : clavier, boutons, champ de position', () => {
  assert.match(
    MODAL,
    /if \(e\.key === 'ArrowLeft' \|\| e\.key === 'ArrowRight'\) \{[\s\S]{0,300}?nudgeClip\(clip, \(e\.key === 'ArrowRight' \? 1 : -1\) \* \(e\.shiftKey \? 4 : 1\)\);/,
    '← / → déplacent le clip sélectionné (Maj = 4 pas), et stoppent la remontée au curseur de voie',
  );
  assert.ok(
    MODAL.includes("e.stopPropagation(); // sinon la voie déplacerait aussi son curseur"),
    'les deux gestes clavier ne se marchent pas dessus',
  );
  // ALC-463 : les deux boutons DÉCALER ◀ ▶ doublonnaient les flèches du clavier — retirés. Le geste
  // reste au clavier (← / →, Maj = 4 pas) et le champ de position reste la voie exacte.
  assert.ok(
    !MODAL.includes('data-testid="sample-clip-back"') && !MODAL.includes('data-testid="sample-clip-fwd"'),
    'les boutons de décalage redondants ont disparu',
  );
  assert.match(
    MODAL,
    /nudgeClip\(clip, \(e\.key === 'ArrowRight' \? 1 : -1\) \* \(e\.shiftKey \? 4 : 1\)\);/,
    'le décalage au clavier reste le geste',
  );
  assert.ok(
    MODAL.includes('data-testid="sample-clip-position"') && MODAL.includes('data-testid="sample-clip-align"'),
    'le champ de position et la commande de calage existent',
  );
  assert.match(
    MODAL,
    /const step = snap > 0 \? snap : 0\.25;/,
    'le pas du décalage est celui de l’aimant (1/4 de mesure quand il est OFF)',
  );
});

test('ALC-440 — le calage fin existe et nomme son référentiel', () => {
  // ALC-455 : les micro-réglages ±1/±10 ms et l'ancrage ne vivent plus qu'à UN endroit — la vue
  // Beatgrid (DÉCALER ±15 ms · CALER). L'éditeur vocal nomme la valeur et renvoie là-bas : un seul
  // réglage, aucune commande morte, et la capacité est prouvée présente sur la vue qui la porte.
  const BEATGRID = lire('src/lib/components/BeatgridView.svelte');
  assert.ok(
    MODAL.includes('data-testid="sample-calage"') && MODAL.includes('gridOffsetMs'),
    'l’éditeur vocal NOMME le décalage de grille de la platine',
  );
  assert.ok(
    MODAL.includes('Beatgrid') && !MODAL.includes('nudgeGrid(selected.deck,'),
    'et renvoie à la vue Beatgrid au lieu de dupliquer le réglage',
  );
  assert.ok(
    BEATGRID.includes('mixerStore.nudgeGrid(target, -15)') &&
      BEATGRID.includes('mixerStore.nudgeGrid(target, 15)') &&
      BEATGRID.includes('mixerStore.anchorGrid(target)'),
    'la vue Beatgrid porte bien le décalage fin ET l’ancrage',
  );
  assert.ok(
    MODAL.includes('mixerStore.nudgeDeckBPhaseBeats(1)') && MODAL.includes("Référentiel : Platine A"),
    'la phase de B se cale en temps entiers sur la platine A, prise comme référentiel',
  );
  for (const api of ['nudgeGrid(id: DeckId, ms: number)', 'anchorGrid(id: DeckId)', 'nudgeDeckBPhaseBeats(beats: number)']) {
    assert.ok(STORE.includes(api), `l’API du store existe : ${api}`);
  }
});
