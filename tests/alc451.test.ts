// ALC-451 (sous-tâches ALC-446 lots 5.2-5.4 et 6) — ÉCOUTER, DOSER, VALIDER, LIVRER : égalisation des
// niveaux depuis les RMS mesurés, garde anti-saturation, conformité de la partition compilée, versions du
// montage, fiche d'état et pré-vol d'export. Six lois pures, rejouées ici.
// Lancement : node --import ./tests/loader.mjs --test tests/alc451.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  findHeadroomOverruns,
  mashupStateSheet,
  montageVersionSummary,
  normalizeSampleClip,
  planLevelMatch,
  pushMontageVersion,
  sumLevelsDb,
  validateArrangementScore,
  wavPreflight,
  type LaneLevel,
  type MashupArrangementScore,
  type MontageVersion,
  type SampleClip,
} from '$lib/audio/stemMix';

const MODAL = readFileSync(fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)), 'utf8');
const STORE = readFileSync(fileURLToPath(new URL('../src/lib/stores/mixer.svelte.ts', import.meta.url)), 'utf8');

const clip = (over: Partial<SampleClip> = {}): SampleClip =>
  normalizeSampleClip({
    id: 'c1',
    deck: 'A',
    stem: 'vocals',
    label: 'V1',
    sourceStartBar: 1,
    durationBars: 4,
    targetStartBar: 1,
    muted: false,
    gain: 0,
    ...over,
  });

const niveau = (deck: 'A' | 'B', stem: 'vocals' | 'drums' | 'bass' | 'other', rmsDb: number): LaneLevel => ({ deck, stem, rmsDb });

const score = (timeline: MashupArrangementScore['timeline'], eq?: MashupArrangementScore['eq']): MashupArrangementScore => ({
  version: '1.0',
  title: 'essai',
  masterBpm: 120,
  timeline,
  ...(eq ? { eq } : {}),
});

test('ALC-451 — les décibels s’additionnent en PUISSANCE : deux voix à −6 dB ne font pas −12', () => {
  assert.equal(sumLevelsDb([-6]), -6, 'une seule voix : son niveau');
  assert.ok(Math.abs(sumLevelsDb([-6, -6]) - -2.99) < 0.02, 'deux voix égales : +3 dB — la loi physique, pas une moyenne');
  assert.ok(Math.abs(sumLevelsDb([-6, -6, -6]) - -1.23) < 0.02, 'trois voix : +4,8 dB');
  assert.equal(sumLevelsDb([]), Number.NEGATIVE_INFINITY, 'aucune voix : rien à sommer');
  assert.equal(sumLevelsDb([Number.NaN]), Number.NEGATIVE_INFINITY, 'une mesure manquante n’est pas un niveau');
});

test('ALC-451 — « ÉGALISER LES NIVEAUX » vise la MÉDIANE et borne ce qu’il fait en une passe', () => {
  const source = [
    clip({ id: 'a', deck: 'A', stem: 'vocals', gain: 0 }),
    clip({ id: 'b', deck: 'B', stem: 'vocals', gain: 0 }),
    clip({ id: 'c', deck: 'A', stem: 'drums', gain: 0 }),
  ];
  const niveaux = [niveau('A', 'vocals', -20), niveau('B', 'vocals', -14), niveau('A', 'drums', -8)];
  const plan = planLevelMatch(source, niveaux);
  assert.equal(plan.targetDb, -14, 'la cible est la médiane : une voix criarde ne tire pas tout le montage');
  // Une voie DÉJÀ à la cible ne figure pas dans les décalages : on ne rapporte que ce qui change.
  assert.deepEqual(
    plan.offsets.map((o) => [o.clipId, o.deltaDb]),
    [
      ['a', 6],
      ['c', -6],
    ],
    'chaque voie qui doit bouger rejoint la cible',
  );
  assert.deepEqual(
    plan.clips.map((c) => c.gain),
    [6, 0, -6],
    'et le dosage est bien écrit',
  );
  // Borné : en une passe, on ne renverse pas un montage.
  const borne = planLevelMatch(source, niveaux, { maxDeltaDb: 3 });
  assert.deepEqual(borne.clips.map((c) => c.gain), [3, 0, -3], 'le pas maximal est respecté');
  // La cible peut être imposée, et le plafond du modèle l’emporte sur la cible.
  const imposee = planLevelMatch([clip({ id: 'x', gain: 5 })], [niveau('A', 'vocals', -30)], { targetDb: 0, maxDeltaDb: 20 });
  assert.equal(imposee.clips[0].gain, 6, 'un clip déjà au plafond n’est pas poussé au-delà');
  assert.equal(imposee.offsets[0].deltaDb, 1, 'et le décalage ANNONCÉ est celui réellement appliqué');
  // Sans mesure, la loi refuse — un dosage sans RMS serait une invention.
  const sansMesure = planLevelMatch(source, []);
  assert.match(sansMesure.reason ?? '', /Aucun niveau mesuré/);
  assert.match(sansMesure.reason ?? '', /FORMES D’ONDE/, 'et elle dit quoi faire');
  assert.deepEqual(sansMesure.clips.map((c) => c.gain), [0, 0, 0], 'sans rien changer aux clips');
  // Une voie muette ne se dose pas.
  const muette = planLevelMatch([clip({ id: 'm', muted: true })], [niveau('A', 'vocals', -30)]);
  assert.equal(muette.clips[0].gain, 0, 'un clip muet reste au repos');
});

test('ALC-451 — la garde anti-saturation additionne là où PLUSIEURS voies sonnent ensemble', () => {
  const source = [
    clip({ id: 'a', deck: 'A', stem: 'vocals', targetStartBar: 1, durationBars: 4 }), // 1 → 5
    clip({ id: 'b', deck: 'B', stem: 'vocals', targetStartBar: 3, durationBars: 4 }), // 3 → 7 : chevauche 3 → 5
    clip({ id: 'c', deck: 'A', stem: 'drums', targetStartBar: 20, durationBars: 4 }),
  ];
  const niveaux = [niveau('A', 'vocals', -6), niveau('B', 'vocals', -6), niveau('A', 'drums', -10)];
  const strict = findHeadroomOverruns(source, niveaux, -5);
  assert.equal(strict.length, 1, 'un seul passage à problème');
  assert.deepEqual(
    { from: strict[0].fromBar, to: strict[0].toBar },
    { from: 3, to: 5 },
    'le passage cité est celui du chevauchement, avec ses bornes',
  );
  assert.ok(Math.abs(strict[0].sumDb - -2.99) < 0.02, 'et sa somme réelle (les voix s’additionnent en puissance)');
  assert.ok(Math.abs(strict[0].overDb - 2.01) < 0.02, 'ainsi que de combien on dépasse');
  assert.equal(findHeadroomOverruns(source, niveaux, 0).length, 0, 'avec de la marge, aucune alerte');
  // Au plafond EXACT, on ne dépasse pas : le seuil est une borne inclusive (on le vérifie sur la somme que
  // la loi calcule elle-même, pour ne pas dépendre du dernier chiffre après la virgule).
  const somme = sumLevelsDb([-6, -6]);
  assert.equal(findHeadroomOverruns(source, niveaux, somme).length, 0, 'au plafond exact, aucune alerte');
  assert.equal(findHeadroomOverruns(source, niveaux, somme - 0.5).length, 1, 'juste en dessous, l’alerte tombe');
  // Une voix seule ne sature pas, et une voie muette ne compte pas.
  assert.equal(findHeadroomOverruns([source[0]], niveaux, -5).length, 0, 'une seule voix ne peut pas saturer');
  const muette = [source[0], { ...source[1], muted: true }];
  assert.equal(findHeadroomOverruns(muette, niveaux, -5).length, 0, 'une voie muette ne compte pas dans la somme');
  // Le dosage écrit compte : baisser une voix fait disparaître l’alerte.
  const baisse = [source[0], normalizeSampleClip({ ...source[1], gain: -6 })];
  assert.equal(findHeadroomOverruns(baisse, niveaux, -5).length, 0, 'le dosage du montage est pris en compte');
});

test('ALC-451 — VALIDER LE MONTAGE : chaque manquement cite la mesure ET le correctif', () => {
  const doubleBasse = score([
    { bar: 1, deckA: ['drums', 'bass'], deckB: ['bass', 'vocals'] },
    { bar: 9, deckA: ['drums'], deckB: ['vocals'] },
  ]);
  const rapport = validateArrangementScore(doubleBasse);
  assert.equal(rapport.ok, false, 'un montage avec deux basses n’est pas conforme');
  const faute = rapport.findings.find((f) => f.rule === 'Double basse')!;
  assert.equal(faute.bar, 1, 'la mesure fautive est citée');
  assert.match(faute.detail, /basse est active sur A ET sur B/, 'et le fait est décrit');
  assert.match(faute.fix, /retirer « bass » d’une des deux platines/, 'et le correctif est donné');
  assert.ok(
    rapport.checks.some((c) => c.rule === 'Double basse' && !c.ok),
    'chaque contrôle rend aussi son verdict en une ligne',
  );
  // Les deux voix ensemble : c’est la règle « une seule voix principale à la fois ».
  const deuxVoix = validateArrangementScore(score([{ bar: 1, deckA: ['vocals'], deckB: ['vocals'] }]));
  assert.equal(deuxVoix.ok, false);
  assert.match(deuxVoix.findings.find((f) => f.rule === 'Voix principale')!.fix, /SILENCE sur la plage/, 'le correctif nomme le geste de l’éditeur');
  // Passe-haut sous B quand d’autres registres côtoient la voix.
  const sansHpf = validateArrangementScore(score([{ bar: 1, deckA: ['drums'], deckB: ['other', 'vocals'] }]));
  assert.equal(sansHpf.ok, false, 'sans passe-haut, la voix de B ne tient pas le dessus');
  const avecHpf = validateArrangementScore(score([{ bar: 1, deckA: ['drums'], deckB: ['other', 'vocals'], filterB: { type: 'hpf', freqHz: 280 } }]));
  assert.ok(avecHpf.checks.find((c) => c.rule === 'Passe-haut sous B')!.ok, 'à 280 Hz, la règle est tenue');
  const hpfFaible = validateArrangementScore(score([{ bar: 1, deckA: ['drums'], deckB: ['other', 'vocals'], filterB: { type: 'hpf', freqHz: 200 } }]));
  assert.equal(hpfFaible.ok, false, 'à 200 Hz, elle ne l’est pas');
  // Le ducking reste dans ses bornes.
  assert.equal(validateArrangementScore(score([{ bar: 1, deckA: [], deckB: [] }], { duckGainDb: -12 } as never)).ok, false, 'un ducking de −12 dB n’est pas un ducking');
  // Une platine qui entre DEUX fois est un AVERTISSEMENT, pas un échec : l’alternance est parfois voulue.
  const deuxEntrees = validateArrangementScore(
    score([
      { bar: 1, deckA: ['drums'], deckB: [] },
      { bar: 9, deckA: [], deckB: [] },
      { bar: 17, deckA: ['drums'], deckB: [] },
    ])
  );
  assert.ok(deuxEntrees.checks.find((c) => c.rule === 'Entrées de la platine A')!.warning, 'c’est un avertissement');
  assert.ok(deuxEntrees.findings.some((f) => f.rule === 'Entrées de la platine A' && f.bar === 17), 'et il pointe la seconde entrée');
  // Une partition vide ne « passe » pas : elle est vide.
  assert.equal(validateArrangementScore(score([])).ok, false, 'aucun repère = rien de conforme');
  assert.equal(validateArrangementScore(null).ok, false, 'et une partition absente non plus');
  // Et un montage propre passe : c’est la contrepartie de la sévérité.
  const propre = score([
    { bar: 1, deckA: ['drums', 'bass', 'vocals'], deckB: [] },
    { bar: 9, deckA: ['drums', 'bass'], deckB: ['vocals'] },
    { bar: 17, deckA: ['drums', 'bass'], deckB: ['other', 'vocals'], filterB: { type: 'hpf', freqHz: 280 } },
    { bar: 25, deckA: [], deckB: [] },
  ]);
  const verdict = validateArrangementScore(propre);
  assert.equal(verdict.ok, true, 'un montage propre est déclaré conforme');
  assert.equal(verdict.findings.length, 0, 'sans aucune constatation');
});

test('ALC-451 — les VERSIONS du montage : les trois dernières, jamais une de plus', () => {
  const version = (id: string, clips = 1): MontageVersion => ({
    id,
    savedAt: `2026-12-21T0${clips}:00:00.000Z`,
    title: `Montage ${id}`,
    clips: Array.from({ length: clips }, (_, i) => clip({ id: `${id}-${i}` })),
    sections: [],
  });
  let pile: MontageVersion[] = [];
  for (const id of ['v1', 'v2', 'v3', 'v4']) pile = pushMontageVersion(pile, version(id));
  assert.equal(pile.length, 3, 'trois versions conservées');
  assert.deepEqual(pile.map((v) => v.id), ['v4', 'v3', 'v2'], 'la plus récente en tête');
  // Réenregistrer la MÊME version la remonte sans la dupliquer.
  pile = pushMontageVersion(pile, { ...version('v2'), clips: version('v2', 3).clips });
  assert.deepEqual(pile.map((v) => v.id), ['v2', 'v4', 'v3'], 'un identifiant déjà présent n’est pas dupliqué');
  assert.equal(pile[0].clips.length, 3, 'et c’est le contenu le plus récent qui est gardé');
  // La borne est une loi, pas un hasard d’implémentation.
  assert.equal(pushMontageVersion([], version('x'), 1).length, 1, 'avec max = 1, une seule version');
  assert.match(montageVersionSummary(version('v9', 4)), /Montage v9 — 4 clips/, 'et le résumé se lit');
  assert.match(montageVersionSummary({ ...version('v9', 0), sections: [{ bar: 1, kind: 'intro' }] }), /1 repère/, 'les repères y figurent');
});

test('ALC-451 — la FICHE « ÉTAT DU MASHUP » répond à « est-il prêt ? »', () => {
  const source = [
    clip({ id: 'a1', deck: 'A', stem: 'vocals', targetStartBar: 1, durationBars: 8 }), // 1 → 9
    clip({ id: 'b1', deck: 'B', stem: 'vocals', targetStartBar: 9, durationBars: 8 }), // 9 → 17, juste après : une réponse
    clip({ id: 'a2', deck: 'A', stem: 'vocals', targetStartBar: 20, durationBars: 8 }), // 20 → 28 (trou)
    clip({ id: 'd', deck: 'A', stem: 'drums', targetStartBar: 1, durationBars: 28 }),
  ];
  const partition = score([
    { bar: 1, deckA: ['drums', 'vocals'], deckB: [] },
    { bar: 9, deckA: ['drums'], deckB: ['vocals'] },
    { bar: 17, deckA: ['drums'], deckB: [] },
    { bar: 28, deckA: [], deckB: [] },
  ]);
  const fiche = mashupStateSheet(source, partition, { masterBpm: 120, effBpmA: 124, effBpmB: 120, keyRelation: 'A 8B ↔ B 8B — même tonalité' });
  assert.equal(fiche.bars, 28, 'la durée se compte à la dernière fin de clip');
  assert.equal(fiche.durationSeconds, 56, 'et se convertit en secondes sur le tempo (2 s la mesure à 120 BPM)');
  assert.deepEqual(fiche.phrasesByDeck, { A: 2, B: 1 }, 'les phrases audibles par voix — les muettes ne comptent pas');
  assert.equal(fiche.callsAnswers, 1, 'un appel suivi de près par l’autre voix = une réponse');
  assert.equal(fiche.tempoDeltaPct, 3.33, 'l’écart de tempo effectif est dit');
  assert.equal(fiche.keyRelation, 'A 8B ↔ B 8B — même tonalité', 'et la relation de tonalité aussi');
  assert.equal(fiche.conformity.failures, 0, 'la conformité vient de la loi de validation');
  assert.equal(fiche.coveragePct, 100, 'la couverture se lit en DURÉE : ici tout le montage porte du son');
  // Sans partition ni tempo, la fiche reste honnête plutôt que de fabriquer des zéros flatteurs.
  const vide = mashupStateSheet([], null);
  assert.equal(vide.bars, 0, 'aucun clip : aucune mesure');
  assert.equal(vide.durationSeconds, 0, 'et aucune durée inventée');
  assert.equal(vide.conformity.ok, false, 'et un montage vide n’est pas conforme');
});

test('ALC-451 — le PRÉ-VOL d’export annonce durée, crête et nom, ou refuse en expliquant', () => {
  const source = [
    clip({ id: 'a', deck: 'A', stem: 'vocals', targetStartBar: 1, durationBars: 8 }),
    clip({ id: 'b', deck: 'B', stem: 'vocals', targetStartBar: 9, durationBars: 8 }),
  ];
  const niveaux = [niveau('A', 'vocals', -6), niveau('B', 'vocals', -6)];
  const bon = wavPreflight(source, niveaux, { filename: 'mashup_20261221_0100.wav', masterBpm: 120, stemsReady: { A: true, B: true } });
  assert.equal(bon.ok, true, 'les deux stems sont prêts : l’export peut être annoncé');
  assert.equal(bon.bars, 16, 'les mesures sont annoncées');
  assert.equal(bon.durationSeconds, 32, 'la durée aussi, avant écriture');
  assert.equal(bon.peakDb, -6, 'et le niveau crête mesuré');
  assert.match(bon.filename, /\.wav$/, 'avec un nom de fichier');
  assert.ok(bon.notes.some((n) => /deux voix sont mesurées/.test(n)), 'et l’avertissement sur les deux voix');
  // Un stem manquant REFUSE l’export, en disant quoi faire : un fichier partiel ne serait pas le montage.
  const manquant = wavPreflight(source, niveaux, { filename: 'x.wav', masterBpm: 120, stemsReady: { A: true, B: false } });
  assert.equal(manquant.ok, false, 'un stem manquant bloque');
  assert.match(manquant.reason ?? '', /Stems de la platine B non prêts/, 'on nomme le stem manquant');
  assert.match(manquant.reason ?? '', /FORMES D’ONDE/, 'et le geste qui le prépare');
  assert.match(manquant.reason ?? '', /n’est pas le montage/, 'avec la raison de fond : un fichier partiel ne serait pas le montage');
  // Sans tempo, la durée ne peut pas être annoncée — donc on ne promet rien.
  assert.match(wavPreflight(source, niveaux, { filename: 'x.wav', masterBpm: 0 }).reason ?? '', /Tempo inconnu/);
  // Sans clip, il n’y a rien à exporter.
  assert.match(wavPreflight([], [], { filename: 'x.wav', masterBpm: 120 }).reason ?? '', /Rien à exporter/);
  // Crête au-dessus de −1 dB : on le DIT, sans bloquer.
  const fort = wavPreflight(source, [niveau('A', 'vocals', -0.3), niveau('B', 'vocals', -6)], { filename: 'x.wav', masterBpm: 120 });
  assert.equal(fort.ok, true, 'une crête élevée n’empêche pas l’export');
  assert.ok(fort.notes.some((n) => /risque d’écrêter/.test(n)), 'mais elle est signalée');
  // Sans aucun niveau mesuré, on ne fabrique pas de crête.
  const sansNiveau = wavPreflight(source, [], { filename: 'x.wav', masterBpm: 120 });
  assert.equal(sansNiveau.peakDb, null, 'aucune crête inventée');
  assert.ok(sansNiveau.notes.some((n) => /mesurée après écriture/.test(n)), 'et on dit comment elle le sera');
});

// ══════════════════════════════════════════════════════════════════════════════════════════════════════
// LA VUE des lots 5.2-5.4 et 6 : les commandes existent, elles passent par les lois, elles sont annulables
// — et là où le produit ne peut pas encore tout faire, l'écran le DIT.
// ══════════════════════════════════════════════════════════════════════════════════════════════════════

test('ALC-451 — le doser se fait avec les MÊMES commandes que le mixage (crossfader et volumes de platine)', () => {
  assert.match(MODAL, /<CrossfaderBar value=\{mixerStore\.crossfader\} onChange=\{\(v\) => mixerStore\.setCrossfader\(v\)\} \/>/, 'le crossfader passe par la SEULE voie autorisée (setCrossfader)');
  assert.match(MODAL, /bind:value=\{mixerStore\.deckA\.volumeDb\}/, 'le volume de la platine A est un vrai réglage');
  assert.match(MODAL, /bind:value=\{mixerStore\.deckB\.volumeDb\}/, 'ainsi que celui de la platine B');
  assert.ok(MODAL.includes('data-testid="sample-volume-a"') && MODAL.includes('data-testid="sample-volume-b"'), 'et ils sont atteignables');
  // Les VU-mètres lisent le niveau MESURÉ du moteur, pas une estimation.
  assert.match(MODAL, /style="width:\{vuDb\(mixerStore\.rmsDbA\)\}%"/, 'le VU-mètre de A suit le RMS mesuré');
  assert.match(MODAL, /style="width:\{vuDb\(mixerStore\.rmsDbB\)\}%"/, 'et celui de B');
  assert.ok(MODAL.includes('data-testid="sample-vu-a"') && MODAL.includes('data-testid="sample-vu-b"'), 'les deux sont visibles');
  // Le RMS vient de la mesure du moteur, exposée par le store — jamais d'un zéro de complaisance.
  assert.match(STORE, /stemRmsForEdit\(deck: DeckId, stem: StemName, t0 = 0, t1 = 0\): number \| null \{/, 'le store expose la mesure par voie');
  assert.match(STORE, /return this\.getPlayer\(deck\)\?\.stemRms\(stem, t0, fin\) \?\? null;/, 'et cette mesure est celle du moteur');
  assert.match(MODAL, /const rms = mixerStore\.stemRmsForEdit\(deck, stem, 0, secondes\);/, 'l’éditeur la lit voie par voie');
  assert.match(MODAL, /levelsNote = manquants\.length \? `voies sans mesure/, 'et une voie sans mesure est DITE, pas comblée');
});

test('ALC-451 — ÉGALISER LES NIVEAUX passe par la loi, dépose un point de retour, et signale la saturation', () => {
  assert.ok(MODAL.includes('data-testid="sample-equalize"'), 'la commande existe');
  assert.match(MODAL, /const plan = planLevelMatch\(clips, mesures\);/, 'la loi décide, la vue applique');
  assert.match(MODAL, /snapshot\('égalisation des niveaux'\);/, 'et l’égalisation est annulable');
  assert.match(MODAL, /if \(!plan\.offsets\.length\) \{\s*notice = `Niveaux déjà alignés/, 'un montage déjà aligné le dit au lieu de ne rien faire');
  assert.match(MODAL, /const saturations = findHeadroomOverruns\(clips, mesures\);/, 'la garde anti-saturation est vérifiée après coup');
  assert.match(MODAL, /où la somme des voix dépasse le plafond \(M\$\{saturations\[0\]\.fromBar\}/, 'et elle nomme le passage en cause');
});

test('ALC-451 — VALIDER LE MONTAGE exécute les lois sur la partition compilée et rend un rapport lisible', () => {
  assert.ok(MODAL.includes('data-testid="sample-validate"'), 'la commande existe');
  assert.match(MODAL, /conformity = validateArrangementScore\(compiled\);/, 'c’est la partition COMPILÉE qu’on valide');
  assert.match(MODAL, /Montage CONFORME : \$\{conformity\.checks\.length\} lois vérifiées/, 'le verdict conforme compte les lois tenues');
  assert.match(MODAL, /d’abord « \$\{premier\.rule\} » à M\$\{premier\.bar\} : \$\{premier\.fix\}/, 'et le verdict non conforme cite la PREMIÈRE faute et son correctif');
  assert.ok(MODAL.includes('data-testid="sample-conformity-verdict"'), 'le rapport est affiché');
  assert.match(MODAL, /\{#each conformity\.findings as f \(f\.rule \+ f\.bar\)\}/, 'chaque constatation est listée');
  assert.match(MODAL, /<b>M\{f\.bar\}<\/b> · \{f\.rule\} : \{f\.detail\} <em>→ \{f\.fix\}<\/em>/, 'avec la mesure fautive ET le correctif');
  assert.match(MODAL, /class:warn=\{!check\.ok && check\.warning\}/, 'et les avertissements se distinguent des fautes');
});

test('ALC-451 — les VERSIONS du montage : trois au plus, chargées depuis le stockage, et le chargement est annulable', () => {
  assert.ok(MODAL.includes("const MONTAGE_VERSIONS_KEY = 'alchemix.montage.versions';"), 'une seule clé de stockage');
  assert.match(MODAL, /persistVersions\(pushMontageVersion\(versions, v, MONTAGE_VERSIONS_MAX\)\)/, 'la pile est bornée par la loi, puis écrite');
  assert.match(MODAL, /localStorage\.setItem\(MONTAGE_VERSIONS_KEY, JSON\.stringify\(next\)\)/, 'dans le stockage local');
  assert.match(MODAL, /snapshot\(`chargement de la version \$\{montageVersionSummary\(version\)\}`\);/, 'charger une version est annulable : on ne perd jamais l’état courant');
  assert.match(MODAL, /clips = version\.clips\.map\(\(c\) => normalizeSampleClip\(c\)\);/, 'les clips reviennent par la normalisation, comme toute écriture');
  assert.match(MODAL, /sections = version\.sections\.map\(\(s\) => \(\{ \.\.\.s \}\)\);/, 'les repères aussi — une version, c’est le montage ENTIER');
  assert.match(MODAL, /sequenceBarsFromClips\(\);/, 'et l’axe se rallonge pour couvrir ce qui revient');
  assert.match(MODAL, /catch \{\s*versions = \[\];\s*\}/, 'un stockage illisible ne casse pas l’éditeur');
  assert.ok(MODAL.includes('data-testid="sample-save-version"'), 'ENREGISTRER est atteignable');
  assert.ok(MODAL.includes('data-testid={`sample-version-${v.id}`}'), 'et chaque version est rechargeable d’un clic');
});

test('ALC-451 — la FICHE D’ÉTAT montre les sept lectures, et la conformité vient de la loi', () => {
  assert.ok(MODAL.includes('data-testid="sample-sheet"') && MODAL.includes('data-testid="sample-sheet-body"'), 'la fiche existe et s’affiche');
  assert.match(MODAL, /stateSheet = mashupStateSheet\(clips, compiled, \{/, 'elle est calculée par la loi, sur la partition compilée');
  assert.match(MODAL, /keyRelation: camelotRelationText,/, 'avec la relation de tonalité que le tableau d’alignement calcule déjà');
  for (const lecture of ['Durée', 'Couverture', 'Phrases', 'Appels-réponses', 'Écart de tempo', 'Tonalité', 'Conformité']) {
    assert.ok(MODAL.includes(`>${lecture} `) || MODAL.includes(`>${lecture}<`), `lecture présente : ${lecture}`);
  }
  assert.match(MODAL, /stateSheet\.conformity\.ok \? 'conforme' : `\$\{stateSheet\.conformity\.failures\} manquement\(s\)`/, 'et la conformité affichée vient du rapport');
});

test('ALC-451 — l’EXPORT s’annonce et REFUSE en expliquant — et l’écran dit qu’il n’écrit pas encore le fichier', () => {
  assert.ok(MODAL.includes('data-testid="sample-export"'), 'la commande de pré-vol existe');
  assert.match(MODAL, /const verdict = wavPreflight\(clips, mesures, \{/, 'elle passe par la loi de pré-vol');
  assert.match(MODAL, /exportPreflight = verdict;/, 'et le verdict est publié pour la fiche');
  assert.match(MODAL, /filename: mashupWavFilename\(new Date\(\)\),/, 'avec un nom de fichier horodaté (loi partagée)');
  assert.match(MODAL, /stemsReady: \{ A: deckState\('A'\)\.stemsStatus === 'ready', B: deckState\('B'\)\.stemsStatus === 'ready' \}/, 'et l’état réel des stems');
  assert.match(MODAL, /notice = verdict\.reason \?\? 'Export impossible\.';/, 'un refus est dit, jamais silencieux');
  assert.match(MODAL, /crête estimée \$\{v\.peakDb\} dBFS/, 'sinon le pré-vol annonce durée, nom et crête estimée');
  // ALC-452 : le fichier EST écrit désormais — mais depuis la PARTITION, et la limite est DITE à l'écran.
  assert.match(MODAL, /Le fichier est rendu HORS-LIGNE à partir de la PARTITION \(registres actifs par repère, dosages, filtres, tempo\)\./, 'l’écran dit d’où vient le fichier');
  assert.match(MODAL, /Les traitements d’écoute du moteur \(réverbération de colle, Vocal Pocket, ducking d’écoute\) ne sont pas rejoués/, 'et ce qui n’est PAS rejoué');
  assert.match(MODAL, /le fichier est le montage tel que la partition le décrit, pas une capture de la lecture\./, 'sans ambiguïté — un bouton ne promet pas ce qu’il ne fait pas');
  assert.ok(MODAL.includes('data-testid="sample-export-note"'), 'la note est visible dans la fiche');
});
