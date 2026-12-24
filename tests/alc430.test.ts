// ALC-430 — LOT 1 : la barre de stems permanente devient un CHÂSSIS DE BAIE (Venezia 1889) —
// matière sombre, filet laiton fin, chanfrein, puits, capot de console et LED de canal.
// Lancement : node --import ./tests/loader.mjs --test tests/alc430.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/lib/${p}`, import.meta.url)), 'utf8');
const DECKS = { A: src('components/DeckA.svelte'), B: src('components/DeckB.svelte') };
const ORGAN = src('components/BarrelOrganView.svelte');
const ROLL = src('components/ArrangementRoll.svelte');
const ADAPTER = src('components/orgue/orgueAdapter.ts'); // ALC-430 (lot 2) : troisième source d'axe

test('ALC-430 lot 1 — châssis de baie : matière sombre, filet laiton fin, chanfrein, puits', () => {
  for (const [letter, deck] of [
    ['A', DECKS.A],
    ['B', DECKS.B],
  ] as const) {
    // Le châssis se nomme et ne se décore plus par utilitaires (une seule matière, un seul endroit).
    assert.ok(deck.includes('class="deck-faders deck-stem-bank" data-chassis="stem-rack"'), `châssis nommé (${letter})`);
    assert.ok(!/deck-stem-bank bg-surface-container-high/.test(deck), 'aucun fond utilitaire concurrent');
    const css = deck.slice(deck.indexOf('.deck-stem-bank {'), deck.indexOf('.deck-stem-hint {'));
    assert.ok(/background: linear-gradient\(180deg, #1a1410/.test(css), 'matière sombre de baie');
    assert.ok(/border: 1px solid rgba\(237, 191, 122, 0\.22\)/.test(css), 'FILET LAITON FIN (1 px)');
    assert.ok(css.includes('inset 0 1px 0 rgba(237, 191, 122, 0.14)'), 'arête éclairée du filet');
    assert.ok(deck.includes('.deck-stem-bank::before'), 'chanfrein interne');
    assert.ok(/\.deck-stem-rack \{[^}]*inset 0 2px 6px rgba\(0, 0, 0, 0\.92\)/s.test(deck), 'puits enfoncé');
    assert.ok(/\.deck-stem-keys \{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/s.test(deck), 'quatre touches serties');
  }
});

test('ALC-430 lot 1 — LED par CANAL (émeraude A / bleu B), éteinte si mutée', () => {
  assert.match(DECKS.A, /\.deck-stem-bank \{\s*--acc: var\(--vz-ch-a\);/, 'accent émeraude sur la baie A');
  assert.match(DECKS.B, /\.deck-stem-bank \{\s*--acc: var\(--vz-ch-b\);/, 'accent bleu électrique sur la baie B');
  assert.match(DECKS.A, /--chip-txt: var\(--vz-ch-a-text\);/, 'texte de canal A');
  assert.match(DECKS.B, /--chip-txt: var\(--vz-ch-b-text\);/, 'texte de canal B');
  for (const [letter, deck, color] of [
    ['A', DECKS.A, '#10b981'],
    ['B', DECKS.B, '#00A3FF'],
  ] as const) {
    // La LED prend la couleur de SON canal et s'allume à l'état audible…
    const ledCss = deck.slice(deck.indexOf('.vz-stem-key-on .vz-stem-led {'), deck.indexOf('.vz-stem-icon {'));
    assert.ok(ledCss.includes(`background: var(--acc, ${color});`), `LED au canal ${letter}`);
    assert.ok(ledCss.includes(`box-shadow: 0 0 6px var(--acc, ${color});`), `lueur de LED ${letter}`);
    assert.ok(ledCss.includes(`border-color: var(--acc, ${color});`), `liseré de LED ${letter}`);
    // …et s'ÉTEINT (aucune lueur) dès que le registre est muté.
    assert.ok(/\.vz-stem-key-muted \.vz-stem-led \{[\s\S]*?background: #241d17;/.test(deck), 'LED éteinte si mutée');
    assert.ok(/\.vz-stem-key-muted \.vz-stem-led \{[\s\S]*?inset 0 0 2px rgba\(0, 0, 0, 0\.9\)/.test(deck), 'aucune lueur résiduelle');
    // LED sertie de 5 px, éteinte par défaut.
    assert.ok(/\.vz-stem-led \{[^}]*width: 5px;[^}]*height: 5px;/s.test(deck), 'LED sertie');
  }
});

test('ALC-430 lot 1 — rendu de console : capot, enfoncement franc, états lisibles', () => {
  for (const deck of [DECKS.A, DECKS.B]) {
    // Capot : rayon court (chanfrein), face bombée, paroi basse, porte-à-faux.
    assert.ok(/\.vz-stem-key \{[^}]*border-radius: 4px;/s.test(deck), 'chanfrein du capot');
    assert.ok(/\.vz-stem-key \{[^}]*background: linear-gradient\(180deg, var\(--vz-key-top/s.test(deck), 'face bombée');
    assert.ok(/\.vz-stem-key \{[^}]*0 2px 3px rgba\(0, 0, 0, 0\.45\)/s.test(deck), 'porte-à-faux');
    // Enfoncement FRANC à l'appui : la touche descend dans son puits et perd son relief.
    assert.ok(/\.vz-stem-key:active:not\(\[aria-disabled='true'\]\) \{[\s\S]*?transform: translateY\(1px\);[\s\S]*?inset 0 2px 5px/s.test(deck), 'enfoncement actif');
    // État actif : relief enfoncé + liseré du canal (déjà posé en ALC-276-3, conservé).
    const onCss = deck.slice(deck.indexOf('.vz-stem-key-on {'), deck.indexOf('.vz-stem-key-disabled {'));
    assert.ok(onCss.includes('inset 0 2px 6px rgba(0, 0, 0, 0.9)'), 'relief enfoncé conservé');
    assert.ok(onCss.includes('border-color: var(--acc,'), 'liseré de canal');
    assert.ok(/\.vz-stem-key-muted \{[\s\S]*?filter: saturate\(0\.5\)/.test(deck), 'matière mate si mutée');
    assert.ok(/\.vz-stem-key-disabled \{[\s\S]*?border-style: dashed;/.test(deck), 'état non séparé lisible');
  }
});

test('ALC-430 lot 1 — mécanisme et invariants intacts, tiroir non dupliqué', () => {
  for (const [letter, deck] of [
    ['A', DECKS.A],
    ['B', DECKS.B],
  ] as const) {
    assert.equal((deck.match(/mixerStore\.hitStem\(deck\.id, stem\)/g) ?? []).length, 1, 'touche latching conservée');
    assert.equal((deck.match(/mixerStore\.soloStem\(deck\.id, stem\)/g) ?? []).length, 1, 'solo au clic droit conservé');
    assert.equal((deck.match(/stemKeyRows\(\)/g) ?? []).length, 1, 'une seule barre de stems');
    assert.ok(deck.includes('mixerStore.setStemPreset(deck.id, '), 'presets restants dans le tiroir');
    assert.ok(deck.includes('valueText={deckVolumeDbText}'), 'ALC-375 conservé');
    assert.ok(deck.includes('mixerStore.cancelAutoMix()'), 'ALC-169 conservé');
    assert.ok(/taper="fader"/.test(deck), 'ALC-260-1 conservé');
    assert.ok(deck.includes('hint={deck.filePath'), 'ALC-368 conservé');
    // Plancher typographique 11 px : ni utilitaire, ni règle CSS sous le plancher.
    assert.deepEqual(deck.match(/text-\[(8|9|10)px\]/g) ?? [], [], `plancher utilitaire (${letter})`);
    assert.deepEqual(deck.match(/font-size: (8|9|10)px/g) ?? [], [], `plancher CSS (${letter})`);
    // Chiffres tabulaires et non-césure tenus là où ils s'appliquent.
    assert.ok(deck.includes('tabular-nums') && deck.includes('whitespace-nowrap'), 'tabular-nums + nowrap');
  }
  // La fenêtre reste tenue : la contrainte de la vue 03 est portée par ses platines, inchangée.
  assert.ok(DECKS.A.includes('h-screen overflow-hidden') && DECKS.B.includes('h-screen overflow-hidden'), 'h-screen overflow-hidden conservé');
  assert.ok(!/min-height: 3[0-9]rem/.test(ORGAN), 'aucune hauteur minimale inventée dans la colonne');
});

/* ────────────────────────────────────────────────────────────────────────────────────────────────
   ALC-430 — LOT 2 : borne de fin au-delà de M58, ruban nu + micro-tick, sculpture et transitoires.
   ─────────────────────────────────────────────────────────────────────────────────────────────── */

test('ALC-430 lot 2 — l’axe va jusqu’à la FIN RÉELLE de la partition (au-delà de M58)', async () => {
  const { axisBarsForScore, scoreExtentBars, scoreExtentBarsWithTail, ROLL_LAST_CHAPTER_SPAN_BARS } = await import(
    '$lib/utils/rollDisplay'
  );
  // Le cas constaté : dernier repère M51. La nominale d'un chapitre (8 mesures) coupait l'axe à M58 —
  // la partition jouait encore.
  const TL = [{ bar: 1 }, { bar: 9 }, { bar: 25 }, { bar: 51 }];
  // Avant : le dernier repère recevait la nominale des chapitres (la MÉDIANE des durées réelles, ici
  // 16 mesures) — l'axe s'arrêtait donc AVANT la fin de la partition.
  assert.equal(scoreExtentBars(TL, 96), 66, 'ancienne borne : M51 + nominale médiane − 1 = M66');
  assert.equal(scoreExtentBarsWithTail(TL, 96), 82, 'nouvelle borne : M51 + sa queue réelle (32) − 1 = M82');
  const axis = axisBarsForScore({ lastChapterEnd: scoreExtentBarsWithTail(TL, 96), barsA: 96, barsB: 96, totalBars: 96, hasScore: true });
  assert.equal(axis, 82, 'l’axe dépasse M58 et suit la fin réelle de la partition');
  // La queue est bornée par la DURÉE EFFECTIVE : si les platines s'arrêtent à M60, l'axe s'arrête à M60.
  assert.equal(scoreExtentBarsWithTail(TL, 60), 60, 'borné par la durée effective');
  assert.equal(scoreExtentBarsWithTail(TL, 30), 30, 'aucune mesure inventée au-delà des platines');
  // Et jamais l'étalement reproché par ALC-347 : un Extended Mix de 144 mesures ne devient pas M144+.
  assert.equal(scoreExtentBarsWithTail([{ bar: 1 }, { bar: 43 }], 144), 74, 'queue plafonnée (43 + 32 − 1)');
  assert.equal(ROLL_LAST_CHAPTER_SPAN_BARS, 32);
  // Un seul repère, sans durée connue : la queue reste finie.
  assert.equal(scoreExtentBarsWithTail([{ bar: 5 }], Number.NaN), 36, 'durée inconnue : plafond de queue, jamais l’infini');
  // Les chapitres intermédiaires gardent leur nominale (aucune dérive).
  const bounds = (await import('$lib/utils/rollDisplay')).scoreChapterBounds(TL, { totalBars: 96, lastSpanBars: 32 });
  assert.deepEqual(bounds.map((b) => b.bars), [8, 16, 26, 32], 'seul le DERNIER repère porte la queue');
  // La loi est partagée par les TROIS sources d'axe : le carton, le bandeau, l'adaptateur d'orgue.
  assert.ok(ROLL.includes('scoreExtentBarsWithTail(score?.timeline ?? [], totalBars)'), 'axe du carton');
  assert.ok(ORGAN.includes('scoreExtentBarsWithTail(arrScore.timeline, rollTotalBars)'), 'axe du bandeau');
  assert.ok(ADAPTER.includes('scoreExtentBarsWithTail(tl, input.totalBars)'), 'axe de l’adaptateur');
  assert.ok(ADAPTER.includes('lastSpanBars: ROLL_LAST_CHAPTER_SPAN_BARS'), 'même queue des deux côtés');
});

test('ALC-430 lot 2 — ruban bas : numéro NU (tabular-nums, 11 px) + micro-tick, plus de cadre', () => {
  const css = ROLL.slice(ROLL.indexOf('.vz-roll-head-bar {'), ROLL.indexOf('.vz-roll-head-mark {'));
  // Le cadre a disparu : ni fond, ni rembourrage, ni rayon, ni hauteur de pastille.
  assert.ok(css.includes('background: transparent'), 'plus de pastille de fond');
  assert.ok(css.includes('padding: 0;') && css.includes('border: 0;') && css.includes('border-radius: 0;'), 'plus de cadre');
  assert.ok(!/color-mix\(in srgb, #c9a24a/.test(css), 'plus de fond laiton plein');
  // Le chiffre reste lisible et nu : laiton clair, ombre portée, chiffres tabulaires à 11 px.
  assert.ok(css.includes('font-variant-numeric: tabular-nums'), 'chiffres tabulaires');
  assert.ok(css.includes('font-size: 11px'), 'plancher typographique (ALC-385)');
  assert.ok(css.includes('color: #edcf9a') && css.includes('text-shadow'), 'lisible directement sur le ruban');
  // Le micro-tick porte la position exacte (1 px, vertical, sous la marque).
  assert.ok(ROLL.includes('.vz-roll-head-mark::after'), 'micro-tick présent');
  const tick = ROLL.slice(ROLL.indexOf('.vz-roll-head-mark::after'), ROLL.indexOf('.vz-roll-head-mark::after') + 260);
  assert.ok(tick.includes('width: 1px') && tick.includes('height: 6px'), 'un seul trait, vertical');
  assert.ok(tick.includes('background: #edbf7a'), 'laiton');
  // Le numéro reste lu par les tests et dit par l'accessibilité (aucune perte d'information).
  assert.ok(ROLL.includes('data-testid="roll-head-bar"'), 'repère de test conservé');
  assert.ok(ROLL.includes('M{Math.max(1, Math.round(playMeasure))}'), 'chiffre de mesure conservé');
});

test('ALC-430 lot 2 — sculpture empty/weak/full et attaques vs queues, sur la base de temps ALC-428', async () => {
  const { phrasePresence, phraseTransients, phraseZones, PHRASE_TRANSIENT_MAX, PHRASE_TRANSIENT_FLOOR } = await import(
    '$lib/utils/phraseBreath'
  );
  // Profils RÉELS : une attaque puis une retombée (dream-pop), un crescendo, une nappe plate, une voix pleine.
  const decay = [...Array.from({ length: 6 }, () => 0.02), 0.95, 0.45, ...Array.from({ length: 30 }, (_, i) => 0.05 / (i + 1))];
  const swell = [...Array.from({ length: 20 }, (_, i) => 0.1 + i * 0.03), ...Array.from({ length: 8 }, () => 0.7)];
  const bed = Array.from({ length: 40 }, () => 0.03); // sous le seuil de présence : une nappe, pas une voix
  const full = Array.from({ length: 40 }, () => 0.62);
  assert.equal(phrasePresence(decay)?.shape, 'decay', 'attaque puis queue : decay');
  assert.equal(phrasePresence(swell)?.shape, 'swell', 'crescendo mesuré : swell');
  assert.equal(phrasePresence(bed)?.shape, 'bed', 'nappe plate : bed');
  assert.equal(phrasePresence(full)?.shape, 'flat', 'voix pleine : flat');
  assert.equal(phrasePresence(bed)?.level, 'weak');
  assert.equal(phrasePresence(full)?.level, 'full');

  // Les trois états restent DISJOINTS et la sculpture accompagne le niveau mesuré de la zone.
  const zones = phraseZones(
    [
      { bar: 9, stemsA: [], stemsB: ['vocals'], peakB: 0.95, presenceB: 'weak', shapeB: 'decay' },
      { bar: 25, stemsA: ['drums'], stemsB: ['vocals'], peakB: 0.62, presenceB: 'full', shapeB: 'flat' },
      { bar: 33, stemsA: ['drums'], stemsB: ['vocals'], peakB: 0.9, presenceB: 'empty', shapeB: 'bed' },
    ],
    48
  );
  assert.equal(zones.find((z) => z.startBar === 9)?.shape, 'decay');
  assert.equal(zones.find((z) => z.startBar === 9)?.weak, true);
  assert.equal(zones.find((z) => z.startBar === 25)?.shape, 'flat');
  assert.equal(zones.find((z) => z.startBar === 33)?.rmsEmpty, true);
  assert.equal(zones.find((z) => z.startBar === 33)?.weak, false, 'vide ≠ souffle');

  // Attaques : bornées, ordonnées, jamais confondues avec une queue lisse.
  const many = Array.from({ length: 60 }, (_, i) => (i % 7 === 0 ? 0.9 : 0.02));
  assert.ok(phraseTransients(many).length <= PHRASE_TRANSIENT_MAX, 'jamais une barrière de traits');
  assert.ok(phraseTransients(many).length > 0);
  const positions = phraseTransients(many).map((x) => x.position);
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'traits rendus dans l’ordre de lecture');
  assert.deepEqual(phraseTransients(Array.from({ length: 40 }, (_, i) => 0.4 * Math.exp(-i / 12))), [], 'aucune attaque sur une retombée lisse');
  assert.ok(PHRASE_TRANSIENT_FLOOR > 0 && PHRASE_TRANSIENT_MAX >= 4);

  // Rendu : la sculpture est LUE par la zone, et rien n'est dessiné sur une enveloppe de repli.
  assert.ok(ROLL.includes('data-shape={zone.shape ?? undefined}'), 'sculpture exposée à la feuille');
  for (const shape of ['decay', 'swell', 'bed']) {
    assert.ok(ROLL.includes(`.phrase-zone[data-shape='${shape}']`), `écriture de sculpture : ${shape}`);
  }
  assert.ok(ROLL.includes('if (laneMono) continue;'), 'aucune courbe sur lane.proxy');
  assert.ok(ROLL.includes('data-strength={tr.strength.toFixed(2)}'), 'force mesurée portée par le trait');
  assert.ok(ROLL.includes(".phrase-transient[data-strength^='0.3']"), 'l’éclat suit la force');
});
