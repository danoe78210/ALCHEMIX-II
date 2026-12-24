// ALC-492 — Étape 3 : réserves d'ALC-491 closes, conseils explicables et pré-écoute.
//
// Trois volets, vérifiés ici :
//   1. RÉSERVE 1 (rendu multi-stems) : les chemins de stems sont lus depuis `DeckState.stems` — le
//      champ EXISTE déjà (IPC `separate_stems`), aucun champ redondant n'a été ajouté — et chaque
//      registre porte son propre repli explicite.
//   2. RÉSERVE 2 (geste slip) : décision tranchée et écrite — `Alt + clic` est CONSERVÉ.
//   3. ÉTAPE 3 : conseils de mixage justifiés (chiffres à l'appui), état du cache/moteurs stems sans
//      repli silencieux, et pré-écoute de raccord bornée.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc492Etape3.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mixAdvice, prelistenWindow, tempoRatio, type MixAdviceInput } from '$lib/utils/mixAdvice';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');
const COLONNE = lire('src/lib/components/WaveDeckColumn.svelte');
const STORE = lire('src/lib/stores/mixer.svelte.ts');
const CANVAS = lire('src/lib/components/WaveCanvas.svelte');

const neutre = (patch: Partial<MixAdviceInput> = {}): MixAdviceInput => ({
  bpmA: 122.4, bpmB: 122.4, keyA: '6A', keyB: '6A',
  vocalActivityA: 0.2, midCongestionA: 0.1, vocalActivityB: 0.2, midCongestionB: 0.1,
  stemsA: true, stemsB: true, voixAudibleA: true, voixAudibleB: false,
  ...patch,
});

test('ALC-492 — réserve 1 : les chemins de stems viennent du champ DÉJÀ exposé, par registre', () => {
  // Le champ existe : `DeckState.stems: StemPaths | null` (vocals / drums / bass / other).
  assert.ok(STORE.includes('stems: StemPaths | null;'), 'le store expose déjà les chemins de stems');
  assert.ok(STORE.includes('export interface DeckState'), 'sur une interface exportée');
  assert.ok(ATELIER.includes('function cheminStem('), 'l’atelier les lit par une fonction dédiée');
  assert.ok(ATELIER.includes("d.stems[registre] ?? null"), 'avec un repli null si le registre manque');
  assert.ok(ATELIER.includes("key: 'vocals'") && ATELIER.includes("key: 'drums'") && ATELIER.includes("key: 'bass'") && ATELIER.includes("key: 'other'"), 'les 4 registres sont couverts');
  assert.ok(ATELIER.includes('testid={`workshop-wave-${d}-${r.key}`}'), 'une bande par registre');
  // Zéro lecture disque dans le composant : tout passe par le cache partagé.
  assert.equal(/readAudioFileRaw|readAudioFileBytes|fetch\(/.test(CANVAS), false, 'aucune lecture directe dans le canvas');
  assert.ok(CANVAS.includes('loadStemWaves'), 'le cache partagé est la seule source');
  // Le repli explicite survit à l'absence d'un registre.
  assert.ok(CANVAS.includes('eflat'), 'la classe de repli existe');
  assert.ok(CANVAS.includes('Enveloppe indisponible'), 'et elle dit POURQUOI');
  assert.ok(CANVAS.includes("data-etat={etat}"), 'l’état est exposé');
});

test('ALC-492 — réserve 2 : le slip reste au CLIC, et c’est une décision écrite', () => {
  // DÉCISION : `Alt + clic` est conservé. Justification dans le code, pas seulement dans le rapport.
  assert.ok(ATELIER.includes('e.altKey ? glisserSource(bar) : clicBande(d, bar)'), 'Alt + clic = slip');
  assert.ok(ATELIER.includes('slipClip(sel, delta)'), 'et il appelle la loi bornée');
  assert.ok(ATELIER.includes('le clip ne bouge pas'), 'la sémantique du slip est dite à l’écran');
  // Aucun état de drag fragile : pas de pointeur capturé, pas d'écouteur global de mouvement.
  assert.equal(/setPointerCapture|onpointermove|addEventListener\('pointermove'/.test(ATELIER), false, 'aucun état de drag à maintenir');
  // La pile n'est pas touchée par ce choix.
  assert.ok(ATELIER.includes('createEditHistory'), 'la pile reste la seule autorité');
  assert.ok(ATELIER.includes("e.key === 'z'") && ATELIER.includes('e.shiftKey'), 'Ctrl+Z / Ctrl+Maj+Z intacts');
  assert.ok(ATELIER.includes("e.key === 'y'") && ATELIER.includes("e.key === 'd'"), 'Ctrl+Y et Ctrl+D intacts');
});

test('ALC-492 — conseils explicables : chaque suggestion porte sa mesure', () => {
  // Conflit vocal : priorité 1, et le POURQUOI nomme les deux voix.
  const conflit = mixAdvice(neutre({ voixAudibleB: true }));
  const c1 = conflit.find((c) => c.kind === 'conflit_vocal');
  assert.ok(c1, 'le conflit vocal est détecté');
  assert.equal(c1?.priorite, 1, 'et il passe en premier');
  assert.ok(c1?.pourquoi.includes('audibles'), 'le pourquoi nomme la cause');
  assert.ok(c1?.action.includes('MUET') || c1?.action.includes('−6 dB'), 'l’action est concrète et chiffrée');

  // Congestion médium : le seuil est chiffré dans le pourquoi.
  const congestion = mixAdvice(neutre({ midCongestionA: 0.62 }));
  const c2 = congestion.find((c) => c.kind === 'congestion_medium');
  assert.ok(c2, 'la congestion est détectée');
  assert.ok(c2?.pourquoi.includes('0.62'), 'le chiffre mesuré est cité');
  assert.ok(c2?.action.includes('1800 Hz') && c2?.action.includes('−3.5 dB'), 'l’action porte le ducking chiffré');

  // Écart de tempo : le rapport musical est reconnu, et l'action change selon qu'il existe ou non.
  const reglable = mixAdvice(neutre({ bpmA: 122.4, bpmB: 81.7 }));
  const c3 = reglable.find((c) => c.kind === 'ecart_tempo');
  assert.ok(c3?.titre.includes('3:2'), 'le rapport 3:2 est nommé');
  assert.ok(c3?.action.includes('ALIGNER'), 'et l’action propose l’alignement');
  // 122,4 contre 100 : aucun rapport simple ne les relie (1,224 n'est ni 5:4 ni 6:5).
  const fort = mixAdvice(neutre({ bpmA: 122.4, bpmB: 100 }));
  const c4 = fort.find((c) => c.kind === 'ecart_tempo');
  assert.ok(c4?.titre.includes('fort'), 'un écart sans rapport simple est dit « fort »');
  assert.equal(c4?.priorite, 1, 'et il passe en premier');

  // Harmonie : l'intervalle est compté en quintes.
  const harmonie = mixAdvice(neutre({ keyA: '6A', keyB: '10B' }));
  const c5 = harmonie.find((c) => c.kind === 'harmonie');
  assert.ok(c5?.pourquoi.includes('quintes'), 'l’écart est dit en quintes');

  // Stems absents : on dit ce qui devient impossible.
  const sansStems = mixAdvice(neutre({ stemsB: false }));
  const c6 = sansStems.find((c) => c.kind === 'stems_absents');
  assert.ok(c6?.pourquoi.includes('indisponibles'), 'la conséquence est dite');
  assert.ok(c6?.action.includes('EXTRAIRE STEMS'), 'et l’action est nommée');

  // Rien à signaler = liste vide, et c'est une réponse honnête.
  assert.deepEqual(mixAdvice(neutre()), [], 'aucun conseil inventé quand tout est cohérent');
  // L'ordre est par priorité croissante.
  const melange = mixAdvice(neutre({ voixAudibleB: true, midCongestionA: 0.7, keyA: '6A', keyB: '10B' }));
  assert.deepEqual(melange.map((c) => c.priorite), [...melange.map((c) => c.priorite)].sort(), 'les conseils sont ordonnés');
  // Le rapport de tempo est une loi à part, testable seule.
  assert.equal(tempoRatio(122.4, 81.7), '3:2');
  assert.equal(tempoRatio(120, 120), '1:1');
  assert.equal(tempoRatio(0, 120), null, 'un tempo nul ne produit pas de rapport');
});

test('ALC-492 — pré-écoute de raccord : 2 s avant / 2 s après, bornée au morceau', () => {
  const milieu = prelistenWindow(30, 120);
  assert.deepEqual(milieu, { from: 28, to: 32, duree: 4 });
  const debut = prelistenWindow(1, 120);
  assert.equal(debut.from, 0, 'jamais négatif');
  assert.equal(debut.to, 3);
  const fin = prelistenWindow(119.5, 120);
  assert.equal(fin.to, 120, 'jamais au-delà du morceau');
  assert.equal(prelistenWindow(0, 0).duree, 0, 'un morceau vide ne produit pas de fenêtre');
  // Une borne non finie est traitée comme 0 : la fenêtre part de 0 et couvre 2 s après.
  const nonFinie = prelistenWindow(Number.NaN, 120);
  assert.equal(nonFinie.from, 0, 'borne non finie → 0');
  assert.equal(nonFinie.duree, 2, 'et la fenêtre couvre les 2 s qui suivent');
  // L'atelier l'expose, bornée par la durée réelle du clip sélectionné.
  assert.ok(ATELIER.includes('prelistenWindow(borne, duree)'), 'la loi est appelée');
  assert.ok(ATELIER.includes('testid="workshop-prelisten"'), 'et la fenêtre est affichée');
  assert.ok(ATELIER.includes('2 s avant / 2 s après'), 'la règle est dite à l’écran');
});

test('ALC-492 — état du cache et des moteurs : aucune absence masquée', () => {
  assert.ok(ATELIER.includes('testid="workshop-engine-state"'), 'le bloc existe');
  assert.ok(ATELIER.includes('dk.stemsStatus'), 'l’état de séparation est lu');
  assert.ok(ATELIER.includes('dk.stems.modelVersion'), 'la version du modèle aussi');
  assert.ok(ATELIER.includes('dk.stems.processingTimeMs'), 'et le temps de traitement du cache');
  assert.ok(ATELIER.includes('vocalActivityRatio') && ATELIER.includes('midCongestionScore'), 'les ratios HTDemucs sont exposés');
  assert.ok(ATELIER.includes('getPlayer('), 'la vitesse réellement jouée est lue sur le moteur');
  // La latence n'est pas exposée par le moteur : on le DIT au lieu d'afficher 0.
  assert.ok(ATELIER.includes('testid="workshop-latency"'), 'la ligne de latence existe');
  assert.ok(ATELIER.includes('non exposée par le moteur'), 'et elle dit pourquoi elle est vide');
  assert.ok(ATELIER.includes('aucune valeur inventée'), 'aucun zéro de complaisance');
});

test('ALC-492 — tiroir PRÉCISION fermé par défaut, et ALC-485 lot 2 amorcé', () => {
  assert.ok(ATELIER.includes('let precision = $state(false)'), 'le tiroir est fermé au départ');
  assert.ok(ATELIER.includes('{#if precision}'), 'et il ne se monte que sur demande');
  assert.ok(ATELIER.includes('testid="workshop-precision"'), 'son bouton existe');
  assert.ok(ATELIER.includes('testid="workshop-advice-list"'), 'la liste des conseils est identifiée');
  assert.ok(ATELIER.includes('testid="workshop-advice-empty"'), 'et l’état vide aussi');
  // Lot 2 d'ALC-485 : la hauteur libre d'une platine vide porte un repère, plus un vide abandonné.
  assert.ok(COLONNE.includes('data-testid={`wave-deck-empty-${deck}`}'), 'le repère centré existe');
  assert.ok(COLONNE.includes('Platine {deck} vide'), 'et il dit quoi faire');
  // Invariants de la charte, et aucune échappatoire.
  for (const source of [ATELIER, COLONNE]) {
    assert.equal(source.includes('data-skeuo="off"'), false, 'aucune échappatoire data-skeuo');
    assert.equal(/transition:[^;]*box-shadow/.test(source), false, 'aucune ombre animée');
  }
  assert.ok(ATELIER.includes('tabular-nums') && ATELIER.includes('whitespace-nowrap'), 'invariants typographiques');
});
