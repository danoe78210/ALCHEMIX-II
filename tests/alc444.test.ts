// ALC-444 : tête de lecture dans la séquence, fader de gain par voie (sur le MÊME chemin que le Rouleau
// et les platines) et accord de tempo d'une platine sur l'autre — le geste central de la seconde
// démonstration Audacity (« How To: Mix Songs and Create Music Mashups in Audacity », Tutorials with GS),
// où l'on assortit instrumental et acapella en changeant vitesse et BPM.
// Lancement : node --import ./tests/loader.mjs --test tests/alc444.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { arrangementBarSeconds } from '$lib/audio/stemMix';
import { STEM_GAIN_DB_MAX, STEM_GAIN_DB_MIN, stemGainDb, stemGainDbText, stemGainFromDb } from '$lib/utils/consoleDisplay';
import { computeEffectiveBpm } from '$lib/utils/tempo'; // ALC-444 : module PUR, sans runes

const lire = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const MODAL = lire('src/lib/components/SampleEditorModal.svelte');
const CONSOLE = lire('src/lib/stores/consoleState.svelte.ts');

test('ALC-444 — la tête de lecture suit la partition jouée, et DISPARAÎT à l’arrêt', () => {
  assert.match(
    MODAL,
    /const playheadBar = \$derived\.by<number \| null>\(\(\) => \{\s*const bar = mixerStore\.arrangementPlayheadBar \?\? mixerStore\.arrangementBarNow;/,
    'elle lit la même loi que le Rouleau (tête de partition, puis mesure courante)',
  );
  assert.match(
    MODAL,
    /if \(mixerStore\.mashupTransportState === 'stopped'\) return null;/,
    'à l’arrêt, aucune tête : une tête immobile ferait croire à une lecture en cours',
  );
  // ALC-462 : ce contrat encodait le DÉFAUT — le repli sur 0 donnait une durée de mesure nulle, donc
  // AUCUNE tête de lecture tant qu'aucune partition n'était appliquée (48 s de lecture sans repère dans
  // la capture du 21 déc.). Le repli passe au tempo MAÎTRE du montage, et la mesure vient d'une loi pure.
  assert.match(
    MODAL,
    /const bpmSonne = mixerStore\.effectiveBpmA > 0[\s\S]{0,240}?\(mixerStore\.activeArrangementScore\?\.masterBpm \?\? seqBpm\);/,
    'ALC-471 : la mesure se déduit du tempo qui SONNE (effectiveBpmA), le tempo MAÎTRE du montage restant le repli',
  );
  assert.match(
    MODAL,
    /return playheadBarFromElapsed\(positionAudio, arrangementBarSeconds\(bpmSonne\)\);/,
    'et le calcul passe par la loi pure `playheadBarFromElapsed`',
  );
  assert.ok(
    MODAL.includes('data-testid="sample-playhead"') && MODAL.includes('data-testid="sample-playhead-bar"'),
    'la tête et sa mesure sont repérables',
  );
  assert.ok(
    MODAL.includes('class="eplaylane"'),
    'et une ligne de tête traverse chaque piste (la tête ne s’arrête pas à la règle)',
  );
  assert.ok(
    MODAL.includes('background: #7fe3ff') && MODAL.includes('background: #ffe6b8'),
    'la tête (bleu froid) et la lame (blanc chaud) ont deux couleurs distinctes',
  );
});

test('ALC-444 — le gain d’une voie passe par la loi dB du dépôt, la même que le Rouleau', () => {
  assert.ok(
    MODAL.includes("import { consoleState } from '$lib/stores/consoleState.svelte';") &&
      MODAL.includes('consoleState.setStemGainDb(lane.deck, lane.stem,'),
    'le fader écrit par `consoleState.setStemGainDb` — le chemin unique de gain des registres',
  );
  assert.ok(
    MODAL.includes('min={STEM_GAIN_DB_MIN}') && MODAL.includes('max={STEM_GAIN_DB_MAX}'),
    'la course est bornée par les bornes du projet',
  );
  assert.ok(
    MODAL.includes('{stemGainDbText(consoleState.stemGainDb(lane.deck, lane.stem))}'),
    'et la valeur s’écrit avec LE formateur dB du projet (aucun second formateur)',
  );
  assert.match(
    CONSOLE,
    /setStemGainDb\(id: DeckId, stem: StemKey, db: number\): void \{[\s\S]{0,300}?mixerStore\.applyStemMutes\(id\);/,
    'côté store, le gain est posé par la seule voie autorisée (`applyStemMutes`)',
  );
  // Comportement de la loi (bornes et textes, virgule française et signe) :
  assert.equal(stemGainFromDb(0), 1, '0 dB = unité, aucun gain caché');
  assert.ok(Math.abs(stemGainDb(stemGainFromDb(-6)) + 6) < 0.001, '−6 dB se relit −6 dB');
  assert.equal(stemGainDbText(0), '+0,0 dB', 'zéro s’écrit signé, en français');
  assert.equal(stemGainDbText(-6), '−6,0 dB', 'et négatif avec le signe moins typographique');
  assert.equal(stemGainFromDb(-999), Math.pow(10, STEM_GAIN_DB_MIN / 20), 'une valeur hors bornes est RAMENÉE');
  assert.equal(stemGainFromDb(999), Math.pow(10, STEM_GAIN_DB_MAX / 20), 'des deux côtés');
});

test('ALC-444 — l’accord de tempo : la bonne vitesse, ou l’aveu qu’elle ne suffit pas', () => {
  assert.match(
    MODAL,
    /function matchTempo\(deck: SampleClipDeck\): void \{[\s\S]{0,600}?const raw = \(target \/ base - 1\) \* 100;/,
    'la vitesse nécessaire se déduit du rapport des tempi effectifs',
  );
  assert.match(
    MODAL,
    /const pct = Math\.max\(-TEMPO_MATCH_MAX_PCT, Math\.min\(TEMPO_MATCH_MAX_PCT, raw\)\);/,
    'elle est bornée par la marge d’accord',
  );
  assert.match(
    MODAL,
    /il manque \$\{\(Math\.abs\(raw\) - TEMPO_MATCH_MAX_PCT\)\.toFixed\(1\)\} % pour rejoindre/,
    'et quand la marge ne suffit pas, l’écart restant est DIT (jamais un accord silencieusement faux)',
  );
  assert.ok(
    MODAL.includes('mixerStore.setDeckPitch(deck, Number(pct.toFixed(2)))'),
    'l’accord passe par la vitesse de la platine (Key Lock conserve la hauteur)',
  );
  assert.ok(
    MODAL.includes("const base = Number(deckState(deck).baseBpm) || 0;"),
    'le tempo de base vient de la platine, le tempo visé de l’AUTRE platine',
  );
  // Loi du moteur, rejouée : vitesse et tempo effectif sont la même grandeur.
  assert.equal(computeEffectiveBpm(120, 0), 120, 'aucune vitesse = aucun changement');
  assert.equal(computeEffectiveBpm(120, 5), 126, '+5 % de vitesse = +5 % de tempo');
  assert.equal(computeEffectiveBpm(123, -1.2), 121.5, 'et le sens inverse aussi (121,5 BPM)');
  assert.equal(Math.round(computeEffectiveBpm(120, 16) * 10) / 10, 139.2, 'la marge haute est atteignable');
});

test('ALC-444 — la mesure de séquence reste la loi du projet', () => {
  assert.equal(arrangementBarSeconds(120), 2, '120 BPM : 4 temps de 0,5 s');
  assert.equal(arrangementBarSeconds(0), 2, 'un tempo inconnu retombe sur 2 s, jamais NaN');
});
