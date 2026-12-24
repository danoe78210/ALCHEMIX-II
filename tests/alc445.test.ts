// ALC-445 : repères de la VOIX A descendant jusqu'à la voix B, déplacement des formes d'onde À LA SOURIS,
// et réparation des flèches ◀ ▶ de voie (rendues inopérantes par un axe dont la longueur tombait à
// 8 mesures) — plus le zoom à la molette : la parité minimale avec Audacity pour la gestion des formes.
// Lancement : node --import ./tests/loader.mjs --test tests/alc445.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizeSampleClip, shiftLane, type SampleClip } from '$lib/audio/stemMix';

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');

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

test('ALC-445 — les repères de la voix A se lisent sur ses CLIPS, sans décodage ni détection', () => {
  assert.match(
    MODAL,
    /const vocalGuides = \$derived\.by<\{ bar: number; kind: 'start' \| 'end'; label: string \}\[\]>\(\(\) => \{\s*if \(!showGuides\) return \[\];/,
    'les repères n’existent que repères affichés',
  );
  // ALC-468 : le repère de DÉBUT suit la première syllabe AUDIBLE (le bord du clip porte le silence
  // d'entrée) ; la FIN reste le bord de fin. Toujours aucun décodage : c'est l'enveloppe déjà chargée.
  assert.ok(MODAL.includes("x.stem === 'vocals'"), 'les repères viennent des clips de la voix A, pas d’une détection');
  assert.ok(MODAL.includes('out.push({ bar: audibleStartBarOf(c), kind: '), 'le DÉBUT se pose sur la voix AUDIBLE, pas sur le bord du clip');
  assert.ok(
    !/const vocalGuides[\s\S]{0,600}?getStemEnvelopes/.test(MODAL),
    'aucune dépendance au moteur audio : les repères ne coûtent aucun décodage',
  );
  assert.ok(
    MODAL.includes('data-testid="sample-guides-toggle"') && MODAL.includes('REPÈRES VOIX A'),
    'la commande d’affichage existe',
  );
  assert.ok(
    MODAL.includes('disabled={!clips.some((c) => c.deck === \'A\' && c.stem === \'vocals\')}'),
    'et elle dit son indisponibilité quand la voix A n’a aucun clip (jamais une affordance morte)',
  );
});

test('ALC-445 — les repères TRAVERSENT jusqu’à la voix B, et la voix B s’y cale', () => {
  assert.match(
    MODAL,
    /\{#each vocalGuides as g \(`g\$\{g\.kind\}\$\{g\.label\}\$\{g\.bar\}`\)\}\s*<span class="eguide" class:end=\{g\.kind === 'end'\} data-guide=\{g\.label\}/,
    'chaque repère est peint dans CHAQUE piste (la ligne tombe donc jusqu’à la voix B)',
  );
  assert.ok(
    MODAL.includes('.eguide { position: absolute; top: 0; bottom: 0; width: 1px;'),
    'un trait de 1 px, du haut au bas de la piste',
  );
  assert.match(
    MODAL,
    /function snapToGuide\(bar: number, laneKey: string \| null\): number \{\s*if \(!vocalGuides\.length\) return bar;\s*if \(laneKey === 'A:vocals'\) return bar;/,
    'on cale l’AUTRE voix sur les repères, jamais celle qui les porte',
  );
  assert.match(
    MODAL,
    /let best = bar;\s*let dist = 0\.5;[\s\S]{0,200}?return best;/,
    'et seulement à moins d’une demi-mesure (au-delà, on ne déplace pas le clip de l’utilisateur)',
  );
  assert.ok(
    (MODAL.match(/snapToGuide\(/g) ?? []).length >= 2,
    'le calage est appliqué au dépôt souris ET au déplacement aux flèches',
  );
});

test('ALC-445 — les formes d’onde se déplacent À LA SOURIS (pointeur capturé, destination annoncée)', () => {
  assert.ok(
    MODAL.includes('function beginClipDrag(e: PointerEvent, clip: SampleClip): void {') &&
      MODAL.includes('(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);'),
    'on attrape la forme d’onde et le pointeur reste capturé pendant le geste',
  );
  assert.match(
    MODAL,
    /dragging = \{ id: clip\.id, grabOffset: barFromEvent\(e, laneEl\) - clip\.targetStartBar \};/,
    'le décalage d’attrape est mémorisé : la forme ne saute pas sous le curseur',
  );
  assert.match(
    MODAL,
    /const row = \(document\.elementFromPoint\(e\.clientX, e\.clientY\) as HTMLElement \| null\)\?\.closest\('\[data-lane\]'\)/,
    'la piste SOUS LE POINTEUR décide de la voie d’accueil',
  );
  assert.match(
    MODAL,
    /dropLane = key;\s*dropBar = bar;/,
    'la ligne d’atterrissage suit le geste en direct (mesure annoncée)',
  );
  assert.match(
    MODAL,
    /function endClipDrag\(e: PointerEvent\): void \{[\s\S]{0,700}?placeClip\(id, lane, bar\);/,
    'et le dépôt place le clip par la loi, sur la voie visée',
  );
  assert.ok(
    !MODAL.includes('draggable="true"') && !MODAL.includes('ondragstart='),
    'plus aucune trace du glisser HTML (celui qui ne répondait pas)',
  );
  assert.ok(MODAL.includes('touch-action: none;'), 'la surface est prête pour le pointeur (pas de défilement parasite)');
});

test('ALC-445 — l’axe ne peut plus tomber à 8 mesures : les flèches de voie redeviennent utiles', () => {
  assert.match(
    MODAL,
    /for \(const c of clips\) n = Math\.max\(n, Math\.ceil\(c\.sourceStartBar \+ c\.durationBars\)\);/,
    'la longueur de séquence part de l’étendue SOURCE (stable, disponible sans Player)',
  );
  // Conséquence mesurable : une PHRASE (8 mesures) posée sur un axe de 125 a de la place, et avance.
  const phrase = [clip({ id: 'a1', sourceStartBar: 1, durationBars: 8, targetStartBar: 1 })];
  const pousse = shiftLane(phrase, 'A', 'vocals', 4, { snapBars: 4, maxBar: 125 });
  assert.deepEqual(pousse.map((c) => c.targetStartBar), [5], 'une phrase avance de 4 mesures');
  const recule = shiftLane(pousse, 'A', 'vocals', -4, { snapBars: 4, maxBar: 125 });
  assert.deepEqual(recule.map((c) => c.targetStartBar), [1], 'et revient exactement où elle était');
  // Le même geste sur un axe faux de 8 mesures était refusé — c'était le défaut constaté.
  assert.equal(
    shiftLane(phrase, 'A', 'vocals', 4, { snapBars: 4, maxBar: 8 }),
    phrase,
    'un axe de 8 mesures refuse un déplacement qui a pourtant de la place dans la réalité',
  );
  // Et un clip qui couvre TOUTE la source ne glisse pas : le refus doit dire quoi faire.
  const entier = [clip({ id: 'a2', sourceStartBar: 1, durationBars: 124, targetStartBar: 1 })];
  assert.equal(shiftLane(entier, 'A', 'vocals', 4, { snapBars: 4, maxBar: 125 }), entier, 'un morceau entier ne glisse pas');
  assert.match(
    MODAL,
    /si un seul clip couvre la source entière, DÉCOUPEZ-LE d'abord en phrases/,
    'et le message de refus dit exactement quoi faire (découper, puis déplacer les phrases)',
  );
});

test('ALC-445 — le zoom à la molette : parité avec Audacity', () => {
  assert.match(
    MODAL,
    /onwheel=\{\(e\) => \{\s*e\.preventDefault\(\);\s*const i = SAMPLE_CLIP_ZOOMS\.indexOf\(zoom\);/,
    'la molette change le zoom',
  );
  assert.ok(
    MODAL.includes('const next = SAMPLE_CLIP_ZOOMS[Math.max(0, Math.min(SAMPLE_CLIP_ZOOMS.length - 1, i + (e.deltaY < 0 ? 1 : -1)))];'),
    'elle parcourt les paliers du projet, bornés aux extrémités',
  );
  assert.ok(MODAL.includes('if (next !== zoom) setZoom(next);'), 'et rien ne bouge hors palier');
});
