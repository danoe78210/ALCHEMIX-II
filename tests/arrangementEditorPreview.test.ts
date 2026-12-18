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

test('modale : typographie agrandie et cartes aérées', () => {
  const tiny = MODAL.match(/text-\[(9|10)px\]|font-size:\s*(9|10)px/g) ?? [];
  assert.deepEqual(tiny, [], 'aucun texte en 9/10 px');
  assert.ok(MODAL.includes('text-[16px] font-bold uppercase tracking-widest text-[#edbf7a]'), 'titre de la modale à 16 px');
  assert.ok(MODAL.includes('text-[15px] font-bold uppercase tracking-wider text-emerald-300'), 'nom du morceau A lisible (15 px)');
  assert.ok(MODAL.includes('text-[15px] font-bold uppercase tracking-wider text-[#00A3FF]'), 'nom du morceau B lisible (15 px)');
  assert.ok(MODAL.includes('class="vz-bar-chip"') && MODAL.includes('font-size: 14px'), 'mesure en 14 px mono');
  assert.ok(MODAL.includes('class="vz-bar-input"') && MODAL.includes('aria-label={`Mesure du bloc ${i + 1}`}'), 'mesure éditable dans la même pastille');
  assert.ok(MODAL.includes('class="vz-dur-chip"'), 'durée calculée dans la même pastille que la mesure');
  assert.ok(/\.vz-pill\s*\{[^}]*min-height:\s*34px/s.test(MODAL), 'pastilles de stems hautes de 34 px');
  assert.ok(/\.vz-pill\s*\{[^}]*font-size:\s*13px/s.test(MODAL), 'libellés de pastilles à 13 px gras');
  assert.ok(/\.vz-editor-block\s*\{[^}]*gap:\s*8px/s.test(MODAL), 'cartes de blocs aérées (gap 8 px)');
  assert.ok(/\.vz-editor-block\s*\{[^}]*padding:\s*10px 11px/s.test(MODAL), 'cartes de blocs respirantes');
  assert.ok(MODAL.includes('title={titleDraft ||'), 'titre complet disponible au survol');
});

test('chronologie verticale par défaut : ligne par bloc, moitiés A / B, repères de lecture', () => {
  assert.ok(MODAL.includes("let previewMode = $state<'vertical' | 'horizontal'>('vertical')"), 'vertical par défaut');
  assert.ok(MODAL.includes('data-testid={`preview-mode-${mode.id}`}') && MODAL.includes('aria-pressed={previewMode === mode.id}'), 'bascule accessible');
  assert.ok(MODAL.includes('setPreviewMode(mode.id)') && MODAL.includes('storePreviewMode(mode)'), 'choix appliqué puis mémorisé');
  assert.ok(MODAL.includes('data-testid="preview-vertical"') && MODAL.includes('data-testid="preview-vertical-scroll"'), 'canevas vertical et sa fenêtre de défilement');
  assert.ok(MODAL.includes('style="top:{row.topPx}px; height:{row.heightPx}px"'), 'position et hauteur posées depuis la loi pure');
  assert.ok(MODAL.includes('{#each vertical.ticks as tick (tick.bar)}') && MODAL.includes('class="vz-tick-label">M{tick.bar}<'), 'règle de temps graduée');
  assert.ok(MODAL.includes('class="vz-half {side.tone}"') && MODAL.includes('class="vz-row-gutter"'), 'gouttière et moitiés Platine A / Platine B');
  assert.ok(MODAL.includes("function halfOf(span: ArrangementBlockSpan, deck: 'A' | 'B')"), 'une seule fonction décrit le contenu d’une moitié');
  assert.ok(MODAL.includes('data-testid={`preview-half-${side.deck}-${row.bar}`}') && MODAL.includes("data-voice={half.voice ? 'true' : 'false'}"), 'état vocal exposé par moitié');
  assert.ok(MODAL.includes('data-testid={`preview-filter-${side.deck}-${row.bar}`}') && MODAL.includes('{half.filter.toUpperCase()}'), 'badge HPF/LPF sur la ligne');
  assert.ok(MODAL.includes('class="vz-row-clock"') && MODAL.includes('arrangementClock(barsBefore * barSeconds)'), 'horloge de départ du bloc, issue de la loi pure');
  assert.ok(MODAL.includes('data-testid={`preview-breath-${row.bar}`}') && MODAL.includes('>Respiration</span>'), 'une respiration se NOMME, elle n’est pas un vide');
  assert.ok(MODAL.includes('class="vz-vert-fade"') && MODAL.includes('hiddenBelow > 0') && MODAL.includes('data-testid="preview-more"'), 'blocs hors champ comptés et signalés');
  assert.ok(MODAL.includes('hiddenBelow > 1 ? \'s\' : \'\'') && MODAL.includes('class="vz-vert-more"'), 'compteur de blocs hors champ accordé au nombre');
  assert.ok(MODAL.includes('new ResizeObserver(() => (viewportPx = el.clientHeight))') && MODAL.includes('onscroll={() => (scrollTop = verticalScroll?.scrollTop ?? 0)}'), 'fenêtre visible mesurée, jamais devinée');
  assert.ok(MODAL.includes('onclick={() => focusBlock(row.index)}') && MODAL.includes('el.scrollIntoView({ block: \'nearest\' })'), 'clic sur une ligne → carte mise en évidence et défilée');
  assert.ok(MODAL.includes('function onRowKey(event: KeyboardEvent, position: number)') && MODAL.includes("event.key === 'ArrowDown'") && MODAL.includes("event.key === 'Home'"), 'parcours clavier ↑/↓/Début/Fin');
  assert.ok(MODAL.includes('tabindex={activeIndex === row.index ? 0 : -1}') && MODAL.includes('role="button"'), 'tabindex mouvant sur une ligne réellement interactive');
  assert.ok(MODAL.includes('data-testid="preview-chrono"'), 'vue horizontale conservée (aucune capacité retirée)');
});

test('polissage : plus de doublons, états lisibles, actions secondaires discrètes', () => {
  const badges = MODAL.split('Zéro chevauchement vocal').length - 1;
  assert.equal(badges, 1, 'un seul verdict affiché : celui du panneau');
  assert.ok(MODAL.includes('Anti-chevauchement') && MODAL.includes('aria-label="Éviter le chevauchement vocal"'), 'le contrôle d’en-tête reste nommé sans répéter la phrase');
  assert.ok(MODAL.includes('class="venezia-key vz-del h-7 w-7 shrink-0"') && MODAL.includes('.vz-editor-block:hover .vz-del'), 'suppression discrète au repos, rouge au survol/focus');
  assert.ok(MODAL.includes("data-state={row.deck === 'A' ? block.filterA : block.filterB}") && MODAL.includes(".vz-editor-select[data-state='hpf']"), 'filtre neutre au repos, ambre une fois actif');
  assert.ok(MODAL.includes('class="vz-swatch a"') && MODAL.includes('class="vz-legend-item'), 'légende de couleurs collée aux données');
  assert.ok(!MODAL.includes('class="vz-deck-name {row.tone}"'), 'plus de « Platine A/B » répété dans chaque carte');
  assert.ok(MODAL.includes('ligne émeraude = Platine A') && MODAL.includes('ligne bleue = Platine B'), 'la correspondance couleur ↔ platine est expliquée une fois');
  assert.ok(MODAL.includes('border: 1px dashed #8c6d3f'), 'creux de respiration contrasté (liseré ≥ 3:1), jamais noir sur noir');
  assert.ok(MODAL.includes('.vz-swatch.rest { background: repeating-linear-gradient(45deg, #4a3c2a'), 'hachurage « respiration » à deux tons discernables (≥ 1,7:1, était 1,2:1)');
  // ALC-346ter : la vision graphique déborderait du panneau (moitiés B rognées) si la note restait
  // en `white-space: nowrap` : son minimum de contenu vaut 1084 px et les colonnes ne cèdent pas.
  assert.ok(MODAL.includes('.vz-note { white-space: normal'), 'la note pédagogique se replie au lieu d’imposer sa largeur');
  assert.equal((MODAL.match(/flex min-h-0 min-w-0 flex-col/g) ?? []).length, 2, 'les deux colonnes du corps peuvent céder (min-w-0)');
});

test('JSON : à la demande seulement, export conservé en pied de modale', () => {
  assert.ok(MODAL.includes('let jsonOpen = $state(false);'), 'JSON masqué par défaut');
  assert.ok(MODAL.includes('data-testid="editor-json-toggle"') && MODAL.includes('&#123; &#125; Code JSON'), 'bouton « { } Code JSON »');
  assert.ok(MODAL.includes('{#if jsonOpen}') && MODAL.includes('data-testid="editor-json"'), 'zone JSON basculable');
  assert.ok(MODAL.includes('COPIER LE JSON') && MODAL.includes('data-testid="editor-copy"'), 'copie en un clic dans le pied');
  assert.ok(MODAL.includes("copied ? 'JSON COPIÉ' : 'COPIER LE JSON'"), 'confirmation visuelle de la copie');
  assert.ok(MODAL.indexOf('preview-vertical') < MODAL.indexOf('editor-json-toggle'), 'aperçu dans le corps, actions dans le pied');
});
