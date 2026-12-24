// ALC-442 : les touches M (muet) et S (solo) deviennent une VRAIE console de voie — ◀ ▶ M S, avec LED
// allumée, enfoncement à l'appui et état écrit en clair — et chaque voie se déplace d'un bloc vers la
// gauche ou la droite. Les décisions passent par des LOIS PURES, donc ce fichier peut les REJOUER :
// ce n'est pas une vérification de forme, c'est le comportement qui est vérifié.
// Lancement : node --import ./tests/loader.mjs --test tests/alc442.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SAMPLE_CLIP_STEM_ORDER,
  normalizeSampleClip,
  setLaneMuted,
  setLaneSoloed,
  shiftLane,
  soloStemMuteTargets,
  type SampleClip,
} from '$lib/audio/stemMix';

const MODAL = readFileSync(
  fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)),
  'utf8',
);

const clip = (over: Partial<SampleClip> = {}): SampleClip =>
  normalizeSampleClip({
    id: 'c',
    deck: 'A',
    stem: 'vocals',
    label: 'V1',
    sourceStartBar: 1,
    durationBars: 8,
    targetStartBar: 1,
    muted: false,
    gain: 0,
    ...over,
  });

// Deux platines, deux clips par voie : de quoi prouver que rien ne déborde d'une voie sur l'autre.
const plateau = (): SampleClip[] => [
  clip({ id: 'a-voc-1', deck: 'A', stem: 'vocals', targetStartBar: 9, sourceStartBar: 9 }),
  clip({ id: 'a-voc-2', deck: 'A', stem: 'vocals', targetStartBar: 25, sourceStartBar: 25 }),
  clip({ id: 'a-drums-1', deck: 'A', stem: 'drums', targetStartBar: 1, sourceStartBar: 1 }),
  clip({ id: 'b-voc-1', deck: 'B', stem: 'vocals', targetStartBar: 9, sourceStartBar: 9 }),
  clip({ id: 'b-oth-1', deck: 'B', stem: 'other', targetStartBar: 1, sourceStartBar: 1 }),
];

test('ALC-442 — le M d’une voie mute TOUS ses clips, et RIEN d’autre', () => {
  const avant = plateau();
  const apres = setLaneMuted(avant, 'A', 'vocals', true);
  assert.deepEqual(
    apres.map((c) => c.muted),
    [true, true, false, false, false],
    'les deux clips de A/VOIX sont muets, les trois autres sont intacts',
  );
  const rendu = setLaneMuted(apres, 'A', 'vocals', false);
  assert.deepEqual(
    rendu.map((c) => c.muted),
    avant.map((c) => c.muted),
    'et le retour rend EXACTEMENT l’état d’avant',
  );
  assert.notEqual(apres, avant, 'la loi rend une nouvelle liste : la vue peut la réassigner');
  assert.equal(avant[0].muted, false, 'la liste d’entrée n’est jamais modifiée en place');
});

test('ALC-442 — le S isole une voie : tout le reste est muet, la voie garde son état', () => {
  const avant = plateau();
  const apres = setLaneSoloed(avant, 'B', 'vocals');
  assert.deepEqual(
    apres.map((c) => c.muted),
    [true, true, true, false, true],
    'seul B/VOIX reste audible — y compris les autres registres de la MÊME platine',
  );
  assert.ok(
    MODAL.includes('soloStemMuteTargets(lane.deck, lane.stem)'),
    'et la vue suit le plan de cibles, pas une boucle écrite à la main',
  );
});

test('ALC-442 — le plan de muet d’un solo couvre les quatre registres des deux platines', () => {
  const plan = soloStemMuteTargets('A', 'drums');
  assert.equal(plan.length, 2 * SAMPLE_CLIP_STEM_ORDER.length, '8 cibles : 2 platines × 4 registres');
  const audibles = plan.filter((c) => !c.muted);
  assert.equal(audibles.length, 1, 'une seule cible reste audible');
  assert.deepEqual(audibles[0], { deck: 'A', stem: 'drums', muted: false }, 'et c’est la voie isolée');
});

test('ALC-442 — les boutons ◀ ▶ déplacent TOUTE la voie, en gardant la forme de la voie', () => {
  const avant = plateau();
  const droite = shiftLane(avant, 'A', 'vocals', 4, { snapBars: 4 });
  assert.deepEqual(
    droite.filter((c) => c.deck === 'A' && c.stem === 'vocals').map((c) => c.targetStartBar),
    [13, 29],
    'les deux clips de la voie avancent de 4 mesures',
  );
  assert.deepEqual(
    droite.filter((c) => c.deck === 'A' && c.stem === 'vocals').map((c) => c.sourceStartBar),
    [9, 25],
    'la fenêtre SOURCE ne bouge jamais : on déplace le canal, pas le morceau',
  );
  assert.deepEqual(
    droite.filter((c) => c.stem !== 'vocals').map((c) => c.targetStartBar),
    [1, 1],
    'aucune autre voie ne bouge',
  );
  assert.equal(
    droite[1].targetStartBar - droite[0].targetStartBar,
    16,
    'l’écart entre les clips de la voie est conservé : la voie garde sa FORME',
  );
});

test('ALC-442 — une voie ne recule pas avant M1, et le refus est visible (même liste)', () => {
  const avant = plateau();
  const bloque = shiftLane(avant, 'A', 'drums', -4, { snapBars: 4 });
  assert.equal(bloque, avant, 'la loi rend la MÊME référence : la vue sait qu’il ne s’est rien passé');
  assert.match(
    MODAL,
    /if \(next === clips\) \{\s*notice =\s*delta < 0\s*\? `\$\{lane\.label\} est déjà au début de la séquence[\s\S]{0,260}?touche déjà la fin de la séquence/,
    'et le refus est écrit dans l’avis (début ET fin de séquence), au lieu d’être silencieux',
  );
  // Une voie qui a de la place recule réellement, et se cale sur plusieurs pas.
  const deA = (list: SampleClip[]) =>
    list.filter((c) => c.deck === 'A' && c.stem === 'vocals').map((c) => c.targetStartBar);
  const recule = shiftLane(avant, 'A', 'vocals', -4, { snapBars: 4 });
  assert.deepEqual(deA(recule), [5, 21], 'quatre mesures en arrière, la voie entière');
  const deuxPas = shiftLane(avant, 'A', 'vocals', 8, { snapBars: 4 });
  assert.deepEqual(deA(deuxPas), [17, 33], 'huit mesures en avant');
  assert.deepEqual(
    deuxPas.filter((c) => c.deck === 'B').map((c) => c.targetStartBar),
    [9, 1],
    'et la voix de B n’a pas bougé d’un millième',
  );
});

test('ALC-442 — la console : ◀ ▶ M S sur CHAQUE voie, avec LED et état écrit', () => {
  for (const id of ['sample-lane-left-', 'sample-lane-right-', 'sample-lane-mute-', 'sample-lane-solo-']) {
    assert.ok(
      MODAL.includes(`data-testid={\`${id}\${lane.key}\`}`),
      `la touche est posée dans la console, pour TOUTES les voies : ${id}`,
    );
  }
  assert.ok(MODAL.includes('role="group" aria-label={`Console de la voie'), 'les quatre touches forment un groupe nommé');
  assert.ok(MODAL.includes('aria-pressed={laneMutes(lane.key)}'), 'M annonce son état aux lecteurs d’écran');
  assert.ok(MODAL.includes('aria-pressed={soloSnapshot?.lane === lane.key}'), 'S aussi');
  for (const regle of ['.echanbtn:active:not(:disabled) { transform: translateY(1px);', '.echanbtn.mute.on .eled', '.echanbtn.solo.on .eled', '.ebadge.muet', '.ebadge.sol']) {
    assert.ok(MODAL.includes(regle), `la console a son état visible : ${regle}`);
  }
  assert.ok(
    MODAL.includes('data-testid={`sample-lane-state-${lane.key}`}'),
    'et l’état s’écrit en clair à côté des touches (MUET / SOLO)',
  );
});

test('ALC-442 — un clip muet se voit au premier regard', () => {
  assert.ok(MODAL.includes("content: 'MUET';"), 'un pavé MUET est posé sur le clip');
  assert.ok(
    MODAL.includes('repeating-linear-gradient(45deg, rgba(0, 0, 0, .34) 0 7px, transparent 7px 14px)'),
    'et une trame hachurée le distingue sans le confondre avec un clip actif',
  );
  assert.ok(MODAL.includes('.etag, .esrc, .efade, .emute { z-index: 2; }'), 'les libellés restent lisibles par-dessus la trame');
});
