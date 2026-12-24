// ALC-349 : le Rouleau est une traduction FIDÈLE, COMPLÈTE et NON TRONQUÉE de la partition active.
// Test demandé par le ticket : une partition à 7 blocs (bar: 1, 9, 17, 25, 33, 41, 49) alternant
// Voix A / Voix B / Respiration / Outro, où chaque mesure, chaque durée et chaque rôle de stem
// (`deckA` / `deckB`) doit être reproduit sans écart, sans zone vide artificielle et sans libellé amputé.
// Lancement : node --import ./tests/loader.mjs --test tests/rollPartitionFidelity.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  axisBarsForScore,
  chapterBarLabel,
  cueVoiceTurnLabel,
  scoreChapterBounds,
  scoreExtentBars,
  scoreStructureChips,
  shortChapterLabel,
  VOICE_TURN_LABELS,
  type RollCueLike,
} from '$lib/utils/rollDisplay';
import { arrangementBarSeconds } from '$lib/audio/stemMix';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const BEATGRID = read('../src/lib/components/BeatgridView.svelte');
// ALC-351 : le bandeau/compteur de partition a migré du Beatgrid vers 03 • ORGUE.
const ORGAN = read('../src/lib/components/BarrelOrganView.svelte');
const ADAPTER = read('../src/lib/components/orgue/orgueAdapter.ts'); // ALC-430 (lot 2) : même loi d'axe
const MODAL = read('../src/lib/components/ArrangementEditorModal.svelte');

const AA = ['drums', 'bass', 'other']; // socle instrumental de la platine A

/** Partition de référence du ticket : 7 blocs, alternance A / B, respirations et outro final. */
const TIMELINE: RollCueLike[] = [
  { bar: 1, label: 'Intro instrumentale A', deckA: [...AA], deckB: [] },
  { bar: 9, label: 'Tour 1 — Voix A', deckA: ['vocals', ...AA], deckB: [] },
  { bar: 17, label: 'Réponse 1 — Voix B', deckA: [...AA], deckB: ['vocals'] },
  { bar: 25, label: 'Respiration instrumentale', deckA: [...AA], deckB: [] },
  { bar: 33, label: 'Tour 2 — Voix A', deckA: ['vocals', ...AA], deckB: [] },
  { bar: 41, label: 'Réponse 2 — Voix B', deckA: [...AA], deckB: ['vocals'] },
  { bar: 49, label: 'Outro', deckA: [], deckB: [] },
];
const BARS = TIMELINE.map((c) => c.bar);
// Platines « réelles » : la plus courte est B (96 mesures), le morceau maître en compte 248.
const BARS_A = 248;
const BARS_B = 96;

const bounds = () => scoreChapterBounds(TIMELINE, { totalBars: BARS_A });
/** Échelle du Rouleau, exactement celle du composant et du bandeau du Beatgrid. */
const axis = () =>
  axisBarsForScore({
    lastChapterEnd: scoreExtentBars(TIMELINE, BARS_A),
    barsA: BARS_A,
    barsB: BARS_B,
    totalBars: BARS_A,
    hasScore: true,
  });
/** `left`/`width` comme le composant : `pct(n) = n / axis × 100`. */
const pct = (bars: number) => (bars / axis()) * 100;

test('ALC-349 : 7 blocs — mesures, durées et bornes exactement celles de `score.timeline`', () => {
  const b = bounds();
  assert.equal(b.length, 7, 'un bloc par repère, rien de plus');
  assert.deepEqual(b.map((x) => x.bar), BARS);
  // Durée réelle = `nextCue.bar − bar`, soit 8 mesures par bloc ; le DERNIER est borné par la durée
  // typique (8 mes) au lieu d'être étalé jusqu'à la fin du morceau (`M49+` → `M248`, zone fantôme).
  assert.deepEqual(b.map((x) => x.endBar), [8, 16, 24, 32, 40, 48, 56]);
  assert.deepEqual(b.map((x) => x.bars), [8, 8, 8, 8, 8, 8, 8]);
  assert.deepEqual(b.map((x) => x.last), [false, false, false, false, false, false, true], 'seul le dernier est « fin ouverte »');
  assert.deepEqual(b.map((x) => x.label), TIMELINE.map((c) => c.label));
});

test('ALC-349 : aucun débordement fantôme ni zone vide — l’axe EST l’étendue de la partition', () => {
  assert.equal(scoreExtentBars(TIMELINE, BARS_A), 56, 'fin réelle du dernier bloc (M49 + 8 − 1)');
  // Avant : `max(lastChapterEnd + 16, plus courte platine)` = max(72, 96) = 96 → la partition
  // n'occupait que 58 % de la largeur, le reste était une zone vide artificielle.
  assert.equal(axis(), 56, 'aucun rembourrage, aucune largeur de platine ne gonfle l’axe');
  assert.notEqual(axis(), 96);

  // Géométrie : les 7 blocs couvrent TOUTE la largeur, dans l'ordre, sans trou ni chevauchement.
  const b = bounds();
  const spans = b.map((x) => ({ left: pct(x.bar - 1), width: pct(x.endBar - x.bar + 1) }));
  assert.ok(Math.abs(spans[0].left) < 1e-9, 'le premier bloc touche le bord gauche');
  const last = spans[spans.length - 1];
  assert.ok(Math.abs(last.left + last.width - 100) < 1e-9, 'le dernier bloc touche le bord droit (aucune zone vide)');
  const total = spans.reduce((s, x) => s + x.width, 0);
  assert.ok(Math.abs(total - 100) < 1e-9, `la partition remplit 100 % de la largeur (obtenu ${total.toFixed(4)} %)`);
  for (let i = 1; i < spans.length; i += 1) {
    assert.ok(Math.abs(spans[i - 1].left + spans[i - 1].width - spans[i].left) < 1e-9, `blocs ${i} et ${i + 1} jointifs`);
  }
  // Progression strictement croissante : la géométrie suit l'ordre des mesures du JSON.
  for (let i = 1; i < b.length; i += 1) assert.ok(b[i].bar > b[i - 1].bar && b[i].endBar > b[i - 1].endBar);
  // Le MÊME axe est utilisé par le bandeau d'action de 03 • ORGUE (un seul compteur M<n> / M<axe>).
  assert.ok(ORGAN.includes('axisBarsForScore({'), 'bandeau : même loi d’axe');
  // ALC-430 (lot 2) : l'étendue partagée inclut la QUEUE du dernier repère (fin réelle de partition) —
  // le Rouleau et le bandeau lisent la même loi.
  assert.ok(ORGAN.includes('scoreExtentBarsWithTail('), 'bandeau : même étendue de partition');
  assert.ok(ROLL.includes('scoreExtentBarsWithTail(score?.timeline'), 'rouleau : même étendue de partition');
  assert.ok(ADAPTER.includes('scoreExtentBarsWithTail(tl, input.totalBars)'), 'adaptateur : même étendue');
});

test('ALC-349 : rôles et stems strictement issus de `deckA` / `deckB` de chaque repère', () => {
  const b = bounds();
  assert.deepEqual(b.map((x) => x.turn), [
    VOICE_TURN_LABELS.breath, // M1 : socle A seul → Respiration
    VOICE_TURN_LABELS.vocalA, // M9 : `deckA` porte vocals → Voix A
    VOICE_TURN_LABELS.vocalB, // M17 : `deckB` porte vocals → Voix B
    VOICE_TURN_LABELS.breath, // M25
    VOICE_TURN_LABELS.vocalA, // M33
    VOICE_TURN_LABELS.vocalB, // M41
    'Silence', // M49 : Outro sans aucun stem → Silence (aucune platine active)
  ]);
  // Aucun chevauchement vocal et aucune voix annoncée là où le JSON n'en écrit pas.
  for (const [i, c] of TIMELINE.entries()) {
    const a = (c.deckA ?? []).includes('vocals');
    const d = (c.deckB ?? []).includes('vocals');
    assert.equal(a && d, false, `chevauchement vocal au bloc ${i + 1}`);
  }
  assert.deepEqual(b.map((x) => x.stemsA), TIMELINE.map((c) => [...(c.deckA ?? [])]));
  assert.deepEqual(b.map((x) => x.stemsB), TIMELINE.map((c) => [...(c.deckB ?? [])]));
  // Les lignes de rôle du Rouleau sont construites depuis CES stems (plus de plan d'alternance audio).
  assert.ok(ROLL.includes('formatDeckStemsSummary(b.stemsA'), 'ligne Platine A issue des stems du repère');
  assert.ok(ROLL.includes('formatDeckStemsSummary(b.stemsB'), 'ligne Platine B issue des stems du repère');
  assert.ok(!ROLL.includes('cueVoiceTurnLabel(mixerStore.vocalCallResponsePlan'), 'aucun rôle lu dans le plan audio');

  // STRUCTURE du Rouleau : mêmes repères, mêmes rôles, mêmes bornes.
  const chips = scoreStructureChips(b, arrangementBarSeconds(96.2));
  assert.deepEqual(chips.map((c) => c.bar), BARS);
  assert.deepEqual(chips.map((c) => c.turn), b.map((x) => x.turn));
  assert.deepEqual(chips.map((c) => c.kind), ['intro', 'vocal', 'vocal', 'respiration', 'vocal', 'vocal', 'final']);
  assert.deepEqual(chips.map((c) => c.transition), ['open', 'fade', 'fade', 'breath', 'fade', 'fade', 'close']);
});

test('ALC-349 : libellés lisibles ou repliés proprement, jamais un numéro de mesure amputé', () => {
  const b = bounds();
  // Largeur réelle d'un bloc sur la largeur de piste mesurée dans l'app (≈ 818 px au-delà de `lg`).
  const trackW = 818;
  const labels = b.map((x) => chapterBarLabel(pct(x.bars) * (trackW / 100), x.bar));
  for (const [i, l] of labels.entries()) {
    const bar = b[i].bar;
    if (l.mode === 'hidden') {
      assert.equal(l.text, '', `bloc ${bar} : aucun repère plutôt qu’un numéro tronqué`);
      continue;
    }
    assert.equal(l.text, l.mode === 'full' ? `M${bar}` : String(bar), `bloc ${bar} : repère complet ou chiffres seuls`);
    assert.ok(l.fontPx >= 7 && l.fontPx <= 10, `police bornée pour le bloc ${bar} (${l.fontPx} px)`);
    // Jamais un préfixe (« M1 » pour M11) : le texte est toujours la mesure ENTIÈRE.
    assert.ok(!/^M\d+$/.test(l.text) || l.text === `M${bar}`, 'jamais de numéro amputé');
  }
  // À cette échelle les blocs de 8 mesures sont larges : le mode complet s'applique partout.
  assert.deepEqual(labels.map((l) => l.mode), Array(7).fill('full'));
  assert.deepEqual(labels.map((l) => l.text), BARS.map((x) => `M${x}`));
  // Les libellés courts restent des mots entiers, l'infobulle garde le texte complet.
  assert.equal(shortChapterLabel(b[0].label), shortChapterLabel('Intro instrumentale A'));
  for (const [i, x] of b.entries()) {
    const s = shortChapterLabel(x.label);
    assert.ok(s && s.length <= 19 && (s.endsWith('…') || (x.label ?? '').includes(s)), `libellé court du bloc ${i + 1} : ${s}`);
  }
});

test('ALC-349 : APPLIQUER AU BEATGRID fait recalculer segments et échelle immédiatement', () => {
  // La modale pousse le texte VIVANT du champ dans le store… (ALC-348, vérifié ici pour la chaîne complète)
  assert.ok(MODAL.includes('mixerStore.importArrangementScoreText(current)'), 'APPLIQUER soumet le texte du champ');
  // …et le Rouleau relit la partition ACTIVE par dérivation : nouveaux segments + nouvel axe, sans rechargement.
  assert.ok(ROLL.includes('const score = $derived(mixerStore.activeArrangementScore);'), 'source réactive unique');
  assert.ok(ROLL.includes('const chapters = $derived.by<RollChapter[]>(() => {'), 'chapitres recalculés par dérivation');
  assert.ok(ROLL.includes('scoreChapterBounds(score.timeline as RollCueLike[], { totalBars })'), 'segments issus de la timeline appliquée');
  assert.ok(ROLL.includes('const registerRows = $derived.by(() => scoreRegisterRows(scoreBounds));'), 'ALC-352 : les 8 registres lisent les mêmes bornes');
  const axisBlock = ROLL.slice(ROLL.indexOf('const axisBars = $derived.by(() =>'), ROLL.indexOf('const axis = $derived('));
  assert.ok(axisBlock.includes('scoreExtentBarsWithTail(score?.timeline ?? [], totalBars)'), 'étendue recalculée depuis la partition active');
  assert.ok(axisBlock.includes("barsA: deckBars('A')") && axisBlock.includes("barsB: deckBars('B')"), 'bornes physiques transmises à la loi d’axe');
  assert.ok(ROLL.includes('const axis = $derived(score && chapters.length > 0 ? axisBars : totalBars);'), 'échelle bascule sur la partition dès qu’elle est active');
  // Une purge est faite à l'application (aucun plan résiduel ne contredit les stems du JSON appliqué).
  assert.ok(MODAL.includes('importArrangementScoreText'));
});

test('ALC-349 : le clic et la tête de lecture suivent l’échelle AFFICHÉE, pas la durée du morceau', () => {
  // Avant : `frac × totalBars` (248) alors que les blocs étaient dessinés sur un axe de 56 mesures —
  // la mesure visée par le clic ne correspondait pas à celle sous le curseur, et pouvait sortir de la
  // partition (tête hors échelle). Désormais les deux lisent `axis`.
  // ALC-361 : la mesure visée est celle DU PAPIER sous l'abscisse cliquée (inverse exact du
  // défilement) — sur l'axe affiché, jamais sur la durée du morceau.
  assert.ok(ROLL.includes('orgueBarAtViewportX(xViewport(e), viewStartEff, pxPerBar, axis)'), 'clic cartographié sur l’axe affiché');
  assert.ok(ROLL.includes('seekToBar(m);'), 'la mesure visée par le clic est bien celle du rouleau');
  assert.ok(!ROLL.includes('Math.floor(frac * totalBars)'), 'plus de cartographie sur la durée du morceau');
  assert.ok(ROLL.includes('aria-valuemax={axis}'), 'le curseur accessible annonce la même échelle que l’affichage');
  assert.ok(!ROLL.includes('aria-valuemax={totalBars}'), 'plus d’échelle divergente pour l’accessibilité');
  assert.ok(ROLL.includes('seekToBar(Math.min(axis, playMeasure + 1));'), '→ borné par la fin de la partition');
  assert.ok(ROLL.includes('seekToBar(Math.max(1, playMeasure - 1));'), '← borné par M1');
  // Graduations du bandeau : elles s'arrêtent à l'étendue de la partition (aucun repère hors partition).
  const gi = ROLL.indexOf('const graduations = $derived.by(() =>');
  const grad = ROLL.slice(gi, gi + 700);
  assert.ok(grad.includes('const total = axis;') && grad.includes('b <= total'), 'graduations bornées par l’axe de la partition');
  // ALC-360 : la mesure 1 reste TOUJOURS gradée et le pas vaut 1 sur une partition courte — la
  // collection est donc dédoublonnée (sinon `each_key_duplicate` empêche la vue de se monter).
  assert.ok(grad.includes('new Set<number>([1])'), 'mesure 1 toujours gradée, aucune clé dupliquée');
  // ALC-360 : la tête de lecture est désormais calculée par l'adaptateur, sur l'axe ET sur la largeur
  // réelle de l'axe (colonne d'en-tête déduite) — une seule tête, jamais deux tracés concurrents.
  assert.ok(ROLL.includes('playheadPixels(playheadBar, axis, axisW)'), 'tête de lecture sur l’axe affiché');
  const HEAD = readFileSync(fileURLToPath(new URL('../src/lib/components/orgue/RollPlayhead.svelte', import.meta.url)), 'utf8');
  assert.ok(ROLL.includes('measureToPixels') && HEAD.includes('contain: layout style paint'), 'géométrie partagée + rendu isolé (GPU)');
  assert.ok(HEAD.includes('transform:translateX(') && HEAD.includes('will-change: transform'), 'position appliquée en transform, sans reprise de mise en page');
  assert.ok(ROLL.includes('<RollPlayhead x={readLinePos} lit={litKeys.size > 0} />'), 'barre de lecture montée une seule fois');
  assert.ok(!ROLL.includes('vz-roll-needle') && !ROLL.includes('playX * 100'), 'ancienne aiguille retirée (pas de double tête)');
});

test('ALC-349 : rôle de voix — les trois libellés distincts sont bien rendus par la loi', () => {
  assert.equal(cueVoiceTurnLabel(['vocals'], []), VOICE_TURN_LABELS.vocalA);
  assert.equal(cueVoiceTurnLabel([], ['vocals']), VOICE_TURN_LABELS.vocalB);
  assert.equal(cueVoiceTurnLabel(['vocals'], ['vocals']), 'Voix A + B');
  assert.equal(cueVoiceTurnLabel([], []), 'Silence');
  assert.equal(cueVoiceTurnLabel(AA, []), VOICE_TURN_LABELS.breath, 'socle instrumental sans voix → Respiration');
});
