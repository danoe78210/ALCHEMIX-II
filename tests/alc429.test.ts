// ALC-429 — Matériel de platine (4 potentiomètres sur une ligne + barre de stems), rendu temps réel du
// Rouleau (cache de fenêtres, gel de geste, régime léger) et attaques locales de la couche Phrase & Souffle.
// Lancement : node --import ./tests/loader.mjs --test tests/alc429.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/lib/${p}`, import.meta.url)), 'utf8');
const DECK = { A: src('components/DeckA.svelte'), B: src('components/DeckB.svelte') };
const ROLL = src('components/ArrangementRoll.svelte');

test('ALC-429 — platines : QUATRE potentiomètres sur UNE rangée, invariants conservés', () => {
  for (const [letter, deck, accent] of [
    ['A', DECK.A, 'emerald'],
    ['B', DECK.B, 'sky'],
  ] as const) {
    // Une seule rangée : les quatre commandes vivent dans le MÊME conteneur `role="group"`.
    assert.equal((deck.match(/<VzPot\b/g) ?? []).length, 4, `quatre potentiomètres (${letter})`);
    const rowAt = deck.indexOf('class="vz-pot-row"');
    const groupEnd = deck.indexOf('</div>', deck.indexOf('aria-label="Quatre commandes'));
    assert.ok(rowAt > 0, 'rangée unique');
    for (const id of ['low', 'high', 'volume', 'pitch']) {
      const at = deck.indexOf(`testId="deck-pot-${id}-${letter.toLowerCase()}"`);
      assert.ok(at > rowAt && at < groupEnd, `${id} DANS la rangée`);
    }
    assert.ok(!/deck-pot-bank/.test(deck), 'plus de second banc de potentiomètres');
    // Invariants : AUTO-MIX coupé au geste LOW EQ (ALC-169), taper volume (ALC-260-1), texte du volume
    // (ALC-375) et infobulle base → effectif (ALC-368).
    const potRow = deck.slice(rowAt, groupEnd);
    assert.ok(potRow.includes('mixerStore.cancelAutoMix()'), 'ALC-169 conservé (geste LOW EQ = fin d’AUTO-MIX)');
    assert.ok(/bind:value=\{deck\.volumeDb\}[\s\S]{0,160}taper="fader"/.test(deck), 'ALC-260-1 conservé');
    assert.ok(deck.includes('valueText={deckVolumeDbText}'), 'ALC-375 conservé');
    assert.ok(deck.includes('hint={deck.filePath'), 'ALC-368 conservé');
    // Zone de saisie confortable : le corps reste large et le geste vertical est celui de la loi.
    assert.ok(!/size=\{([12]?[0-9])\}/.test(deck), 'aucun potentiomètre ridiculement petit');
    assert.ok(deck.includes(`accent="${accent}"`), 'couleur de canal');
    // Plancher typographique (ALC-385) dans toute la platine.
    assert.deepEqual(deck.match(/text-\[(8|9|10)px\]/g) ?? [], [], `plancher 11 px (${letter})`);
  }
});

test('ALC-429 — platines : banc de stems fusionné au tiroir STEMS IA, même mécanisme', () => {
  for (const [letter, deck] of [
    ['A', DECK.A],
    ['B', DECK.B],
  ] as const) {
    // Le banc élastique qui portait les deux faders porte désormais la barre de stems.
    assert.match(deck, /class="deck-faders deck-stem-bank/, 'barre à la place libérée');
    assert.ok(deck.includes(`aria-label="Stems — platine ${letter}"`), 'groupe nommé');
    assert.ok(deck.includes('stemKeyRows()'), 'les quatre registres viennent de la table partagée');
    // Le mécanisme est CELUI du tiroir : touche latching `hitStem`, solo au clic droit — pas de seconde loi.
    assert.ok(deck.includes('mixerStore.hitStem(deck.id, stem)'), 'mute par la touche latching');
    assert.ok(deck.includes('mixerStore.soloStem(deck.id, stem)'), 'solo au clic droit');
    assert.ok(deck.includes("class=\"vz-stem-key w-full"), 'touches de stems réutilisées');
    assert.ok(deck.includes('{on ? '), 'état actif / muté franc exposé');
    assert.ok(deck.includes('data-status={deck.stemsStatus}') || deck.includes('data-status={deck.stemsStatus'), 'état de séparation annoncé');
    assert.ok(deck.includes('NON SÉPARÉ'), 'aucune barre menteuse quand rien n’est séparé');
    // Pas de doublon : une seule rangée de touches pour toute la platine.
    assert.equal((deck.match(/stemKeyRows\(\)/g) ?? []).length, 1, 'une seule barre de stems par platine');
    // ALC-431 : le banc permanent et la fenêtre de séparation ont FUSIONNÉ dans un seul tiroir — la
    // rangée de touches vit désormais DANS ce tiroir, portée par le châssis élastique : une seule
    // fenêtre de stems, un seul chevron, un seul mécanisme.
    const barAt = deck.indexOf('class="deck-faders deck-stem-bank');
    const barEnd = deck.indexOf('<!-- Télémétrie Rythme & Clef', barAt);
    const chassis = deck.slice(barAt, barEnd);
    assert.ok(chassis.includes('stemKeyRows()'), 'rangée dans le châssis élastique');
    assert.ok(/<HorologicalDrawer[\s\S]*title="STEMS IA/.test(chassis), 'châssis porté par le tiroir STEMS IA');
    assert.ok(chassis.includes('</HorologicalDrawer>'), 'le tiroir se referme dans le châssis');
    // Le tiroir garde ses PRESETS, dans le MÊME tiroir que les touches (fonctions non dupliquées).
    assert.ok(chassis.includes('mixerStore.setStemPreset(deck.id, '), 'presets conservés dans le tiroir');
    // Tags ID3 : la fiche complète reste dans le panneau dédié (pas de doublon sur la façade).
    assert.ok(deck.includes('MÉTADONNÉES & SPECS AUDIO'), 'panneau dédié conservé');
  }
});

test('ALC-429 — cache d’échantillonnage : deux lectures identiques, une seule agrégation', async () => {
  const { WaveWindowCache, waveWindowKey, ROLL_WAVE_CACHE_MAX } = await import('$lib/utils/rollWaveform');
  const key = (over: Partial<Parameters<typeof waveWindowKey>[0]> = {}) =>
    waveWindowKey({
      scoreId: 't4-1-49-s8-e9-b91.6',
      deck: 'B',
      lane: 'vocals',
      startBar: 16,
      endBar: 24,
      sampleCount: 48,
      envelopeLength: 1024,
      ...over,
    });
  const cache = new WaveWindowCache();

  // Première lecture : manquée, puis posée. Seconde lecture : SERVIE, sans ré-agrégation.
  assert.equal(cache.get(key()), null, 'première lecture : rien en mémoire');
  const points = [0.1, 0.2, 0.3];
  cache.set(key(), points);
  assert.deepEqual(cache.get(key()), points, 'seconde lecture : la même fenêtre, sans recalcul');
  assert.deepEqual(cache.stats(), { hits: 1, misses: 1, size: 1 });

  // La clé distingue tout ce qui change le résultat : partition, platine, registre, résolution, enveloppe.
  const variants = [key({ scoreId: 'autre' }), key({ deck: 'A' }), key({ lane: 'drums' }), key({ sampleCount: 24 }), key({ envelopeLength: 512 })];
  for (const v of variants) assert.notEqual(v, key(), `la clé doit distinguer : ${v}`);
  assert.equal(cache.get(variants[0]!), null, 'une autre partition repart de zéro');
  assert.ok(Number.isFinite(Number(key({ startBar: Number.NaN }).split('|')[3])), 'jamais NaN dans une clé');

  // Bornée : la plus ancienne entrée cède la place.
  const small = new WaveWindowCache(2);
  small.set('a', [1]);
  small.set('b', [2]);
  small.set('c', [3]);
  assert.equal(small.get('a'), null, 'LRU : la plus ancienne sort');
  assert.deepEqual(small.get('c'), [3]);
  assert.equal(small.stats().size, 2);
  assert.ok(ROLL_WAVE_CACHE_MAX >= 64, 'cache d’écran, borné quand même');
  // Nettoyage : les compteurs retombent à zéro.
  cache.clear();
  assert.deepEqual(cache.stats(), { hits: 0, misses: 0, size: 0 });
  // Câblage dans le rouleau : les DEUX surfaces (travées et couche vocale) partagent le cache.
  assert.ok(ROLL.includes('new WaveWindowCache()') && ROLL.includes('waveWindowKey('), 'cache câblé');
  assert.ok(ROLL.includes('const points = cached ?? waveCache.set(cacheKey, sampleReadoutWindow(readout, lane.source));'), 'couche vocale remémorée');
  assert.ok(ROLL.includes('const points = waveCache.get(cacheKey) ?? waveCache.set(cacheKey, sampleReadoutWindow(readout, env));'), 'travées remémorées');
});

test('ALC-429 — rouleau : gel du rendu pendant un geste, régime léger pendant la lecture', async () => {
  const { waveformSampleCount } = await import('$lib/utils/arrangementPhase');
  // Le régime léger divise la résolution par deux, sans changer la fenêtre.
  const full = waveformSampleCount(8, 900, 1000);
  const lite = waveformSampleCount(8, 900, 1000, true);
  assert.ok(lite < full && lite >= 2, `résolution allégée (${lite} < ${full})`);
  assert.equal(waveformSampleCount(8, 900, 1000, false), full, 'sans le drapeau, rien ne change');
  // Jamais plus de points que de bins couverts, même en léger.
  assert.ok(waveformSampleCount(8, 2400, 3, true) <= 6, 'borne par les bins conservée');
  // Gel : la couche rend sa dernière image pendant le geste, puis recalcule.
  assert.ok(ROLL.includes('let gestureFreeze = $state(false)'), 'état de gel');
  assert.ok(ROLL.includes('if (gestureFreeze && frozenPhraseLayer) return frozenPhraseLayer;'), 'dernière image rendue');
  assert.ok(ROLL.includes('frozenPhraseLayer = built;'), 'image mémorisée pour le prochain geste');
  assert.ok(ROLL.includes('function markWaveGesture('), 'geste marqué');
  assert.ok(ROLL.includes('markWaveGesture(); zoom =') || ROLL.includes('markWaveGesture(); zoom ='), 'le zoom marque le geste');
  assert.ok(ROLL.includes('markWaveGesture();\n    viewStart = rollWheelStart('), 'la molette marque le geste');
  // La lame dorée reste pilotée en transform, hors de la réactivité Svelte (boucle rAF).
  assert.ok(ROLL.includes('style="--playhead-x:{(playheadBar - 1) * pxPerBar}px"'), 'lame toujours en transform');
  // Régime exposé au DOM, décorations de transition figées, contenu musical intact.
  assert.ok(ROLL.includes("data-perf={perfLite ? 'lite' : 'full'}"), 'régime de rendu exposé');
  assert.ok(ROLL.includes('data-wave-gesture={gestureFreeze ?'), 'geste exposé');
  assert.ok(ROLL.includes(".vz-roll[data-perf='lite'] .phrase-sas"), 'rampes de transition figées en léger');
  assert.ok(ROLL.includes('const perfLite = $derived(mixerStore.arrangementScorePlaying === true)'), 'léger = lecture en cours');
  for (const keep of ['phrase-breath-layer', 'vocal-envelope-svg', 'phrase-transient', 'playhead-blade']) {
    assert.ok(ROLL.includes(keep), `couche essentielle conservée : ${keep}`);
  }
  // Plancher typographique de la feuille du rouleau (ALC-385) : aucune règle sous 11 px.
  assert.deepEqual((ROLL.match(/font-size: (8|9|10)px/g) ?? []).length, 0, 'plancher 11 px dans la feuille');
});

test('ALC-429 — attaques locales vs queue de réverbération : deux lectures, jamais une courbe inventée', async () => {
  const { phraseTransients, phrasePresence, PHRASE_TRANSIENT_FLOOR } = await import('$lib/utils/phraseBreath');
  // Attaque franche : silence, transitoire, puis retombée dream-pop qui s'éteint.
  const attack = [...Array.from({ length: 6 }, () => 0.02), 0.95, 0.5, ...Array.from({ length: 28 }, (_, i) => 0.06 / (i + 1))];
  const tr = phraseTransients(attack);
  assert.equal(tr.length, 1, 'une seule attaque détectée');
  assert.ok(tr[0]!.position < 0.3, 'elle tombe sur le DÉBUT de la fenêtre, pas au milieu');
  assert.equal(tr[0]!.strength, 1, 'elle porte la crête du bloc');
  // La queue, elle, ne produit AUCUNE attaque : elle est lisse.
  const smoothTail = Array.from({ length: 40 }, (_, i) => 0.4 * Math.exp(-i / 12));
  assert.deepEqual(phraseTransients(smoothTail), [], 'aucune attaque inventée sur une retombée lisse');
  assert.equal(phrasePresence(smoothTail)?.level, 'weak', 'et la zone reste un SOUFFLE');
  // Deux crêtes trop proches : un seul trait (la plus forte gagne), jamais deux pour une attaque.
  const double = [0.1, 0.9, 0.85, 0.8, 0.3, 0.1, 0.1, 0.1];
  assert.equal(phraseTransients(double).length, 1, 'une crête large ne se détecte pas deux fois');
  // Fenêtres dégénérées : rien plutôt qu'une valeur non finie.
  assert.deepEqual(phraseTransients([]), []);
  assert.deepEqual(phraseTransients([0, 0, 0]), [], 'aucun pic : aucun trait');
  assert.deepEqual(phraseTransients([Number.NaN, 1, Number.NaN]), []);
  assert.ok(PHRASE_TRANSIENT_FLOOR > 0.3 && PHRASE_TRANSIENT_FLOOR < 0.5);
  // Câblage : jamais sur une enveloppe de repli (`lane.proxy`), et sur les points DÉJÀ mesurés.
  assert.ok(ROLL.includes('if (laneMono) continue;'), 'aucune attaque sur une enveloppe de repli');
  assert.ok(ROLL.includes('const points = measured.get(`${zone.vocalDeck}:${zone.startBar}`);'), 'mêmes points que la couche');
  assert.ok(ROLL.includes('for (const tr of phraseTransients(points))'), 'loi partagée');
  // Les trois marques coexistent : rampe d'attaque, trait local, hachurage de queue.
  for (const cls of ['class="phrase-attack', 'class="phrase-transient', 'class="phrase-tail']) {
    assert.ok(ROLL.includes(cls), `marque présente : ${cls}`);
  }
  assert.ok(ROLL.includes('box-shadow: 0 0 6px rgba(16, 185, 129, 0.75)'), 'le trait local est le contraste dur');
});
