// ALC-438 : faire FONCTIONNER la découpe dans l'éditeur vocal — la lame suit le pointeur partout (et ne
// s'efface plus quand on part chercher la touche), le clic au ciseau coupe SOUS LE POINTEUR, la découpe
// automatique ne s'empile plus et refuse de peindre une « phrase » qui couvre le morceau, la voix se
// découpe en BLOCS quand elle est legato, et la voix d'une platine peut CÉDER LA PLACE à celle de l'autre.
// Lancement : node --import ./tests/loader.mjs --test tests/alc438.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SAMPLE_CLIP_LIMITS,
  normalizeSampleClip,
  sampleClipBlocksFrom,
  sampleClipEndBar,
  sampleClipsFromArrangementScore,
  splitSampleClipAtBar,
  type SampleClip,
} from '$lib/audio/stemMix';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)),
  'utf8',
);

const clip = (over: Partial<SampleClip> = {}): SampleClip =>
  normalizeSampleClip({
    id: 'c1',
    deck: 'A',
    stem: 'vocals',
    label: 'V1',
    sourceStartBar: 1,
    durationBars: 132,
    targetStartBar: 1,
    muted: false,
    gain: 0,
    ...over,
  });

test('ALC-438 — les blocs de voix couvrent le morceau sans trou, sans perte et sans doublon', () => {
  const blocks = sampleClipBlocksFrom(clip(), 8);
  assert.equal(blocks.length, 17, '132 mesures en blocs de 8 → 16 blocs + 1 reliquat de 4');
  assert.equal(blocks[0].targetStartBar, 1);
  for (let i = 1; i < blocks.length; i += 1) {
    assert.equal(
      blocks[i].targetStartBar,
      sampleClipEndBar(blocks[i - 1]),
      `le bloc ${i + 1} commence exactement où finit le précédent (aucun trou, aucun recouvrement)`,
    );
    assert.notEqual(blocks[i].id, blocks[i - 1].id, 'chaque bloc a son identifiant');
    assert.match(blocks[i].label, /\.\d+$/, 'chaque bloc est numéroté dans son libellé');
  }
  const total = blocks.reduce((n, c) => n + c.durationBars, 0);
  assert.equal(Math.round(total * 1000) / 1000, 132, 'la durée totale est CONSERVÉE au millième');
  assert.ok(
    blocks.every((c) => c.durationBars >= SAMPLE_CLIP_LIMITS.minSegmentBars),
    'aucun bloc sous le plancher du modèle',
  );
  assert.equal(blocks[0].sourceStartBar, 1, 'la fenêtre source suit le morceau');
  assert.equal(sampleClipEndBar(blocks[15]), 129, 'le seizième bloc va bien de 121 à 129');
  assert.equal(blocks[16].durationBars, 4, 'le reliquat emporte le reste');
});

test('ALC-438 — un clip plus court que le bloc reste UN seul clip (la loi ne fabrique pas de vide)', () => {
  const small = clip({ durationBars: 4 });
  const blocks = sampleClipBlocksFrom(small, 8);
  assert.equal(blocks.length, 1, 'rien à découper');
  assert.equal(blocks[0].durationBars, 4, 'durée inchangée');
  // Contre-épreuve : un reliquat sous le plancher ne doit pas naître — il rejoint le bloc précédent.
  const odd = clip({ durationBars: 8.2 });
  const two = sampleClipBlocksFrom(odd, 8);
  assert.equal(two.length, 1, 'le reliquat de 0,2 mesure est fusionné, jamais laissé sous le plancher');
  assert.equal(two[0].durationBars, 8.2, 'durée totale conservée');
});

test('ALC-438 — la lame SUIT le pointeur dans les pistes et ne s’efface plus en quittant la règle', () => {
  // Le défaut d'origine : `onpointerleave` annulait la lame sur la règle, donc pour aller chercher la
  // touche ✂ COUPER AU CURSEUR la lame était déjà perdue — la touche ne pouvait pas fonctionner.
  assert.ok(
    !MODAL.includes('onpointerleave={() => (bladeBar = null)}'),
    'la lame ne s’annule plus en quittant la règle',
  );
  assert.ok(
    MODAL.includes('function bladeFromEvent(') && MODAL.includes('const rect = host.getBoundingClientRect()'),
    'la lame se calcule sur le rectangle de la zone survolée',
  );
  assert.ok(
    MODAL.includes('snapSampleBarToGrid(barFromEvent(e, e.currentTarget as HTMLElement), snap)'),
    'la piste pose la lame sous le pointeur (donc l’aimant s’applique là aussi)',
  );
  assert.ok(
    /onpointermove=\{\(e\) => \{[\s\S]{0,700}?moveCursor\(lane\.key, bar\)/.test(MODAL),
    'la piste met aussi son curseur à jour — la coupe et la lame regardent la même mesure',
  );
  assert.ok(
    // ALC-448 : le suivi du pointeur ouvre désormais la voie survolée et teste la PLAGE avant le
    // déplacement — mais c'est toujours le déplacement qui pilote dès qu'il est en cours.
    /onpointermove=\{\(e\) => \{[\s\S]{0,220}?if \(dragging\) \{\s*dragTo\(e\);\s*return;/.test(MODAL),
    'et pendant un déplacement, c’est le déplacement qui pilote la piste (ALC-445)',
  );
});

test('ALC-438 — le clic au ciseau coupe SOUS LE POINTEUR, jamais à une position mémorisée', () => {
  assert.ok(
    MODAL.includes('const at = snapSampleBarToGrid(') &&
      MODAL.includes('barFromEvent(e, e.currentTarget.parentElement as HTMLElement)'),
    'le clip lit la mesure sur la piste qui le porte (le pointeur), pas sur l’état',
  );
  assert.ok(
    !MODAL.includes("cutAt(clip, snapSampleBarToGrid(bladeBar ?? cursorOf(lane.key), snap))"),
    'plus aucune coupe à la position mémorisée — c’était la cause du « le ciseau ne fait rien »',
  );
  assert.ok(
    MODAL.includes('if (tool === \'coupe\') cutAt(clip,'),
    'le ciseau coupe le clip sous le curseur',
  );
  assert.ok(
    MODAL.includes('Coupe refusée : elle laisserait un fragment sous'),
    'un refus est toujours EXPLIQUÉ, jamais muet',
  );
});

test('ALC-438 — l’avis de découpe est écrit dans le ruban, sous les yeux, pas au bas de l’inspecteur', () => {
  assert.match(
    MODAL,
    /class="eribbon"[\s\S]{0,400}?data-testid="sample-notice"/,
    'l’avis s’affiche dans le ruban (toujours visible)',
  );
  assert.ok(MODAL.includes('.eavis {'), 'l’avis a son style propre, distinct du reste du ruban');
  assert.ok(
    !/class="eblk"><span class="enotice"/.test(MODAL),
    'l’avis n’est plus enterré dans l’inspecteur, sous la ligne de flottaison',
  );
});

test('ALC-438 — la découpe automatique REMPLACE ses phrases au lieu de les empiler', () => {
  assert.ok(
    MODAL.includes("const withoutPrevious = next.filter(") && MODAL.includes('/^V\\d/.test(c.label)'),
    'les phrases précédentes de la platine sont retirées avant d’en poser de nouvelles',
  );
  assert.ok(
    MODAL.includes('mine[0].durationBars >= totalBars * 0.9'),
    'une « phrase » qui couvre le morceau est reconnue comme telle',
  );
  assert.match(
    MODAL,
    /aucune respiration détectable sur/,
    'et elle est DITE à l’utilisateur, avec la porte de sortie (les blocs)',
  );
});

test('ALC-438 — la voix se découpe en blocs, et la fausse affordance de montage a disparu', () => {
  assert.ok(MODAL.includes('sampleClipBlocksFrom,'), 'la loi de blocs est importée par la vue');
  assert.ok(
    MODAL.includes('function splitVocalIntoBlocks(') && MODAL.includes('sampleClipBlocksFrom(clip, blockBars)'),
    'la commande de découpe en blocs existe et passe par la loi',
  );
  assert.ok(
    MODAL.includes('data-testid="sample-split-blocks"') && MODAL.includes('data-testid={`sample-block-${n}`}'),
    'la taille de bloc est choisissable et la commande est câblée',
  );
  assert.ok(
    !MODAL.includes('APPEL/RÉPONSE A ↔ B'),
    'les deux touches grisées de montage (affordance fausse) ont quitté le bandeau',
  );
});

test('ALC-438 — « LA VOIX B CÈDE LA PLACE » : le geste du but, et ce qu’il mute vraiment', () => {
  assert.ok(
    MODAL.includes('function replaceOtherVocal(') && MODAL.includes('data-testid="sample-replace-vocal"'),
    'le geste existe et il est atteignable depuis un clip de voix',
  );
  assert.match(
    MODAL,
    /const other: SampleClipDeck = clip\.deck === 'A' \? 'B' : 'A';/,
    'il agit toujours sur la voix de L’AUTRE platine',
  );
  assert.ok(
    MODAL.includes('? { ...c, muted: true }'),
    'et il rend cette voix MUETTE sur l’étendue du clip — donc silencieuse dans la partition',
  );
  // La chaîne complète se prouve sur la LOI de compilation : un clip muet ne place RIEN, donc la voix
  // muette de l'autre platine disparaît de la partition et seule la voix choisie reste.
  const STEM_MIX = readFileSync(
    fileURLToPath(new URL('../src/lib/audio/stemMix.ts', import.meta.url)),
    'utf8',
  );
  assert.ok(
    STEM_MIX.includes('const audible = normalized.filter((c) => !c.muted && c.durationBars > 0)'),
    'la loi de compilation ne retient que les clips AUDIBLES : un clip muet laisse un silence',
  );
  // Et un clip muet reste découpable : le geste de remplacement le rogne avant de le rendre muet.
  const mutedClip = clip({ muted: true });
  assert.equal(
    splitSampleClipAtBar(mutedClip, mutedClip.sourceStartBar + 8).length,
    2,
    'la coupe d’un clip muet est permise (sinon le remplacement serait impossible à borner)',
  );
});
