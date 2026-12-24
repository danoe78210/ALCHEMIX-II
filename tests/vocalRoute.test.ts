// ALC-421 — Routage audio de `B.vocals` et stabilité de `Deck A` : lois pures du diagnostic de routage
// vocal, du filtre d'arrangement idempotent et des gardes de câblage du store / du lecteur.
// Lancement : node --import ./tests/loader.mjs --test tests/vocalRoute.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  arrangementCrossesVocalEntry,
  arrangementFilterChanged,
  arrangementSwitchNeedsRamp,
  normalizeArrangementFilter,
  vocalRouteDefect,
  vocalRouteTraceLine,
  VOCAL_ROUTE_AUDIBLE_GAIN,
  type VocalRouteActual,
  type VocalRouteIntent,
} from '$lib/utils/vocalRoute';
import { deckGateOpen } from '$lib/utils/deckGate';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const PLAYER = read('../src/lib/audio/player.ts');
const STORE = read('../src/lib/stores/mixer.svelte.ts');

const intent = (over: Partial<VocalRouteIntent> = {}): VocalRouteIntent => ({
  deck: 'B',
  blockAsksVocals: true,
  djVocalMuted: false,
  inArrangement: true,
  ...over,
});

const actual = (over: Partial<VocalRouteActual> = {}): VocalRouteActual => ({
  stemModeActive: true,
  mediaMuted: false,
  mediaPaused: false,
  stemGain: 1,
  dryGain: 1,
  wetGain: 0.25,
  deckGate: 1,
  currentTime: 12.5,
  ...over,
});

test('ALC-421 — la chaîne vocale est jugée sur l’état RÉEL, et le défaut est nommé exactement', () => {
  assert.equal(vocalRouteDefect(intent(), actual()), null, 'chaîne ouverte');
  assert.equal(vocalRouteDefect(intent(), actual({ stemModeActive: false })), 'stem-mode-inactive');
  assert.equal(vocalRouteDefect(intent(), null), 'stem-mode-inactive', 'aucun lecteur = aucune chaîne');
  assert.equal(vocalRouteDefect(intent(), actual({ mediaMuted: true })), 'media-muted');
  assert.equal(vocalRouteDefect(intent(), actual({ mediaPaused: true })), 'media-paused');
  assert.equal(vocalRouteDefect(intent(), actual({ stemGain: 0 })), 'gain-closed');
  assert.equal(vocalRouteDefect(intent(), actual({ stemGain: VOCAL_ROUTE_AUDIBLE_GAIN })), 'gain-closed');
  assert.equal(vocalRouteDefect(intent(), actual({ deckGate: 0 })), 'gate-closed');
  // Un silence VOULU n'est jamais un défaut : hors partition, repère sans voix, ou voix coupée par le DJ.
  assert.equal(vocalRouteDefect(intent({ inArrangement: false }), actual({ mediaMuted: true })), null);
  assert.equal(vocalRouteDefect(intent({ blockAsksVocals: false }), actual({ mediaMuted: true })), null);
  assert.equal(vocalRouteDefect(intent({ djVocalMuted: true }), actual({ mediaMuted: true })), null);
  // Le message reste lisible : un gain non mesurable (null) n'est pas jugé (mode mono / vocal only).
  assert.equal(vocalRouteDefect(intent(), actual({ stemGain: null, deckGate: null })), null);
});

test('ALC-421 — la trace [VOCAL-B-TRACE] porte les champs exigés du diagnostic', () => {
  const line = vocalRouteTraceLine({
    deck: 'B',
    cause: 'entree-bloc-vocal',
    bar: 35,
    intent: intent(),
    actual: actual({ mediaMuted: true, stemGain: 0 }),
    defect: 'media-muted',
  });
  assert.ok(line.startsWith('[VOCAL-B-TRACE] '), line);
  for (const needle of [
    'cause=entree-bloc-vocal',
    'deck=B',
    'bar=35',
    'stemModeActive=true',
    'elMuted=true',
    'currentTime=12.500',
    'stemGain.vocals=0.000',
    'dryGain=1.000',
    'wetGain=0.250',
    'deckGate=1.000',
    'defect=media-muted',
  ]) {
    assert.ok(line.includes(needle), `« ${needle} » manquant dans : ${line}`);
  }
  // Aucun secret ni identifiant de session ne peut transiter par cette ligne.
  assert.ok(!/api[_-]?key|token|Bearer/i.test(line), line);
  // Un lecteur absent ne fait pas planter la ligne.
  const empty = vocalRouteTraceLine({
    deck: 'B',
    cause: 'seek',
    bar: null,
    intent: intent(),
    actual: null,
    defect: 'stem-mode-inactive',
  });
  assert.ok(empty.includes('stemModeActive=null') && empty.includes('elMuted=null'));
});

test('ALC-421 — une entrée vocale ne rejoue jamais Deck A : pas de mute ni de coupure par ricochet', () => {
  // Le franchissement se lit sur la platine vocale seule.
  assert.equal(arrangementCrossesVocalEntry({ stemsA: ['drums', 'bass'], stemsB: [] }, { stemsA: ['drums', 'bass'], stemsB: ['vocals'] }), true);
  assert.equal(arrangementCrossesVocalEntry({ stemsA: [], stemsB: ['vocals'] }, { stemsA: [], stemsB: ['vocals'] }), false);
  assert.equal(arrangementCrossesVocalEntry(null, { stemsA: [], stemsB: [] }), false);

  // La porte de Deck A ne dépend QUE de son propre bloc et de ses propres mutes : l'entrée de B ne peut
  // pas la fermer (c'est la loi ALC-370, ici verrouillée comme invariante).
  const gateA = deckGateOpen({ inArrangement: true, blockStems: ['drums', 'bass', 'other'], mutes: { vocals: true, drums: false, bass: false, other: false } });
  assert.equal(gateA, true, 'Deck A garde son assiette quand B prend la voix');
  const gateB = deckGateOpen({ inArrangement: true, blockStems: ['vocals'], mutes: { vocals: false, drums: true, bass: true, other: true } });
  assert.equal(gateB, true, 'Deck B s’ouvre pour la voix');
  // Une platine dont le bloc est VIDE se ferme (comportement voulu), pas celle des deux repères.
  assert.equal(deckGateOpen({ inArrangement: true, blockStems: [], mutes: { vocals: true, drums: true, bass: true, other: true } }), false);

  // Une bascule de stems d'assiette est détectée (donc rampée), une répétition ne l'est pas.
  assert.equal(arrangementSwitchNeedsRamp(['drums', 'bass', 'other'], ['drums', 'bass']), true);
  assert.equal(arrangementSwitchNeedsRamp(['drums', 'bass'], ['drums', 'bass']), false);
  assert.equal(arrangementSwitchNeedsRamp(null, ['drums']), true, 'première application : toujours rampée');
});

test('ALC-421 — le filtre d’arrangement n’est plus réarmé à chaque repère (fin des ruptures de A)', () => {
  const lpf16 = normalizeArrangementFilter('lpf', 1400, 16);
  assert.deepEqual(lpf16, { kind: 'lpf', freqHz: 1400, rampBeats: 16 });
  // Bornes du lecteur : 80 Hz – 16 kHz, rampe 0 – 16 temps.
  assert.equal(normalizeArrangementFilter('lpf', 5, 99).freqHz, 80);
  assert.equal(normalizeArrangementFilter('lpf', 40000, -3).rampBeats, 0);
  assert.equal(normalizeArrangementFilter('none', Number.NaN, Number.NaN).freqHz, 1000);

  // La même cible réappliquée n'est PAS un changement : la rampe en vol peut aboutir.
  assert.equal(arrangementFilterChanged(lpf16, normalizeArrangementFilter('lpf', 1400, 16)), false);
  // Une vraie bascule l'est.
  assert.equal(arrangementFilterChanged(lpf16, normalizeArrangementFilter('lpf', 3200, 4)), true);
  assert.equal(arrangementFilterChanged(lpf16, normalizeArrangementFilter('none', 1000, 0)), true);
  assert.equal(arrangementFilterChanged(null, lpf16), true, 'première pose');
  // Une valeur légèrement différente mais ARRONDIE par les bornes reste identique.
  assert.equal(arrangementFilterChanged(lpf16, normalizeArrangementFilter('lpf', 1400, 16.2)), false);

  // Garde de câblage : le lecteur passe bien par la loi pure (une réécriture directe le ferait régresser).
  const def = PLAYER.indexOf('setArrangementFilter(kind:');
  assert.ok(def > 0, 'définition du filtre d’arrangement présente');
  const body = PLAYER.slice(def, def + 1600);
  assert.ok(
    body.includes('arrangementFilterChanged(this.arrFilterState, next)'),
    'la loi pure est appelée dans le corps de `setArrangementFilter`'
  );
  assert.ok(
    body.indexOf('arrangementFilterChanged(this.arrFilterState, next)') < body.indexOf('f.frequency.cancelScheduledValues(t)'),
    'le court-circuit précède tout réarmement de la rampe'
  );
  assert.ok(PLAYER.includes('arrFilterState'), 'la cible en vol est mémorisée');
});

test('ALC-421 — le recalage d’entrée vocale ROUVRE la voix après son fondu anti-clic', () => {
  // Cause racine : le fondu fermait la voix, le seek suivait, et rien ne rejouait la loi de gains —
  // le rouleau annonçait un bloc vocal que l'écoute n'entendait pas.
  const idx = STORE.indexOf('realignVocalEntryOnPhrase(id: DeckId)');
  assert.ok(idx > 0, 'méthode de recalage présente');
  const body = STORE.slice(idx, idx + 2600);
  const seekAt = body.indexOf('p.seek(target)');
  const reopenAt = body.indexOf('this.applyStemMutes(id, VOCAL_ENTRY_REALIGN.fadeMs)');
  assert.ok(seekAt > 0, 'le recalage saute bien la tête de lecture : ' + body.slice(0, 200));
  assert.ok(reopenAt > seekAt, 'la loi de gains est rejouée APRÈS le saut (la voix se rouvre)');
  assert.ok(body.includes('this.traceVocalRoute(id'), 'le franchissement est tracé');

  // L'entrée d'un bloc vocal trace puis répare (le recalage ne doit jamais laisser la voix muette).
  const entryIdx = STORE.indexOf("if (want.vocals === false && vocalWasMuted) {");
  assert.ok(entryIdx > 0, 'bloc d’entrée vocale présent');
  const entry = STORE.slice(entryIdx, entryIdx + 500);
  assert.ok(entry.includes("this.traceVocalRoute(id, 'entree-bloc-vocal')"), entry);
  assert.ok(entry.includes("this.repairVocalRoute(id, 'entree-bloc-vocal')"), entry);

  // La réparation lit le défaut réel, rejoue les gains et rouvre la porte, puis re-contrôle.
  const rep = STORE.indexOf('repairVocalRoute(id: DeckId, cause: string)');
  assert.ok(rep > 0, 'réparation présente');
  const repair = STORE.slice(rep, rep + 2400);
  assert.ok(repair.includes('this.applyStemMutes('), 'la loi de gains est rejouée');
  assert.ok(repair.includes('setDeckGate(true'), 'la porte de platine est rouverte');
  assert.ok(repair.includes('after = vocalRouteDefect('), 'le défaut résiduel est re-contrôlé');
  // Le diagnostic est non intrusif : un lecteur partiel ne peut pas interrompre la boucle de partition.
  assert.ok(
    STORE.includes("typeof p.fxBusGains === 'function'") && STORE.includes('diagnostic uniquement'),
    'le diagnostic absorbe toute erreur'
  );
});
