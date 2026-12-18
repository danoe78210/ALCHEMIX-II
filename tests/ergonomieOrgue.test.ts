// ALC-364 : ERGONOMIE DE L'ORGUE ET DES PLATINES — contrats de la passe de corrections. Chaque cas
// remplace un défaut relevé à l'écran (doublons de titres, « 100 % » trompeurs, deux tuiles de clé,
// écart harmonique illisible, partition opaque) par une règle vérifiable sur la source réelle.
// Lancement : node --import ./tests/loader.mjs --test tests/ergonomieOrgue.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { arrangementStateLine, cueFilterLabel, deckRoleLabel } from '$lib/utils/arrangementLiveState';
import { harmonicIntervalText } from '$lib/audio/harmony';
import { deckSyncGap, harmonyBadgeText, harmonyIndicatorText } from '$lib/utils/consoleDisplay';
import { UI_LABELS } from '$lib/utils/uiLabels';

const src = (rel: string) => readFileSync(fileURLToPath(new URL('../src/lib/' + rel, import.meta.url)), 'utf8');
const DECK_A = src('components/DeckA.svelte');
const DECK_B = src('components/DeckB.svelte');
const CROSS = src('components/CrossfaderBar.svelte');
const TELEMETRY = src('components/RhythmKeyTelemetry.svelte');
const ROLL = src('components/ArrangementRoll.svelte');
const MIXER = src('stores/mixer.svelte.ts');
const LABELS = src('utils/uiLabels.ts');

test('ALC-364 : UN SEUL titre par platine — le mot devise passe en infobulle', () => {
  // ALC-368 : un seul vocabulaire — « PLATINE A / PLATINE B » partout (plus de « DECK A », ni de
  // « canal primaire / secondaire »).
  assert.ok(MIXER.includes("channelTitle: 'PLATINE A'") && MIXER.includes("channelTitle: 'PLATINE B'"), 'titre fonctionnel unique par platine');
  assert.ok(MIXER.includes("channelSub: 'TAPE A • CANAL VERT ÉMERAUDE'") && MIXER.includes("channelSub: 'TAPE B • CANAL BLEU ÉLECTRIQUE'"), 'le mot devise est conservé (identité)');
  for (const [nom, src_deck] of [['A', DECK_A], ['B', DECK_B]] as const) {
    // Le titre n'est rendu qu'UNE fois, et le mot devise n'est rendu QUE comme infobulle.
    assert.equal((src_deck.match(/\{deck\.channelTitle\}/g) ?? []).length, 1, `titre de ${nom} rendu une seule fois`);
    assert.ok(src_deck.includes('title={deck.channelSub}'), `mot devise de ${nom} en infobulle`);
    assert.ok(!/>(\\s*)\{deck\.channelSub\}</.test(src_deck), `mot devise de ${nom} plus rendu comme second titre`);
  }
});

test('ALC-364 : la place libérée dit CE QUE FAIT LA PARTITION pour ce canal', () => {
  for (const src_deck of [DECK_A, DECK_B]) {
    assert.ok(src_deck.includes('data-testid="deck-partition-role"'), 'état de partition affiché par platine');
    assert.ok(src_deck.includes('resolveArrangementStateAtBar(score, bar)'), 'état LU par la loi du moteur, jamais deviné');
    assert.ok(src_deck.includes('mixerStore.arrangementBarNow'), 'lu sur la mesure courante du compteur');
    assert.ok(src_deck.includes('PARTITION : AUCUNE'), 'sans partition, le dire');
  }
});

test('ALC-364 : rôles lisibles et ligne d’état de la partition', () => {
  assert.equal(deckRoleLabel([]), 'COUPÉE PAR LA PARTITION');
  assert.equal(deckRoleLabel(['other']), 'SOCLE');
  assert.equal(deckRoleLabel(['vocals']), 'VOIX SEULE');
  assert.equal(deckRoleLabel(['vocals', 'other']), 'VOIX + SOCLE');
  assert.equal(deckRoleLabel(['drums', 'bass', 'other']), 'SOCLE COMPLET');
  assert.equal(deckRoleLabel(['drums']), 'RYTHME SEUL');
  assert.equal(cueFilterLabel({ type: 'none', freqHz: 900 }), null, 'un filtre neutre ne s’affiche pas');
  assert.equal(cueFilterLabel({ type: 'lpf', freqHz: 900 }), 'LPF 900');
  assert.equal(cueFilterLabel({ type: 'hpf', freqHz: 1200 }), 'HPF 1.2 k');
  const live = arrangementStateLine({ bar: 6, label: 'Vers 1 — entrée de la voix B', stemsA: ['other'], stemsB: ['vocals'], filterA: { type: 'lpf', freqHz: 900 }, duckState: 'ducking actif — la voix opposée chante' });
  assert.ok(live.startsWith('M6 · Vers 1 — entrée de la voix B · A socle · B voix seule · LPF 900 · ducking actif'), live);
  assert.equal(arrangementStateLine({ bar: null, label: null, stemsA: [], stemsB: [] }), 'Aucune partition active — générez-en une ou importez un JSON');
  const compact = arrangementStateLine({ bar: 6, label: 'Vers 1', stemsA: ['vocals', 'other'], stemsB: [], filterText: 'LPF 2000', compact: true });
  assert.equal(compact, 'A voix + socle · B coupée par la partition · LPF 2000', 'forme compacte : ni mesure ni libellé (déjà affichés ailleurs)');
  // ALC-369 : la puce compacte a disparu du bandeau — la phrase complète vit dans l’infobulle de la conduite.
  assert.ok(!ROLL.includes('data-testid="roll-partition-state"'), 'plus de puce compacte tronquée dans le bandeau');
  assert.ok(ROLL.includes('partitionState') && ROLL.includes('arrangementStateLine({ ...input, compact: true })'), 'phrase complète en infobulle, loi partagée conservée');
  assert.ok(MIXER.includes('get arrangementDuckState()'), 'le store expose l’état du ducking (l’interface peut l’expliquer)');
});

test('ALC-364 : la balance n’a plus deux « 100 % » contradictoires', () => {
  assert.ok(CROSS.includes('{UI_LABELS.mixBalance} · A {100 - value} / B {value}'), 'une seule valeur vivante, ordre A/B explicite');
  assert.ok(CROSS.includes('{UI_LABELS.mixBalanceEndA}') && CROSS.includes('{UI_LABELS.mixBalanceEndB}'), 'repères de côté nommés');
  assert.ok(!CROSS.includes('100 % · DECK A') && !CROSS.includes('100 % · DECK B'), 'plus de « 100 % » trompeur');
  // ALC-368 : les deux repères de côté parlent aussi de PLATINE, jamais de « DECK ».
  assert.equal(LABELS.includes("mixBalanceEndA: '◄ PLATINE A'"), true);
  assert.equal(LABELS.includes("mixBalanceEndB: 'PLATINE B ►'"), true);
});

test('ALC-364 : UNE seule tuile de clé, avec la note en clair', () => {
  // Une seule tuile de clé PAR ÉTAT (vide et chargé), et le terme technique n'apparaît plus comme libellé.
  assert.equal((TELEMETRY.match(/>\{UI_LABELS\.telemetryCellKey\}<\/span>/g) ?? []).length, 2, 'une tuile « CLÉ » par état');
  assert.equal((TELEMETRY.match(/>\{UI_LABELS\.telemetryCellCamelot\}<\/span>/g) ?? []).length, 0, 'plus de tuile « CLÉ CAMELOT » visible');
  assert.equal((TELEMETRY.match(/grid-cols-3/g) ?? []).length, 0, 'plus aucune rangée à trois tuiles de télémétrie');
  assert.equal((TELEMETRY.match(/grid-cols-2/g) ?? []).length, 2, 'deux tuiles par état, grille cohérente');
  assert.ok(TELEMETRY.includes('{deck.camelotKey}') && TELEMETRY.includes('{keyName}'), 'code Camelot en grand, note en clair dessous');
  assert.ok(TELEMETRY.includes('title={`${UI_LABELS.telemetryCellCamelot}'), 'vocabulaire complet conservé en infobulle');
});

test('ALC-364 : l’écart harmonique est dit en LANGAGE HUMAIN', () => {
  // 8A ↔ 1A : cinq pas de roue = UN DEMI-TON (La mineur contre Sol# mineur) — pas « cinq quintes ».
  assert.equal(harmonicIntervalText(5), 'un demi-ton');
  assert.equal(harmonicIntervalText(3), 'une tierce mineure');
  assert.equal(harmonicIntervalText(6), 'un triton');
  assert.equal(harmonicIntervalText(0), 'même hauteur');
  const g = deckSyncGap({ bpm: 96.2, key: '8A' }, { bpm: 91.3, key: '1A' });
  assert.equal(g.intervalShort, 'UN DEMI-TON', 'la forme courte écran porte la distance réelle');
  assert.equal(harmonyBadgeText(g), '8A ↔ 1A · UN DEMI-TON · ⚠');
  assert.ok(harmonyIndicatorText(g).includes('ÉCART DE 5 QUINTES (un demi-ton)'), 'la forme complète garde la convention de la roue ET la distance entendue');
  assert.ok(harmonyBadgeText(g).length < harmonyIndicatorText(g).length, 'la forme écran reste la plus courte');
  assert.ok(harmonyIndicatorText(deckSyncGap({ bpm: 0, key: '' }, { bpm: 0, key: '' })) === 'CLÉS INDISPONIBLES', 'aucun verdict fictif sans clés');
});
