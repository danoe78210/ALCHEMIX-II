// ALC-499 — Blocages d'exploitation de l'atelier Wave Studio (duo 107,3 ↔ 96,2).
//
// Ticket découpé en 3 étapes séquentielles. Ce fichier porte les contrats de l'ÉTAPE 1 :
// la Platine A sans stems doit rester exploitable à l'écran.
//
// Constate : avec `stems === null`, les quatre bandes de registre montraient quatre lignes plates,
// presque invisibles, face aux courbes de la Platine B — l'atelier paraissait vide ou en panne.
//
// Lancement : node --import ./tests/loader.mjs --test tests/alc499Atelier.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { phrasesDeMesures, amorceMontage } from '$lib/utils/clipEdit';
import { compileClipsToArrangementScore } from '$lib/audio/stemMix';
import { clipWindowsFromScore, buildDiagnosticObject, type DiagnosticDeck } from '$lib/utils/diagnostic';
import { measureLabel } from '$lib/utils/editorPlaylist';

const lire = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');

const ATELIER = lire('src/lib/components/WaveStudioWorkshop.svelte');

// ── ÉTAPE 1 ────────────────────────────────────────────────────────────────────────────────────

test('ALC-499-1 — une seule bande « FICHIER ENTIER » remplace les quatre lignes plates', () => {
  assert.ok(ATELIER.includes('data-testid={`workshop-waves-full-${d}`}'), 'la bande de repli existe');
  assert.ok(ATELIER.includes('FICHIER ENTIER (stems non extraits)'), 'et porte son étiquette explicite');
  assert.ok(ATELIER.includes('workshop-wave-full-'), 'la zone de dessin est identifiable');
  // Elle n'apparaît QUE sur absence RÉELLE (ALC-500 : la loi `etatStemsDe` tranche).
  assert.ok(ATELIER.includes("{#if etatStemsDe(deckDe(d)) === 'absent' || etatStemsDe(deckDe(d)) === 'erreur'}"), 'conditionnée à l’absence réelle');
  // Le cas « pas de peaks » ne fabrique rien : il le dit.
  assert.ok(ATELIER.includes('peaks indisponibles — aucun affichage inventé'), 'aucun affichage inventé');
});

test('ALC-499-1 — la bande est dessinée sur les peaks RÉELS du deck', () => {
  assert.ok(ATELIER.includes('function peaksEntier('), 'un échantillonneur dédié');
  assert.ok(ATELIER.includes('.waveformPeaks ?? []'), 'il lit les peaks du morceau');
  assert.ok(ATELIER.includes('const BANDES_ENTIER = 96;'), '96 barres, constante nommée');
  // Échantillonnage par MAXIMUM : une barre ne peut pas mentir sur un pic.
  assert.ok(ATELIER.includes('if (v > max) max = v;'), 'le maximum de la fenêtre');
  assert.ok(ATELIER.includes('Math.max(4, Math.min(100, Math.round(max * 100)))'), 'borné à 4..100 %');
  assert.ok(ATELIER.includes('style="height:{h}%;background:'), 'la hauteur est portée par le pourcentage');
});

test('ALC-499-1 — l’action d’extraction affiche son libellé court', () => {
  assert.ok(ATELIER.includes('>EXTRAIRE STEMS</VzKey>'), 'le texte est sur la touche');
  assert.ok(ATELIER.includes('icon="content_cut"'), 'l’icône reste');
  // Toujours aucun déclenchement automatique.
  const occurrences = ATELIER.split('extractDeckStems').length - 1;
  assert.equal(occurrences, 3, 'trois handlers (bouton + menu ASSISTANTS), aucun appel automatique');
  assert.equal(ATELIER.includes('extractStemsOnnx'), false, 'pas d’extraction ONNX dans l’atelier');
});

// ── ÉTAPE 2 ────────────────────────────────────────────────────────────────────────────────────

test('ALC-499-2 — la loi des phrases : groupes de 4 mesures, alignés sur les multiples de 4', () => {
  const ph = phrasesDeMesures(1, 16, 166);
  assert.equal(ph.length, 4, '16 mesures → 4 phrases');
  assert.deepEqual(ph.map((p) => p.start), [1, 5, 9, 13], 'M1, M5, M9, M13');
  assert.deepEqual(ph.map((p) => p.bars.length), [4, 4, 4, 4], 'quatre mesures par phrase');
  assert.equal(ph.flatMap((p) => p.bars).join(','), Array.from({ length: 16 }, (_, i) => i + 1).join(','));
  // Une fenêtre non alignée : la première phrase est PARTIELLE, les suivantes pleines.
  const ph2 = phrasesDeMesures(3, 10, 166);
  assert.deepEqual(ph2.map((p) => p.start), [3, 5, 9], 'M3 (partielle), M5, M9');
  assert.deepEqual(ph2.map((p) => p.bars.length), [2, 4, 4]);
  // La fenêtre ne dépasse JAMAIS la portée totale.
  const ph3 = phrasesDeMesures(160, 32, 166);
  assert.equal(ph3.flatMap((p) => p.bars).at(-1), 166, 'on s’arrête à la portée');
  // 160 est aligné (160 = 4×40) : M160 seule (pleine jusqu'à 164 ? non — la phrase M160 court
  // jusqu'à M164), puis M165–M166 en queue.
  assert.deepEqual(ph3.at(-1)!.bars, [165, 166], 'dernière phrase partielle : M165–M166');
  // Fenêtre vide ou portée nulle : aucune rangée fantôme.
  assert.deepEqual(phrasesDeMesures(1, 0, 166), [], 'fenêtre vide → rien');
  assert.deepEqual(phrasesDeMesures(1, 32, 0), [], 'portée nulle → rien');
});

test('ALC-499-2 — la chronologie porte sa règle de mesures et ses phrases', () => {
  assert.ok(ATELIER.includes('data-testid={`workshop-timeline-${d}`}'), 'la chronologie est identifiée');
  assert.ok(ATELIER.includes('data-testid={`workshop-phrases-${d}`}'), 'les phrases aussi');
  assert.ok(ATELIER.includes('{@const ph') || ATELIER.includes('phrasesDeMesures(debut, fenetre, portee)'), 'elle consomme la loi');
  // Le repère : en tabular-nums, jamais un chiffre qui danse.
  // ALC-517 : un repère toutes les 8 mesures (M1, M9, M17, M25…), pas un par phrase.
  assert.ok(ATELIER.includes('data-testid={`workshop-ruler-${d}-${ph.start}`}'), 'un repère par phrase qui en contient un');
  assert.ok(ATELIER.includes('>M{repere}</span>'), 'le repère s’écrit M<n>');
  assert.ok(ATELIER.includes('ph.bars.find((b) => (b - 1) % 8 === 0)'), 'espacé de 8 en 8');
  assert.ok(ATELIER.includes('tabular-nums text-[#9b8f80] whitespace-nowrap leading-none'), 'chiffres tabulaires, jamais coupés');
  // Respiration nette entre phrases + plancher de largeur.
  assert.ok(ATELIER.includes('style="flex:{ph.bars.length} 1 0;min-width:{ph.bars.length * 18}px"'), 'une phrase = un bloc, avec un plancher');
  assert.ok(ATELIER.includes('class="flex items-start gap-1 min-w-0"'), 'espacement net entre phrases');
  // L'infobulle dit la mesure ET son état.
  // ALC-518 : plus d'infobulle NATIVE sur la case — un tooltip flottant masquait le centre entre A et B.
  // L'inspection est dans la barre (`workshop-inspect`) et le nom accessible reste sur la case.
  assert.equal(ATELIER.includes('title={`M${bar} · '), false, 'aucun tooltip flottant sur les cases');
  assert.ok(ATELIER.includes('aria-label={clipDe(d, bar) ? `${clipDe(d, bar)?.label} mesure ${bar}'), 'nom accessible conservé');
  // ALC-518 : l'état est nommé dans l'INSPECTION de la barre, plus dans un title de case.
  assert.ok(ATELIER.includes("${c.muted ? 'muet' : 'actif'}"), 'état actif nommé dans l’inspection');
  // ALC-518 : même chose pour le muet — nommé dans l'inspection, et matérialisé par une atténuation.
  assert.ok(ATELIER.includes('data-segment="muet"'), 'état muet nommé et matérialisé');
  assert.ok(ATELIER.includes('· silence`'), 'et le silence est dit dans l’inspection');
});

test('ALC-499-2 — la fenêtre affichée reste cohérente avec la portée totale', () => {
  // La règle affichée vient de `debut` / `fenetre` / `portee` — les mêmes qui bornent la boucle.
  assert.ok(ATELIER.includes('const portee = $derived(montageBars(clips));'), 'portée issue du montage');
  assert.ok(ATELIER.includes('let debut = $state(1);') && ATELIER.includes('let fenetre = $state(FENETRE_DEFAUT);'), 'fenêtre bornée');
  assert.ok(ATELIER.includes('{clips.length} clips · {portee} mesures'), 'le compteur dit la portée totale');
  assert.ok(ATELIER.includes('data-testid={`workshop-zoom-all`') || ATELIER.includes('testid="workshop-zoom-all"'), 'le retour à la vue complète existe');
});

// ── ÉTAPE 3 ────────────────────────────────────────────────────────────────────────────────────

/** Le duo signalé : Platine A à 107,3 BPM sans stems prêts, Platine B à 96,2 BPM avec stems. */
const DUO = {
  masterBpm: 107.3,
  a: { deck: 'A' as const, durationSeconds: 240, bpm: 107.3, label: 'Titre A' },
  b: { deck: 'B' as const, durationSeconds: 240, bpm: 96.2, label: 'Titre B',
       registres: ['vocals', 'drums', 'bass', 'other'] as const },
};

test('ALC-499-3 — amorcer puis APPLIQUER sur le duo 107,3 ↔ 96,2 : partitionState « appliquée »', () => {
  const trame = amorceMontage([DUO.a, DUO.b]);
  assert.equal(trame.length, 8, 'A : 4 registres (sans stems, repli) + B : 4 stems réels');
  const score = compileClipsToArrangementScore(trame, { masterBpm: DUO.masterBpm });
  const fenetres = clipWindowsFromScore(score);

  // APPLIQUER → le relevé que produit { } : les MÊMES fenêtres que l'éditeur.
  const payload = buildDiagnosticObject({
    masterBpm: DUO.masterBpm,
    partitionMasterBpm: score.masterBpm ?? null,
    effectiveBpmA: 107.3,
    effectiveBpmB: 96.2,
    ratioLabel: '—',
    transport: 'stopped',
    counter: { bar: 1, measure: measureLabel(1), elapsedSeconds: 0 },
    clipWindows: fenetres,
    decks: {
      A: { baseBpm: 107.3, pitchPercent: 0, rate: 1, stemsRate: undefined } as DiagnosticDeck,
      B: { baseBpm: 96.2, pitchPercent: 0, rate: 1, stemsRate: 1 } as DiagnosticDeck,
    },
  });

  assert.equal(payload.partitionState, 'appliquée', 'la partition est dite appliquée');
  assert.equal(payload.bpm.partition, 107.3, 'et porte le tempo maître du plateau');
  assert.ok(payload.clipWindows.actives > 0, 'clipWindows.actives > 0');
  assert.equal(payload.clipWindows.actives, 8, 'les huit clips de la trame sonnent');
  assert.equal(payload.clipWindows.muettes, 0, 'aucun muet dans une trame amorcée');
  assert.equal(payload.clipWindows.detail.length, 8, 'le détail nomme chaque fenêtre');
});

test('ALC-499-3 — après STOP-ZÉRO : M01.1, driftPct = { A: 0, B: 0 }', () => {
  const fenetres = clipWindowsFromScore(compileClipsToArrangementScore(amorceMontage([DUO.a, DUO.b]), { masterBpm: 107.3 }));
  const payload = buildDiagnosticObject({
    masterBpm: 107.3,
    partitionMasterBpm: 107.3,
    effectiveBpmA: 107.3,
    effectiveBpmB: 96.2,
    ratioLabel: '—',
    transport: 'stopped',
    counter: { bar: 1, measure: measureLabel(1), elapsedSeconds: 0 },
    clipWindows: fenetres,
    decks: {
      // stemsRate: null sur A (stems absents) — le champ est un nombre ou undefined, le relevé le
      // rend en null sans mentir ; B joue ses stems à taux 1.
      A: { baseBpm: 107.3, pitchPercent: 0, rate: 1 } as DiagnosticDeck,
      B: { baseBpm: 96.2, pitchPercent: 0, rate: 1, stemsRate: 1 } as DiagnosticDeck,
    },
  });
  assert.equal(payload.counter.measure, 'M01.1', 'STOP-ZÉRO ramène à M01.1');
  assert.equal(payload.counter.bar, 1, 'la mesure 1');
  assert.equal(payload.counter.transport, 'stopped', 'le transport est à l’arrêt');
  assert.deepEqual(payload.driftPct, { A: 0, B: 0 }, 'aucune dérive : ce qui est déclaré est ce qui sonne');
  assert.equal(payload.decks!.A.stemsRate, null, 'stemsRate absent sur A → null, pas un zéro complaisant');
  assert.equal(payload.decks!.B.stemsRate, 1, 'stemsRate 1 sur B');
  assert.equal(payload.decks!.A.heardBpm, 107.3, 'tempo entendu sur A');
  assert.equal(payload.decks!.B.heardBpm, 96.2, 'tempo entendu sur B');
});

test('ALC-499-3 — sans montage, le relevé ne ment pas (état « aucune »)', () => {
  const vide = buildDiagnosticObject({
    masterBpm: 107.3, partitionMasterBpm: null, effectiveBpmA: 107.3, effectiveBpmB: 96.2,
    ratioLabel: '—', transport: 'stopped',
    counter: { bar: 1, measure: measureLabel(1), elapsedSeconds: 0 },
    clipWindows: clipWindowsFromScore(null),
  });
  assert.equal(vide.partitionState, 'aucune', 'l’état est dit');
  assert.equal(vide.bpm.partition, null, 'la valeur reste nulle, honnêtement');
  assert.equal(vide.clipWindows.actives, 0, 'aucune fenêtre');
});

test('ALC-499-3 — l’atelier publie le montage par le même chemin que la vue', () => {
  assert.ok(ATELIER.includes('compileClipsToArrangementScore(clips, { masterBpm: bpm > 0 ? bpm : 120 })'), 'APPLIQUER compile');
  assert.ok(ATELIER.includes('serializeArrangementScore(score)'), 'sérialise');
  assert.ok(ATELIER.includes('importArrangementScoreText('), 'et écrit la partition dans le moteur');
  // Le seul `partitionState` du fichier est dans un commentaire d'en-tête : l'atelier ne fabrique
  // aucun état de partition, c'est le relevé (`diagnostic.ts`) qui le calcule.
  assert.equal(ATELIER.split('partitionState').length - 1, 1, 'une seule mention — le commentaire d’en-tête');
});
