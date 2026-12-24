// ALC-346 / ALC-346bis : éditeur de partition — typographie lisible, VISION GRAPHIQUE DU RÉSULTAT
// (chronologie verticale haut→bas par défaut, horizontale à la demande) et polissage ergonomique.
// Les mesures de la chronologie sont couvertes par `arrangementTimeline.test.ts` ; ici : résumé du mix,
// horloge, orientation de lecture et contrat d'ergonomie du composant.
// Lancement : node --import ./tests/loader.mjs --test tests/arrangementEditorPreview.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  arrangementBlockSpans,
  arrangementClock,
  arrangementPreviewSummary,
  ARRANGEMENT_EDITOR_TURN_BARS,
  type ArrangementEditorBlock,
} from '$lib/audio/stemMix';
import {
  PREVIEW_MODE_KEY,
  choosePreviewMode,
  isOrientation,
  readStoredPreviewMode,
  storePreviewMode,
} from '$lib/utils/arrangementPreview';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const MODAL = read('../src/lib/components/ArrangementEditorModal.svelte');

/** Partition de référence : tour A (8 mes) → réponse B (8 mes) → respiration (8 mes, fin ouverte). */
const BLOCKS: ArrangementEditorBlock[] = [
  { bar: 1, label: 'Tour 1 Voix A', deckA: ['vocals', 'drums', 'bass', 'other'], deckB: [], filterA: 'none', filterB: 'none' },
  { bar: 9, label: 'Réponse Voix B', deckA: ['drums', 'bass', 'other'], deckB: ['vocals'], filterA: 'none', filterB: 'hpf' },
  { bar: 17, label: 'Respiration', deckA: ['drums', 'bass', 'other'], deckB: [], filterA: 'lpf', filterB: 'none' },
];

/** Partition longue : 6 blocs de 8 mesures = 48 mesures (le cas qui déborde à l'écran). */
const LONG_BLOCKS: ArrangementEditorBlock[] = Array.from({ length: 6 }, (_, i) => ({
  bar: 1 + i * 8,
  label: `Bloc ${i + 1}`,
  deckA: ['drums', 'bass', 'other'] as ArrangementEditorBlock['deckA'],
  deckB: (i % 2 ? ['vocals'] : []) as ArrangementEditorBlock['deckA'],
  filterA: 'none' as const,
  filterB: 'none' as const,
}));

test('durée réelle d’un bloc : mesure suivante − la sienne, dernier bloc « fin ouverte »', () => {
  const spans = arrangementBlockSpans(BLOCKS);
  assert.deepEqual(spans.map((s) => s.bar), [1, 9, 17], 'tri par mesure croissante');
  assert.deepEqual(spans.map((s) => s.bars), [8, 8, ARRANGEMENT_EDITOR_TURN_BARS], 'durées réelles, dernière nominale');
  assert.deepEqual(spans.map((s) => s.last), [false, false, true], 'seul le dernier est ouvert');
  const shuffled = arrangementBlockSpans([BLOCKS[2], BLOCKS[0], BLOCKS[1]]);
  assert.deepEqual(shuffled.map((s) => s.bars), [8, 8, ARRANGEMENT_EDITOR_TURN_BARS], 'l’ordre de saisie ne change pas la durée');
});

test('contenu visuel par bloc : voix, respiration, instruments et filtres, par platine', () => {
  const [a, b, c] = arrangementBlockSpans(BLOCKS);
  assert.equal(a.vocalsA, true);
  assert.equal(a.vocalsB, false);
  assert.equal(a.breath, false, 'A chante : pas une respiration');
  assert.deepEqual([a.drumsA, a.bassA, a.otherA], [true, true, true]);
  assert.deepEqual([a.drumsB, a.bassB, a.otherB], [false, false, false], 'B est muette sur le tour de A');
  assert.equal(b.vocalsB, true, 'capsule VOIX côté bleu');
  assert.equal(b.filterB, 'hpf', 'badge HPF côté B');
  assert.equal(c.breath, true, 'aucune voix des deux côtés : respiration');
  assert.equal(c.filterA, 'lpf', 'badge LPF côté A');
});

test('chevauchement vocal : signalé en mesure, en blocs et en mesures cumulées', () => {
  const duo: ArrangementEditorBlock[] = [
    { bar: 1, label: 'Duo interdit', deckA: ['vocals', 'drums'], deckB: ['vocals'], filterA: 'none', filterB: 'none' },
    { bar: 9, label: 'Tour A', deckA: ['vocals'], deckB: [], filterA: 'none', filterB: 'none' },
  ];
  const spans = arrangementBlockSpans(duo);
  assert.equal(spans[0].overlap, true);
  assert.equal(spans[1].overlap, false);
  const summary = arrangementPreviewSummary(duo, 120);
  assert.equal(summary.overlapBars, 8, 'les 8 mesures du bloc en duo');
  assert.deepEqual(summary.overlapAt, [1]);
  const clean = arrangementPreviewSummary(BLOCKS, 120);
  assert.equal(clean.overlapBars, 0);
  assert.deepEqual(clean.overlapAt, []);
});

test('résumé dynamique : durées totales, répartition de la parole et horloge d’une mesure', () => {
  const s = arrangementPreviewSummary(BLOCKS, 120);
  assert.equal(s.blocks, 3);
  assert.equal(s.totalBars, 24, '3 blocs × 8 mesures');
  assert.equal(s.vocalBarsA, 8);
  assert.equal(s.vocalBarsB, 8);
  assert.equal(s.breathBars, 8, 'la respiration de 8 mesures');
  assert.equal(s.vocalBarsA + s.vocalBarsB + s.breathBars, s.totalBars, 'la répartition couvre toute la durée');
  assert.equal(s.barSeconds, 2, 'une mesure dure 2 s à 120 BPM (4 temps)');
  assert.equal(s.totalSeconds, 48, '24 mesures à 120 BPM');
  assert.ok(Math.abs(s.totalBars * s.barSeconds - s.totalSeconds) < 0.15, 'totalSeconds suit bien barSeconds × mesures');
  const slow = arrangementPreviewSummary(BLOCKS, 96);
  assert.equal(slow.totalBars, 24);
  assert.ok(slow.barSeconds > s.barSeconds, `96 BPM : ${slow.barSeconds} s/mesure > ${s.barSeconds}`);
  const fallback = arrangementPreviewSummary(BLOCKS, Number.NaN);
  assert.equal(fallback.totalSeconds, 48, 'tempo absent → repli 120 BPM, jamais NaN');
  assert.equal(fallback.barSeconds, 2);
});

test('arrangementClock : « m:ss » stable, jamais de valeur négative', () => {
  assert.equal(arrangementClock(0), '0:00');
  assert.equal(arrangementClock(48), '0:48');
  assert.equal(arrangementClock(61.4), '1:01');
  assert.equal(arrangementClock(600), '10:00');
  assert.equal(arrangementClock(-5), '0:00');
  assert.equal(arrangementClock(Number.NaN), '0:00');
});

test('orientation : verticale dès que la partition déborde, mémorisée entre deux ouvertures', () => {
  assert.equal(choosePreviewMode(BLOCKS), 'horizontal', '3 blocs / 24 mesures : les deux vues suffisent');
  assert.equal(choosePreviewMode(LONG_BLOCKS), 'vertical', '6 blocs : la hauteur du panneau est plus utile');
  const twoLong: ArrangementEditorBlock[] = [
    { bar: 1, label: 'Long 1', deckA: ['drums'], deckB: [], filterA: 'none', filterB: 'none' },
    { bar: 41, label: 'Long 2', deckA: ['drums'], deckB: [], filterA: 'none', filterB: 'none' },
  ];
  assert.equal(choosePreviewMode(twoLong), 'vertical', '2 blocs mais 48 mesures (40 + la fin ouverte) : vertical aussi');
  // Sans stockage (exécution Node), la préférence est simplement absente — jamais une exception.
  assert.equal(readStoredPreviewMode(), null);
  assert.equal(isOrientation('vertical'), true);
  assert.equal(isOrientation('diagonal'), false);
  assert.equal(isOrientation(null), false);
  storePreviewMode('vertical');
  assert.equal(PREVIEW_MODE_KEY, 'alchemix.arrangementEditor.orientation', 'clé de préférence stable');
});

test('modale : typographie agrandie et rangées aérées (ALC-385)', () => {
  // Aucun texte sous 11 px dans toute la modale : la règle du projet tient aussi pour l'éditeur.
  const tiny = MODAL.match(/text-\[(8|9|10)px\]|font-size:\s*(8|9|10)px/g) ?? [];
  assert.deepEqual(tiny, [], 'aucun texte sous 11 px');
  // Titre de la modale à 16 px, comme avant la refonte.
  assert.ok(/\.vz-title\s*\{[^}]*font-size:\s*16px/s.test(MODAL), 'titre de la modale à 16 px');
  // Contexte des deux platines : une ligne, les mêmes couleurs que les pistes.
  assert.ok(/\.vz-ctx\s*\{[^}]*font-size:\s*12px/s.test(MODAL), 'noms des morceaux à 12 px');
  assert.ok(MODAL.includes('A · {meta.titleA || \'—\'}') && MODAL.includes('B · {meta.titleB || \'—\'}'), 'les deux platines nommées');
  // Mesure lisible et éditable dans la même pastille.
  assert.ok(MODAL.includes('class="vz-bar-chip"') && /\.vz-bar-input\s*\{[^}]*font-size:\s*16px/s.test(MODAL), 'mesure en 16 px mono');
  assert.ok(MODAL.includes('aria-label={`Mesure du bloc ${i + 1}`}'), 'mesure éditable dans la même pastille');
  assert.ok(MODAL.includes('class="vz-dur"'), 'durée calculée sous la mesure');
  // Pastilles : cible confortable et libellé à 11 px (le mot porte le sens, plus de pictogramme).
  assert.ok(/\.vz-pill\s*\{[^}]*height:\s*26px/s.test(MODAL), 'pastilles hautes de 26 px');
  assert.ok(/\.vz-pill\s*\{[^}]*font-size:\s*11px/s.test(MODAL), 'libellés de pastilles à 11 px');
  // Rangées aérées, une seule grille.
  assert.ok(/\.vz-list\s*\{[^}]*gap:\s*5px/s.test(MODAL), 'rangées espacées de 5 px');
  // ALC-422 : hauteur minimale des rangées portée à ≈ 66 px, padding d'un cran plus large.
  assert.ok(/\.vz-row\s*\{[^}]*min-height:\s*66px/s.test(MODAL), 'rangées aérées en hauteur');
  assert.ok(/\.vz-row\s*\{[^}]*padding:\s*8px 10px/s.test(MODAL), 'rangées respirantes');
  assert.ok(MODAL.includes('title={titleDraft ||'), 'titre complet disponible au survol');
});

test('chronologie verticale par défaut : la mini-carte et une rangée par bloc (ALC-385)', () => {
  // La vue n'est plus une colonne : c'est une carte de tout le mashup, plus un repère de défilement.
  assert.ok(MODAL.includes('class="vz-strip"') && MODAL.includes('class="vz-map"'), 'mini-carte présente');
  assert.ok(MODAL.includes('{#each spans as span (span.index)}') && MODAL.includes('style="flex:{Math.max(1, span.bars)} 1 0%"'), 'segments proportionnels à la durée réelle');
  assert.ok(MODAL.includes('data-k={kind}') && MODAL.includes('MAP_LEGEND'), 'cinq états lisibles, décidés par la loi');
  assert.ok(MODAL.includes('onclick={() => selectFromMap(span.index)}'), 'la carte commande la sélection ET le surlignage');
  assert.ok(MODAL.includes('data-active={activeIndex === span.index'), 'le bloc choisi est repéré sur la carte');
  // Une rangée = un bloc : mesure, titre, Platine A, Platine B dans la même grille.
  assert.ok(MODAL.includes('class="vz-meas"') && MODAL.includes('class="vz-label-cell"') && (MODAL.match(/class="vz-deck-cell /g) ?? []).length === 1, 'quatre cellules, deux platines rendues par la même boucle');
  // ALC-422 : une seule grille — en-tête ET rangée partagent le même gabarit, gouttière centrale de
  // 16 px comprise. C'est ce qui fait tomber les colonnes exactement les unes sous les autres.
  assert.ok(
    (MODAL.match(/grid-template-columns: 84px minmax\(240px, 1\.4fr\) minmax\(240px, 1fr\) 16px minmax\(240px, 1fr\) 60px/g) ?? []).length === 2,
    'une seule grille, celle des en-têtes ET des rangées'
  );
  assert.ok(/\.vz-cols \{[^}]*position: sticky/s.test(MODAL), 'en-tête collant DANS la liste : l’alignement ne dépend plus de la gouttière');
  // L'horloge de départ vient de la loi, pas d'une constante recopiée.
  assert.ok(MODAL.includes('spanClocks') && MODAL.includes('arrangementClock(barsBefore * barSeconds)'), 'horloge de départ issue de la loi pure');
  // Une seule fenêtre de défilement : c'est la fin du problème « gauche ↔ droite ».
  assert.equal((MODAL.match(/class="vz-list"/g) ?? []).length, 1, 'un seul conteneur défilant');
  assert.ok(!MODAL.includes('data-testid="preview-vertical"') && !MODAL.includes('data-testid="preview-chrono"'), 'plus de seconde vue à synchroniser');
});

test('polissage : plus de doublons, états lisibles, actions secondaires discrètes (ALC-385)', () => {
  // Un seul verdict de chevauchement, et un seul : celui de la bande de commande.
  // ALC-385 : le verdict séparé disparaît — l'alerte de chevauchement vit DANS l'interrupteur.
  assert.ok(!MODAL.includes('Zéro chevauchement vocal'), 'plus de second verdict à côté de l’interrupteur');
  assert.ok(MODAL.includes('aria-label="Anti-chevauchement vocal"') && MODAL.includes("data-alert={summary.overlapBars > 0"), 'l’interrupteur porte le nom ET l’alerte');
  // Suppression discrète au repos, rouge au survol.
  assert.ok(MODAL.includes('class="vz-act danger"') && MODAL.includes('.vz-act.danger:hover { color: #ffb4ab;'), 'suppression discrète au repos, rouge au survol');
  assert.ok(MODAL.includes('class="vz-act"') && MODAL.includes('Dupliquer le bloc'), 'duplication à côté de la suppression, même discrétion');
  // Filtre : neutre au repos, coloré une fois actif — la même loi qu'avant.
  // ALC-422 : l'état vient de la loi (`filterInfoOf` → type borné `none | hpf | lpf`), et le détail
  // chiffré s'affiche sous le bouton.
  assert.ok(MODAL.includes('data-state={f.type}') && MODAL.includes(".vz-filter[data-state='hpf']"), 'filtre neutre au repos, teinté une fois actif');
  assert.ok(MODAL.includes('class="vz-filter-detail"'), 'fréquence et rampe réelles sous le micro-bouton');
  assert.ok(MODAL.includes('onclick={() => cycleFilter(i, row.deck)}') && !MODAL.includes('<select'), 'micro-bouton cyclique, plus de menu');
  // Une seule légende de couleurs, collée à la mini-carte.
  assert.ok(MODAL.includes('class="vz-swatch {item.kind}"') && MODAL.includes('class="vz-legend"'), 'légende unique, dérivée de MAP_LEGEND');
  assert.ok(!MODAL.includes('vz-deck-name'), 'plus de « Platine A/B » répété dans chaque rangée');
  // La respiration se lit comme la légende : une trame, pas un vide.
  assert.ok(MODAL.includes('data-k={kind}') && MODAL.includes('mapSegmentKind('), 'cinq états de segment, décidés par la loi');
  assert.ok(MODAL.includes("repeating-linear-gradient(45deg, #241d16 0 3px"), 'trame de respiration à deux tons discernables');
  assert.ok(MODAL.includes("[data-k='sil']") && MODAL.includes("data-silent={contentOf(i) === 'silence'"), 'silence tramé, pastilles toujours actives');
  // Aucun texte secondaire ne doit plus imposer sa largeur : la modale n'a plus de note pédagogique.
  assert.ok(!MODAL.includes('vz-note'), 'plus de note de bas de colonne');
});

test('JSON : à la demande seulement, export conservé en pied de modale', () => {
  assert.ok(MODAL.includes('let jsonOpen = $state(false);'), 'JSON masqué par défaut');
  assert.ok(MODAL.includes('data-testid="editor-json-toggle"') && MODAL.includes('&#123; &#125; Code JSON'), 'bouton « { } Code JSON »');
  assert.ok(MODAL.includes('{#if jsonOpen}') && MODAL.includes('data-testid="editor-json"'), 'zone JSON basculable');
  assert.ok(MODAL.includes('COPIER LE JSON') && MODAL.includes('data-testid="editor-copy"'), 'copie en un clic dans le pied');
  assert.ok(MODAL.includes("copied ? 'JSON COPIÉ' : 'COPIER LE JSON'"), 'confirmation visuelle de la copie');
  assert.ok(MODAL.indexOf('preview-vertical') < MODAL.indexOf('editor-json-toggle'), 'aperçu dans le corps, actions dans le pied');
});
