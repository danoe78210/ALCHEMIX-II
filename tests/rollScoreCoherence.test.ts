// ALC-347 : cohérence Rouleau de Partition ↔ partition JSON (`MashupArrangementScore`).
// Les lois vivent dans `src/lib/utils/rollDisplay.ts` (module pur, donc testable hors navigateur) :
// bornes des blocs (durée réelle, dernier bloc FINI « fin ouverte »), rôle de voix lu sur les stems du
// repère, libellé court lisible, et étendue de partition partagée avec le bandeau du Beatgrid.
// Lancement : node --import ./tests/loader.mjs --test tests/rollScoreCoherence.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  axisBarsForScore,
  chapterBarLabel,
  cueVoiceTurnLabel,
  nominalChapterBars,
  scoreChapterBounds,
  scoreExtentBars,
  shortChapterLabel,
  VOICE_TURN_LABELS,
  type RollCueLike,
} from '$lib/utils/rollDisplay';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const VIEW = read('../src/lib/components/BeatgridView.svelte');
// ALC-351 : le bandeau de partition a migré vers 03 • ORGUE.
const ORGAN = read('../src/lib/components/BarrelOrganView.svelte');

/**
 * Partition de référence : alternance A/B avec respirations, plus une SORTIE où les deux platines sont
 * coupées — c'est ce dernier repère qui était affublé d'un « Voix B » résiduel et d'une durée inventée.
 */
const TIMELINE: RollCueLike[] = [
  { bar: 1, label: 'Intro instrumentale A', deckA: ['drums', 'bass', 'other'], deckB: [] },
  { bar: 9, label: 'Tour 1 — voix A sur socle', deckA: ['vocals', 'drums', 'bass', 'other'], deckB: [] },
  { bar: 17, label: 'Réponse — voix B sur socle A', deckA: ['drums', 'bass', 'other'], deckB: ['vocals'] },
  { bar: 25, label: 'Respiration instrumentale A', deckA: ['drums', 'bass', 'other'], deckB: [] },
  { bar: 33, label: 'Sortie commune', deckA: [], deckB: [] },
];

test('ALC-347 : le rôle de voix vient des STEMS du repère, jamais d’ailleurs', () => {
  // Voix A / Voix B : un seul côté chante.
  assert.equal(cueVoiceTurnLabel(['vocals', 'drums'], []), VOICE_TURN_LABELS.vocalA);
  assert.equal(cueVoiceTurnLabel(['drums'], ['vocals']), VOICE_TURN_LABELS.vocalB);
  // Les deux chantent : le Rouleau le dit (au lieu de n'annoncer qu'un côté).
  assert.equal(cueVoiceTurnLabel(['vocals'], ['vocals']), 'Voix A + B');
  // Aucune voix mais un socle instrumental joue : respiration instrumentale.
  assert.equal(cueVoiceTurnLabel(['drums', 'bass', 'other'], []), VOICE_TURN_LABELS.breath);
  assert.equal(cueVoiceTurnLabel([], ['drums']), VOICE_TURN_LABELS.breath);
  // Les deux platines coupées : silence, pas une respiration.
  assert.equal(cueVoiceTurnLabel([], []), 'Silence');
  assert.equal(cueVoiceTurnLabel(null, undefined), 'Silence');
  // Le cas du ticket : `deckB` vide ne peut PAS produire « Voix B ».
  assert.notEqual(cueVoiceTurnLabel(['drums', 'bass', 'other'], []), VOICE_TURN_LABELS.vocalB);
  assert.equal(TIMELINE.map((c) => cueVoiceTurnLabel(c.deckA ?? [], c.deckB ?? [])).join(' | '),
    'Respiration | Voix A | Voix B | Respiration | Silence');
});

test('ALC-347 : un libellé long est raccourci sur une FRONTIÈRE DE MOT, jamais au milieu', () => {
  // Libellé déjà court : rendu tel quel.
  assert.equal(shortChapterLabel('Intro'), 'Intro');
  // Plus long que la limite : coupé au dernier mot entier + ellipse (fin des `M1 • I_`).
  assert.equal(shortChapterLabel('Respiration instrumentale A'), 'Respiration…');
  assert.equal(shortChapterLabel('Réponse — voix B sur socle A'), 'Réponse — voix B…');
  assert.equal(shortChapterLabel('Dialogue vocal alterné — Greensleeves'), 'Dialogue vocal…');
  // Jamais un mot amputé sans ellipse, jamais un libellé vide.
  const short = shortChapterLabel('Anticonstitutionnellement et plus');
  assert.ok(short && short.endsWith('…'), `ellipse attendue : ${short}`);
  assert.ok(short.length <= 19, `trop long : ${short}`);
  assert.equal(shortChapterLabel('   '), null);
  assert.equal(shortChapterLabel(null), null);
  assert.equal(shortChapterLabel('Deux   espaces'), 'Deux espaces');
  // Limite explicite respectée.
  assert.equal(shortChapterLabel('Tour 1 — voix A sur socle', 10), 'Tour 1 —…');
});

test('ALC-347 : durée nominale d’un bloc « fin ouverte » = durée typique des blocs précédents', () => {
  assert.equal(nominalChapterBars([]), 8, 'aucune durée connue → valeur de repli de l’éditeur');
  assert.equal(nominalChapterBars([8, 8, 8]), 8);
  assert.equal(nominalChapterBars([4, 4, 4, 8]), 4, 'la médiane suit le phrasé réel de la partition');
  assert.equal(nominalChapterBars([16, 8, 8, 8]), 8);
  assert.equal(nominalChapterBars([0, Number.NaN, -3]), 8, 'durées absurdes ignorées, repli jamais 0');
  assert.equal(nominalChapterBars([], 12), 12);
  assert.equal(nominalChapterBars([2], 0), 2);
});

test('ALC-347 : bornes des blocs — durée réelle, une mesure = un bloc, dernier bloc FINI', () => {
  const bounds = scoreChapterBounds(TIMELINE, { totalBars: 248 });
  assert.deepEqual(bounds.map((b) => b.bar), [1, 9, 17, 25, 33], 'ordre croissant, une entrée par mesure');
  assert.deepEqual(bounds.map((b) => b.endBar), [8, 16, 24, 32, 40], 'nextCue − 1, et dernier bloc borné (33 + 8 − 1)');
  assert.deepEqual(bounds.map((b) => b.bars), [8, 8, 8, 8, 8]);
  assert.deepEqual(bounds.map((b) => b.last), [false, false, false, false, true]);
  // L'étalement trompeur `M144`+fin de morceau : le dernier bloc ne va JAMAIS jusqu'à la fin du morceau.
  assert.equal(bounds[bounds.length - 1].endBar, 40);
  assert.notEqual(bounds[bounds.length - 1].endBar, 248);
  // Libellés et rôles recopiés du repère, jamais inventés.
  assert.equal(bounds[1].label, 'Tour 1 — voix A sur socle');
  assert.equal(bounds[4].turn, 'Silence');
  assert.equal(bounds[4].label, 'Sortie commune');

  // Mesure 0 ou négative : ramenée à 1 ; mesure RÉPÉTÉE : un seul bloc, dont les stems sont FUSIONNÉS
  // (ALC-348) — le premier libellé non vide gagne, et aucune voix écrite ne disparaît.
  const messy = scoreChapterBounds(
    [
      { bar: 9, label: 'premier du fichier', deckA: ['drums'], deckB: [] },
      { bar: 0, label: 'mesure zéro', deckA: ['drums'], deckB: [] },
      { bar: 9, label: 'doublon fusionné', deckA: ['vocals'], deckB: [] },
    ],
    { totalBars: 32 }
  );
  assert.deepEqual(messy.map((b) => b.bar), [1, 9]);
  assert.deepEqual(messy.map((b) => b.label), ['mesure zéro', 'premier du fichier']);
  assert.deepEqual(messy[1].stemsA, ['drums', 'vocals'], 'union des stems des deux entrées');
  assert.equal(messy[1].turn, VOICE_TURN_LABELS.vocalA, 'la voix écrite dans la 2e entrée n’est pas perdue');

  // Le bloc final est plafonné par le morceau : jamais une borne au-delà de la dernière mesure jouable.
  const clamped = scoreChapterBounds(TIMELINE, { totalBars: 35 });
  assert.equal(clamped[clamped.length - 1].endBar, 35);
  assert.equal(clamped[clamped.length - 1].bars, 3);
  // Jamais de borne inversée, jamais de durée < 1 mesure.
  assert.ok(clamped.every((b) => b.endBar >= b.bar && b.bars >= 1));
  // Partition vide : aucun bloc, aucune exception.
  assert.deepEqual(scoreChapterBounds([], { totalBars: 100 }), []);
  assert.deepEqual(scoreChapterBounds(null), []);
});

test('ALC-347 : étendue réelle de la partition — le Rouleau et le bandeau lisent le MÊME nombre', () => {
  assert.equal(scoreExtentBars(TIMELINE, 248), 40, 'fin du dernier bloc, durée finie');
  assert.equal(scoreExtentBars(TIMELINE, 35), 35, 'bornée par le morceau');
  assert.equal(scoreExtentBars([], 100), 1);
  assert.equal(scoreExtentBars([{ bar: 144, deckA: ['vocals'], deckB: [] }], 248), 151, 'M144 → M151, plus M144 → M248');

  // L'échelle du Rouleau suit cette étendue : sur un morceau de 222 mesures, l'axe est l'étendue du
  // score (151) et non la longueur du morceau — la partition occupe alors sa vraie largeur, sans zone
  // vide à droite (ALC-349 : plus de plancher « étendue + 16 mesures » ni de largeur de platine).
  const extent = scoreExtentBars([{ bar: 144, deckA: ['vocals'], deckB: ['drums'] }], 222);
  assert.equal(extent, 151);
  assert.equal(axisBarsForScore({ lastChapterEnd: extent, barsA: 96, barsB: 222, totalBars: 222, hasScore: true }), 151);
  // L'ancien calcul (dernier repère étalé au morceau) gonflait l'axe à toute la longueur du morceau.
  assert.equal(axisBarsForScore({ lastChapterEnd: 222, barsA: 96, barsB: 222, totalBars: 222, hasScore: true }), 222);
});

test('ALC-347 : le Rouleau consomme ces lois et n’étale plus le dernier bloc', () => {
  assert.ok(ROLL.includes('scoreChapterBounds'), 'bornes issues de la loi pure');
  assert.ok(ROLL.includes('shortChapterLabel'), 'libellé court calculé hors du composant');
  assert.ok(ROLL.includes('turn: b.turn'), 'rôle de voix LU SUR LE REPÈRE (plus sur le plan audio)');
  assert.ok(!ROLL.includes('turn: voiceTurnLabelAtBar(mixerStore.vocalCallResponsePlan, bar)'), 'plus de rôle audio-déduit sur un bloc de partition');
  assert.ok(ROLL.includes('endBar: b.endBar') && ROLL.includes('bars: b.bars'), 'bornes et durée recopiées du repère');
  // ALC-430 (lot 2) : l'étendue comprend la QUEUE réelle du dernier repère (fin de partition), bornée
  // par la durée effective — l'axe ne s'arrête plus à la nominale d'un chapitre.
  assert.ok(ROLL.includes('scoreExtentBarsWithTail(score?.timeline ?? [], totalBars)'), 'axe du Rouleau = étendue réelle de la partition');
  assert.ok(!ROLL.includes('c.endBar = Math.max(bar, (tl[i + 1]?.bar ?? totalBars + 1) - 1)'), 'plus d’étalement du dernier bloc jusqu’au morceau');
  // Rendu : `M{bar}` complet quand il tient, dégradé proprement sinon (jamais un numéro amputé),
  // libellé court élidé, tour coloré par platine.
  assert.ok(ROLL.includes('chapterBarLabel'), 'repère de mesure jamais tronqué ni amputé');
  assert.ok(ROLL.includes('chapterBarLabelFor'), 'repère calculé sur la largeur réelle du bloc');
  // ALC-353 : le cartouche ne porte QUE son repère de mesure ; libellé et tour vivent sur la ligne
  // de conduite (titre entier) et dans l'infobulle du bloc, plus dans une colonne comprimée.
  assert.ok(ROLL.includes('data-turn={c.turn ?? undefined}') && ROLL.includes("c.turn === 'Voix A' ? ' turn-a'"), 'tour de parole identifié par une arête colorée');
  // ALC-354 : le détail du bloc n'est plus une infobulle NATIVE posée sur le bloc (elle recouvrait le
  // bouton et la ligne SECTION) — il s'affiche dans le créneau de survol du bandeau, `title` complet.
  assert.ok(ROLL.includes('title: chapterTitle(c)') && ROLL.includes('M${c.bar}–M${c.endBar}'), 'libellé entier + bornes dans le créneau de survol');
  assert.ok(ROLL.includes('data-testid="roll-hover-info"') && ROLL.includes('onmouseenter={() => setHover(chapterHover(c).text, chapterHover(c).title)}'), 'détail rendu au survol dans le bandeau');
  assert.ok(!ROLL.includes('title={chapterTitle(c)}'), 'plus d\'infobulle native posée sur le bloc');
  assert.ok(!ROLL.includes('{c.shortLabel}') && !ROLL.includes('vz-roll-chapter-text'), 'aucun libellé comprimé dans la travée');
  assert.ok(ROLL.includes('blockPx - ROLL_LABEL_GAP_PX'), 'gouttière garantie entre deux repères voisins');
  assert.ok(ROLL.includes('fin ouverte'), 'le dernier bloc est annoncé comme tel dans l’infobulle');
  // Bandeau de partition (désormais dans 03 • ORGUE) : même loi, donc un seul compteur `M<n> / M<axe>`.
  assert.ok(ORGAN.includes('scoreExtentBars'), 'bandeau aligné sur la même étendue');
  assert.ok(!ORGAN.includes('arrScore.timeline.reduce((m, c) => Math.max(m, Math.max(1, c.bar)), 1)'), 'plus de calcul parallèle de la fin de partition');
});

test('ALC-347 (suite) : dans un bloc étroit, `M{bar}` se replie proprement — jamais un numéro amputé', () => {
  // Échelle réelle de l'app : 107 mesures sur 818 px → 7,64 px par mesure.
  const pxPerBar = 818 / 107;
  // Bloc de 2 mesures (15,3 px, contenu 10,3 px) : ni « M11 » (18,3 px) ni même « M5 » (12,2 px) ne
  // tiennent → chiffres seuls (« 11 », « 5 »), jamais un numéro amputé.
  assert.equal(chapterBarLabel(pxPerBar * 2, 5).mode, 'digits');
  assert.equal(chapterBarLabel(pxPerBar * 2, 5).text, '5');
  assert.equal(chapterBarLabel(pxPerBar * 2, 11).mode, 'digits');
  assert.equal(chapterBarLabel(pxPerBar * 2, 11).text, '11');
  // La police du repli est réduite quand il le faut, mais bornée au plancher de lisibilité.
  const folded = chapterBarLabel(pxPerBar * 2, 11);
  assert.ok(folded.fontPx >= 7 && folded.fontPx <= 10, `police repliée hors bornes : ${folded.fontPx}`);
  // Bloc d'1 mesure (7,6 px, contenu 2,6 px) : même les chiffres ne tiennent pas → repère MASQUÉ.
  assert.equal(chapterBarLabel(pxPerBar, 11).mode, 'hidden');
  assert.equal(chapterBarLabel(pxPerBar, 5).mode, 'hidden');
  // Bloc large : repère complet à 10 px.
  const full = chapterBarLabel(80, 9);
  assert.equal(full.mode, 'full');
  assert.equal(full.text, 'M9');
  assert.equal(full.fontPx, 10);
  // Entrées absurdes : jamais d'exception, repli le plus prudent, jamais un numéro vide en `full`.
  assert.equal(chapterBarLabel(0, 9).mode, 'hidden');
  assert.equal(chapterBarLabel(Number.NaN, 9).mode, 'hidden');
  assert.equal(chapterBarLabel(80, 0).text, 'M1');
  assert.equal(chapterBarLabel(-4, 1.9).mode, 'hidden');
  // Le rendu consomme la loi (jamais un `M{c.bar}` nu, qui pouvait être coupé par `overflow:hidden`).
  assert.ok(!ROLL.includes('class="vz-roll-chapter-bar">M{c.bar}<'), 'plus de repère coupé en dur dans le bloc');
  assert.ok(ROLL.includes('barLabel.fontPx'), 'taille du repère pilotée par le mode calculé');
  assert.ok(ROLL.includes("barLabel.mode !== 'hidden'"), 'repère masqué quand même les chiffres débordent');
});
