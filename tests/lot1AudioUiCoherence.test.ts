// ALC-368 — LOT 1 : cohérence stricte Audio ↔ Interface.
// 1) les VU-mètres sont ISOLÉS par platine (un analyseur par Player, alimenté par la sortie de SA
//    platine, branché AVANT le bus Glue maître) ;
// 2) le pitch affiché est réellement appliqué au playbackRate des QUATRE stems ;
// 3) la tête de lecture suit l'HORLOGE AUDIO (loi pure vérifiée sur un tempo de référence connu).
// Lancement : node --import ./tests/loader.mjs --test tests/lot1AudioUiCoherence.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = (p: string) =>
  readFileSync(fileURLToPath(new URL(`../src/lib/${p}`, import.meta.url)), 'utf8');

const PLAYER = src('audio/player.ts');
const MIXER = src('stores/mixer.svelte.ts');
const DECK_A = src('components/DeckA.svelte');
const DECK_B = src('components/DeckB.svelte');
const ROLL = src('components/ArrangementRoll.svelte');

test('ALC-368 §1.2 — chaque galvanomètre lit le signal de SA platine, jamais le mix global', async () => {
  const { readMeterSamples, METER_FLOOR_DB, dbFromAmplitude } = await import('$lib/utils/meterLevels');

  // (a) UN SEUL analyseur, champ d'instance : il en existe donc un par platine, pas un global.
  assert.equal((PLAYER.match(/createAnalyser\(\)/g) ?? []).length, 1, 'un analyseur par Player');
  assert.ok(PLAYER.includes('private analyser: AnalyserNode;'), 'analyseur d’instance, pas de module partagé');
  // (b) il est alimenté par la SORTIE de cette platine…
  // ALC-370 : la porte est la DERNIÈRE étape avant l'analyseur — l'isolation par platine est conservée,
  // et le galvanomètre lit bien le signal APRÈS la coupure (il retombe quand la platine est coupée).
  assert.ok(PLAYER.includes('this.outGain.connect(this.deckGate)') && PLAYER.includes('this.deckGate.connect(this.analyser)'), 'sortie de la platine → porte → analyseur');
  // ALC-370 : dry et wet rejoignent la PORTE (dernière étape), jamais l'analyseur en direct.
  assert.ok(PLAYER.includes('this.dryGain.connect(this.deckGate)') && PLAYER.includes('this.wetGain.connect(this.deckGate)'), 'rack FX de la platine → porte → analyseur');
  // …et le bus Glue MAÎTRE est branché APRÈS : le VU-mètre mesure la platine, pas le mix.
  assert.ok(PLAYER.includes('this.analyser.connect(masterGlueBus(this.ctx).input)'), 'bus maître en aval de l’analyseur');
  // (c) la mesure lit l'analyseur de l'instance, en flottant pleine résolution puis en repli octets.
  assert.ok(PLAYER.includes('this.analyser.getFloatTimeDomainData(this.floatBuf)'), 'mesure flottante sur l’analyseur de la platine');
  assert.ok(PLAYER.includes('this.analyser.getByteTimeDomainData(this.buf)'), 'repli octets sur le même analyseur');
  // (d) chaque vue pousse SA mesure sur SON identifiant — aucune inversion possible.
  assert.ok(DECK_A.includes("mixerStore.setLevels('A', rms, peak, clipped)"), 'DeckA alimente le niveau A');
  assert.ok(!DECK_A.includes("setLevels('B'"), 'DeckA ne touche jamais au niveau B');
  assert.ok(DECK_B.includes("mixerStore.setLevels('B', rms, peak, clipped)"), 'DeckB alimente le niveau B');
  assert.ok(!DECK_B.includes("setLevels('A'"), 'DeckB ne touche jamais au niveau A');
  assert.ok(MIXER.includes('peakDbA = $state(') && MIXER.includes('peakDbB = $state('), 'deux crêtes distinctes dans le store');
  // (e) lois pures de la mesure.
  assert.equal(readMeterSamples(new Float32Array(64)).peak, METER_FLOOR_DB, 'silence → plancher');
  const full = readMeterSamples(Float32Array.from({ length: 64 }, (_, i) => (i % 2 ? 1 : -1)));
  assert.equal(Math.round(full.peak), 0, 'pleine échelle = 0 dBFS');
  assert.equal(full.clipped, true, 'saturation signalée');
  assert.equal(dbFromAmplitude(0.5).toFixed(1), '-6.0', 'demi-amplitude = −6 dBFS');
});

test('ALC-368 §1.3 — le pitch est appliqué au playbackRate des quatre stems, buffer ET éléments', async () => {
  const { normalizePlaybackRate } = await import('$lib/utils/tempo');
  assert.ok(PLAYER.includes('const raw = 1 + pitchPercent / 100;'), 'pitch → ratio 1 + p/100');
  assert.ok(PLAYER.includes('const rate = normalizePlaybackRate(raw);'), 'garde-fou d’octave sur le ratio');
  assert.ok(PLAYER.includes('this.audio.playbackRate = rate;'), 'rate posé sur l’élément principal');
  // Les QUATRE stems, sous leurs deux formes : AudioBufferSourceNode et <audio> par stem.
  assert.ok(/for \(const s of this\.stemNodes\) \{\s*\n\s*s\.playbackRate\.setValueAtTime\(rate, t\);/.test(PLAYER), 'rate posé sur chaque nœud de stem');
  assert.ok(/for \(const name of STEM_NAMES\) \{[\s\S]*?el\.playbackRate = rate;/.test(PLAYER), 'rate posé sur chaque élément de stem');
  // Loi de référence : +5,37 % sur 91,3 BPM doit donner 96,2 BPM, sans dérive d'octave.
  const rate = normalizePlaybackRate(1 + 5.37 / 100);
  assert.equal(rate.toFixed(4), '1.0537', 'le ratio reste celui du pitch affiché');
  assert.equal((91.3 * rate).toFixed(1), '96.2', '91,3 BPM → 96,2 BPM au pitch +5,37 %');
  assert.ok(rate >= 0.75 && rate <= 1.35, 'bornes du garde-fou d’octave');
});

test('ALC-368 §1.3 — la tête de lecture suit l’horloge AUDIO (clic de référence à tempo connu)', async () => {
  const { arrangementBarSeconds } = await import('$lib/audio/stemMix');
  const { scoreBarAtPosition, scorePositionBar } = await import('$lib/utils/arrangementPhase');

  // Clic de référence : 120 BPM, 4 temps par mesure → 2,000 s exactement par mesure.
  const barSec: number = arrangementBarSeconds(120);
  assert.equal(barSec, 2, '120 BPM ⇒ 2 s par mesure');
  assert.equal(arrangementBarSeconds(96.2).toFixed(4), (4 * 60 / 96.2).toFixed(4), 'la loi suit le tempo réel');

  // Mesure sous la tête : 1 + floor(position / mesure), sans dérive sur 96 mesures (192 s).
  const bars = [0, 1.999, 2, 3.999, 4, 191.999].map((p) => scoreBarAtPosition(p, 0, barSec));
  assert.deepEqual(bars, [1, 1, 2, 2, 3, 96], 'la mesure avance exactement à chaque temps de mesure');
  for (const bar of [1, 2, 17, 96]) {
    const pos: number = (bar - 1) * barSec;
    assert.equal(scorePositionBar(pos, 0, barSec), bar, `M${bar} se relit à sa position`);
    assert.equal(scoreBarAtPosition(pos, 0, barSec), bar, `la mesure entière coïncide pour M${bar}`);
  }
  // Position FRACTIONNAIRE : à mi-mesure la tête est à 1,5, la mesure entière reste M1 — le compteur
  // et la tête dorée ne peuvent donc pas diverger.
  assert.equal(scorePositionBar(1, 0, barSec), 1.5, 'milieu de M1');
  assert.equal(scoreBarAtPosition(1, 0, barSec), 1, 'la mesure entière reste M1');
  // Le décalage du point d'entrée est respecté : M1 à 78 s ⇒ 78 + 2 = M2 à 80 s.
  assert.equal(scoreBarAtPosition(78, 78, barSec), 1, 'M1 tombe sur son point d’entrée');
  assert.equal(scoreBarAtPosition(80, 78, barSec), 2, 'M2 une mesure plus loin');

  // La boucle de rendu lit la position CONTINUE sur l'horloge audio et n'écrit qu'un style par trame.
  assert.ok(ROLL.includes('const pos = mixerStore.getPlayer(deckId)?.position;'), 'la boucle lit la position du lecteur (horloge audio)');
  assert.ok(ROLL.includes("el.style.setProperty('--roll-shift-direct', `${px}px`)"), 'une écriture de style par trame');
  // ALC-368 : la bande de lecture n'est plus un masque — `--p` est posé PERFORATION par perforation
  // (valeurs de la maquette), et seulement quand la valeur change.
  assert.ok(ROLL.includes("perf.style.setProperty('--p', `${next}%`)"), 'la part déjà lue est posée dans la même trame');
  assert.ok(ROLL.includes("if (perf.dataset.p !== next)"), 'seules les valeurs qui changent sont écrites');
});
