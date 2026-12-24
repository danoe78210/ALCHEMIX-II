// ALC-516 — Timeline sobre : plus de texte dans les segments, muet géométrique, écart honnête.
//
// Trois demandes issues d'une capture réelle de l'atelier :
//   1. les libellés répétés DANS les segments sous M1…M29 disparaissent — l'inspection remonte dans la
//      barre supérieure unique, qui ne peut pas être tronquée par une case de 18 px ;
//   2. muet / actif / sélectionné se distinguent par la GÉOMÉTRIE (hauteur, atténuation, cadre doré),
//      plus par des hachures superposées illisibles ;
//   3. la barre globale cesse d'afficher un écart de tempo quand rien ne joue et qu'aucun montage
//      n'est appliqué.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc516Timeline.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ecartHorsLecture, ECART_HORS_LECTURE_LABEL } from '$lib/utils/consoleDisplay';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');
const BARRE = lire('src/lib/components/CrossfaderBar.svelte');

test('ALC-516-1 — plus AUCUN libellé à l’intérieur des segments', () => {
  assert.equal(ATELIER.includes('workshop-phrase-label'), false, 'l’étiquette de phrase a disparu des segments');
  // Le repère de mesure reste : il sert à se situer, pas à décrire.
  assert.ok(ATELIER.includes('data-testid={`workshop-ruler-${d}-${ph.start}`}'), 'le repère Mx est conservé');
  // L'inspection vit dans la barre supérieure unique.
  assert.ok(ATELIER.includes('data-testid="workshop-inspect"'), 'inspection dans la barre');
  const i = ATELIER.indexOf('workshop-inspect');
  const bloc = ATELIER.slice(Math.max(0, i - 260), i + 200);
  assert.ok(bloc.includes('role="status"') && bloc.includes('aria-live="polite"'), 'elle s’annonce');
  assert.ok(bloc.includes('tabular-nums') && bloc.includes('whitespace-nowrap') && bloc.includes('truncate'), 'charte');
});

test('ALC-516-2 — l’inspection dit tout ce que le segment ne peut pas dire', () => {
  const i = ATELIER.indexOf('const inspection = $derived.by(');
  assert.notEqual(i, -1, 'l’inspection est calculée par une loi');
  const bloc = ATELIER.slice(i, i + 1200);
  for (const attendu of ['M${survol.bar}', 'silence', 'muet', 'actif', 'mes.', 'fondu entrée', 'fondu sortie', 'SÉLECTION']) {
    assert.ok(bloc.includes(attendu), `l’inspection nomme « ${attendu} »`);
  }
  assert.ok(bloc.includes('SURVOLEZ UNE CASE POUR L’INSPECTION'), 'et dit quoi faire quand rien n’est survolé');
});

test('ALC-516-3 — le muet se dit par la géométrie, pas par des hachures', () => {
  assert.ok(ATELIER.includes("function hauteurCase(clip: SampleClip | null): string { return clip?.muted ? '40%' : '100%'; }"),
    'segment muet à 40 % de hauteur');
  assert.ok(ATELIER.includes("function opaciteCase(clip: SampleClip | null): number { return clip?.muted ? 0.45 : 1; }"),
    'et atténué à 45 %');
  assert.equal(/repeating-linear-gradient\(45deg/.test(ATELIER), false, 'plus une seule hachure dans l’atelier');
  // Le segment est un élément INTERNE à la case : la case reste la cible de clic de 26 px.
  // ALC-517 : la case devient une ZONE DE CLIC transparente (plus de bordure par mesure) ; elle garde
  // ses 26 px, et le dessin est porté par le segment interne.
  assert.ok(ATELIER.includes('class="relative h-[26px] flex-1 min-w-0 border-0 bg-transparent flex items-center justify-center"'),
    'la case reste une cible pleine, sans bordure');
  // ALC-518 : la règle est neutre — seuls le muet et le fondu portent un segment ; l'actif n'a plus d'aplat.
  assert.ok(ATELIER.includes('data-segment="muet"'), 'le muet porte son segment');
  assert.ok(ATELIER.includes('data-segment="fondu"'), 'le fondu aussi');
  assert.equal(ATELIER.includes("data-segment={clipDe(d, bar)?.muted ? 'muet' : 'actif'}"), false, 'l’actif n’a plus d’aplat');
  // Sélection : cadre doré net, porté par `outline`.
  assert.ok(ATELIER.includes("outline:{selection === clipDe(d, bar)?.id ? '2px solid #edbf7a' : 'none'}"), 'cadre doré de sélection');
});

test('ALC-516-4 — le muet n’efface JAMAIS le clip : il reste visible', () => {
  // 40 % de hauteur et 45 % d'opacité : le segment reste tracé, il ne disparaît pas.
  assert.ok(ATELIER.includes('height:{hauteurCase(clipDe(d, bar))}'), 'la hauteur vient de la loi');
  assert.ok(ATELIER.includes('opacity:{opaciteCase(clipDe(d, bar))}'), 'l’opacité aussi');
  assert.equal(ATELIER.includes("if (clip.muted) return 'transparent';"), false, 'le muet n’est plus un vide');
});

test('ALC-516-5 — l’écart de tempo est HORS LECTURE quand rien ne joue et qu’aucun montage n’est appliqué', () => {
  assert.equal(ecartHorsLecture({ transportA: 'stopped', transportB: 'stopped', partition: false }), true, 'rien ne joue, aucun montage');
  assert.equal(ecartHorsLecture({ transportA: 'playing', transportB: 'stopped', partition: false }), false, 'une platine joue');
  assert.equal(ecartHorsLecture({ transportA: 'stopped', transportB: 'stopped', partition: true }), false, 'un montage est appliqué');
  assert.equal(ecartHorsLecture({ transportA: 'paused', transportB: 'stopped', partition: false }), true, 'pause = hors lecture');
  assert.ok(ECART_HORS_LECTURE_LABEL.includes('HORS LECTURE'), 'le libellé le dit');
  assert.ok(ECART_HORS_LECTURE_LABEL.includes('aucun montage'), 'et dit pourquoi');
});

test('ALC-516-6 — la barre globale applique cette loi, sans perdre le chiffre quand il est utile', () => {
  assert.ok(BARRE.includes('ecartHorsLecture({ transportA: mixerStore.deckA.transport, transportB: mixerStore.deckB.transport, partition: !!mixerStore.activeArrangementScore })'),
    'la barre interroge la loi avec l’état réel des platines');
  assert.ok(BARRE.includes('? ECART_HORS_LECTURE_LABEL'), 'et bascule sur le libellé hors lecture');
  assert.ok(BARRE.includes(': consoleState.syncGapLabel'), 'sinon elle garde le chiffre exact');
  assert.ok(BARRE.includes("!consoleState.syncKnown"), 'et l’attente reste prioritaire quand les tempos manquent');
  // L'infobulle garde toujours le verdict complet.
  assert.ok(BARRE.includes('title={consoleState.syncGapLabel}'), 'le détail reste en infobulle');
});
