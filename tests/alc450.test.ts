// ALC-450 (sous-tâches ALC-446 LOT 3) — ALIGNEMENT FIN ET REPÈRES : l'aimant étendu aux bords des autres
// clips, les repères de SECTION nommés (écrits dans les libellés de `timeline`), et le calage d'une entrée
// vocale sur la mesure. Trois lois pures + un compilateur qui porte les sections.
// Lancement : node --import ./tests/loader.mjs --test tests/alc450.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  compileClipsToArrangementScore,
  normalizeSampleClip,
  planEntryAlignment,
  sampleClipAnchors,
  snapBarToAnchors,
  sectionsToTimelineLabels,
  sectionLabelFor,
  type SampleClip,
  type VocalSegment,
} from '$lib/audio/stemMix';

const MODAL = readFileSync(fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)), 'utf8');

const clip = (over: Partial<SampleClip> = {}): SampleClip =>
  normalizeSampleClip({
    id: 'c1',
    deck: 'A',
    stem: 'vocals',
    label: 'V1',
    sourceStartBar: 1,
    durationBars: 8,
    targetStartBar: 1,
    muted: false,
    gain: 0,
    ...over,
  });

const seg = (over: Partial<VocalSegment> = {}): VocalSegment => ({
  id: 's1',
  deck: 'A',
  startSeconds: 0,
  endSeconds: 2,
  startBar: 1,
  endBar: 2,
  peakRms: 0.5,
  muted: false,
  ...over,
});

test('ALC-450 — l’aimant étendu connaît le DÉBUT et la FIN de chaque clip, et il le DIT', () => {
  const source = [
    clip({ id: 'a', label: 'couplet', deck: 'A', targetStartBar: 1, durationBars: 8 }), // 1 → 9
    clip({ id: 'b', label: 'hook', deck: 'B', targetStartBar: 12, durationBars: 8 }), // 12 → 20
  ];
  const ancres = sampleClipAnchors(source);
  assert.deepEqual(
    ancres.map((x) => x.bar),
    [1, 9, 12, 20],
    'les quatre bords sont des ancres',
  );
  assert.equal(ancres[0].label, 'A couplet (début)');
  assert.equal(ancres[1].label, 'A couplet (fin)');
  assert.equal(ancres[3].label, 'B hook (fin)');
  // Un clip qu'on déplace ne s'accroche pas à lui-même.
  assert.deepEqual(sampleClipAnchors(source, { excludeIds: ['a'] }).map((x) => x.bar), [12, 20], 'on peut exclure le clip en cours de geste');
  // L'ancre la plus PROCHE gagne, dans la tolérance d'un quart de mesure.
  assert.equal(snapBarToAnchors(9.2, ancres)!.bar, 9, 'à 0,2 mesure du bord de A, on accroche sur le bord de A');
  assert.equal(snapBarToAnchors(9.2, ancres)!.label, 'A couplet (fin)', 'et on sait SUR QUOI on a accroché');
  assert.equal(snapBarToAnchors(11.9, ancres)!.bar, 12, 'et sur le début de B quand on en est plus près');
  assert.equal(snapBarToAnchors(10.5, ancres), null, 'au milieu du trou, aucune ancre ne tire : l’aimant ne ment pas');
  assert.equal(snapBarToAnchors(9.3, ancres), null, 'au-delà du quart de mesure, on ne colle plus');
  assert.equal(snapBarToAnchors(9.25, ancres)!.bar, 9, 'la tolérance elle-même est inclusive');
});

test('ALC-450 — un repère de section est NOMMÉ, et NUMÉROTÉ quand il se répète', () => {
  const sections = [
    { bar: 1, kind: 'intro' as const },
    { bar: 9, kind: 'couplet' as const },
    { bar: 25, kind: 'refrain' as const },
    { bar: 41, kind: 'couplet' as const },
    { bar: 57, kind: 'refrain' as const },
    { bar: 73, kind: 'outro' as const },
  ];
  assert.equal(sectionLabelFor({ bar: 1, kind: 'intro' }, sections), 'Intro', 'un repère unique garde son nom nu');
  assert.equal(sectionLabelFor({ bar: 9, kind: 'couplet' }, sections), 'Couplet 1', 'deux couplets se numérotent');
  assert.equal(sectionLabelFor({ bar: 41, kind: 'couplet' }, sections), 'Couplet 2', 'dans l’ordre du temps');
  assert.equal(sectionLabelFor({ bar: 57, kind: 'refrain' }, sections), 'Refrain 2', 'et le numéro suit la position, pas l’ordre de saisie');
  // La conversion vers les libellés de timeline trie et écarte les mesures impossibles.
  const labels = sectionsToTimelineLabels([sections[3], sections[0], { bar: 0, kind: 'break' }, sections[1]]);
  assert.deepEqual(
    labels,
    [
      { bar: 1, label: 'Intro' },
      { bar: 9, label: 'Couplet 1' },
      { bar: 41, label: 'Couplet 2' },
    ],
    'trié par le temps, et un repère hors séquence ne fabrique pas un libellé',
  );
});

test('ALC-450 — « POSER LA PREMIÈRE SYLLABE SUR LA MESURE » décale le clip de la fraction nécessaire', () => {
  // Le clip lit la source à partir de M1 ; la première syllabe tombe 1,5 mesure après → décalage −0,5.
  const c = clip({ id: 'v', sourceStartBar: 1, durationBars: 8, targetStartBar: 9, label: 'V1' });
  const avecSyllabe = [seg({ startBar: 2.5 })];
  const calage = planEntryAlignment(c, avecSyllabe);
  assert.ok('clip' in calage, 'la loi rend un calage, pas un refus');
  if (!('clip' in calage)) return;
  assert.equal(calage.deltaBars, -0.5, 'le clip recule d’une demi-mesure');
  assert.equal(calage.clip.targetStartBar, 8.5, 'et commence donc en sous-mesure — c’est la SYLLABE qui doit être juste');
  assert.equal(calage.syllableBar, 10, 'désormais la syllabe tombe pile sur M10');
  // Déjà juste : la loi ne touche à rien.
  const dejaJuste = planEntryAlignment(clip({ id: 'v2', sourceStartBar: 1, targetStartBar: 9 }), [seg({ startBar: 1 })]);
  assert.ok('clip' in dejaJuste && dejaJuste.deltaBars === 0, 'une syllabe déjà sur la mesure ne bouge pas');
  // Ce qui NE compte PAS : une syllabe muette, une syllabe d'une autre platine, une syllabe hors fenêtre.
  assert.ok(
    'reason' in planEntryAlignment(c, [seg({ startBar: 2.5, muted: true })]),
    'une syllabe muette ne chante pas : elle ne peut pas servir d’appui',
  );
  assert.ok('reason' in planEntryAlignment(c, [seg({ startBar: 2.5, deck: 'B' })]), 'une syllabe de l’autre platine non plus');
  assert.ok('reason' in planEntryAlignment(c, [seg({ startBar: 40 })]), 'une syllabe hors de la fenêtre source du clip non plus');
  // Et quand il n'y a rien, la loi dit QUOI FAIRE.
  const refus = planEntryAlignment(c, []);
  assert.ok('reason' in refus);
  assert.match(refus.reason, /Aucune syllabe détectée/, 'on nomme ce qui manque');
  assert.match(refus.reason, /AUTO-DÉCOUPER LES VOCAUX/, 'et le geste qui le fournit');
  // Un début sous M1 est ramené à M1, en gardant la syllabe juste.
  const limite = planEntryAlignment(clip({ id: 'v3', sourceStartBar: 1, targetStartBar: 1 }), [seg({ startBar: 1.6 })]);
  assert.ok('clip' in limite && limite.clip.targetStartBar >= 1, 'le clip ne sort jamais de la séquence');
});

test('ALC-450 — la partition PORTE les sections : un repère nommé existe même si le son ne change pas', () => {
  const source = [clip({ id: 'a', deck: 'A', targetStartBar: 1, durationBars: 32, label: 'nappe' })];
  const sansSections = compileClipsToArrangementScore(source, { title: 'essai', masterBpm: 120, base: null });
  const avecSections = compileClipsToArrangementScore(source, {
    title: 'essai',
    masterBpm: 120,
    base: null,
    sections: [
      { bar: 1, kind: 'intro' },
      { bar: 9, kind: 'couplet' },
      { bar: 17, kind: 'refrain' },
    ],
  });
  // Un clip ouvre un repère à sa mesure ET un repère à sa FIN (vide) : le score doit faire taire les stems.
  assert.deepEqual(sansSections.timeline.map((c) => c.bar), [1, 33], 'sans section, la déduplication laisse une seule teinte… et la fermeture');
  assert.deepEqual(sansSections.timeline[1].deckA, [], 'le repère de fermeture est vide — c’est lui qui coupe le son');
  assert.deepEqual(
    avecSections.timeline.map((c) => c.bar),
    [1, 9, 17, 33],
    'avec des sections, chaque repère nommé ouvre une entrée de timeline',
  );
  assert.equal(avecSections.timeline[1].label, 'Couplet', 'et le libellé de la section est écrit dans la timeline');
  assert.equal(avecSections.timeline[2].label, 'Refrain', 'c’est ce que lisent le Rouleau et le Chef IA');
  assert.deepEqual(avecSections.timeline[0].deckA, ['vocals'], 'les registres, eux, restent ce qu’ils sont — la section ne change pas le son');
  // Deux repères au MÊME son mais de libellés différents ne sont PAS le même repère.
  const memeSon_2Noms = compileClipsToArrangementScore(source, {
    title: 'essai',
    masterBpm: 120,
    base: null,
    sections: [
      { bar: 1, kind: 'intro' },
      { bar: 9, kind: 'outro' },
    ],
  });
  assert.deepEqual(memeSon_2Noms.timeline.map((c) => c.bar), [1, 9, 33], 'le libellé fait partie de l’état du repère : deux noms, deux entrées');
  // Le nom du clip et celui de la section cohabitent, la section EN TÊTE.
  const mixte = compileClipsToArrangementScore(source, { title: 'essai', masterBpm: 120, base: null, sections: [{ bar: 1, kind: 'intro' }] });
  assert.match(mixte.timeline[0].label ?? '', /^Intro · nappe$/, 'la section nomme le repère, le clip garde sa trace');
});

// ══════════════════════════════════════════════════════════════════════════════════════════════════════
// LA VUE du lot 3 : l'aimant étendu est branché AVANT la grille et il s'annonce, les repères de section
// sont posables au curseur et écrits dans la partition, le calage d'entrée est un geste, et le tableau
// d'alignement montre les données du store — y compris quand elles manquent.
// ══════════════════════════════════════════════════════════════════════════════════════════════════════

test('ALC-450 — l’aimant étendu est branché AVANT la grille, et il DIT sur quoi il a accroché', () => {
  // ALC-468 : les voix sortent de la loi générique des bords — leur ancre « (voix) » se pose sur la
  // première syllabe AUDIBLE, sinon l'aimant attrape le silence d'entrée du clip.
  assert.match(MODAL, /const bords = sampleClipAnchors\(clips\.filter\(\(c\) => !estVoix\(c\)\), \{ excludeIds: \[excludeId\] \}\);/, 'les bords des clips ordinaires sont des ancres');
  assert.match(MODAL, /label: `\$\{c\.deck\} \$\{nom\} \(voix\)`/, 'et chaque voix porte une ancre sur sa voix audible');
  assert.match(MODAL, /\{ bar: bladeBar, label: 'curseur', kind: 'curseur' \}/, 'le curseur de lecture en est une');
  assert.match(MODAL, /label: `repère \$\{sectionLabelFor\(s, sections\)\}`/, 'et les repères de section aussi');
  assert.match(MODAL, /snapBarToAnchors\(bar, anchorsFor\(excludeId\), SAMPLE_ANCHOR_TOLERANCE_BARS\)/, 'la loi d’ancrage est appelée, pas réécrite');
  assert.match(
    MODAL,
    /const magnet = exact \? \{ bar, anchor: null \} : snapMagnet\(bar, clip\.id, maxBar\);/,
    'l’aimant passe D’ABORD — et le calage EXACT le contourne (ALC-468)',
  );
  assert.match(
    MODAL,
    /snapSampleBarToGrid\(Math\.max\(1, Math\.min\(maxBar, bar\)\), snap\)/,
    'la mesure reste le repli, jamais l’inverse',
  );
  assert.match(MODAL, /magnetLabel = !exact && magnet\.anchor/, 'et l’accrochage est annoncé');
  assert.ok(MODAL.includes('data-testid="sample-magnet"'), 'visible dans le ruban — on sait pourquoi ça a collé là');
});

test('ALC-450 — un repère de section se pose au CURSEUR, se voit sur la règle, et entre dans la partition', () => {
  assert.ok(MODAL.includes('data-testid="sample-section-kind"'), 'on choisit la nature du repère');
  assert.ok(MODAL.includes('{#each SAMPLE_SECTION_KINDS as k (k)}'), 'les natures viennent de la loi, pas d’une liste recopiée');
  assert.ok(MODAL.includes('data-testid="sample-section-place"') && MODAL.includes('data-testid="sample-section-remove"'), 'poser et retirer');
  assert.match(MODAL, /const bar = Math\.round\(bladeBar \?\? cursorOf\(lanes\[0\]\?\.key \?\? ''\)\);/, 'le repère se pose à la mesure du curseur — pas à une position devinée');
  assert.match(MODAL, /Posez d’abord le curseur sur la règle : un repère de section se pose à une mesure précise\./, 'sans curseur, on dit comment faire');
  assert.ok(MODAL.includes('data-testid="sample-section-mark"'), 'les repères se VOIENT sur la règle');
  assert.match(MODAL, /title=\{`Repère de section : \$\{sectionLabelFor\(sec, sections\)\} en M\$\{sec\.bar\} — il est écrit dans les libellés de la partition`\}/, 'et l’infobulle dit ce qu’ils deviennent');
  assert.match(
    MODAL,
    /compileClipsToArrangementScore\(clips, \{[\s\S]{0,700}?sections,\s*\}\)/,
    'les sections partent dans la partition compilée — donc vers le Rouleau et le Chef IA',
  );
  assert.match(MODAL, /snapshot\(`repère \$\{SAMPLE_SECTION_LABELS\[sectionKind\]\} en M\$\{bar\}`\);/, 'poser un repère est annulable');
  assert.match(MODAL, /snapshot\(`retrait du repère M\$\{bar\}`\);/, 'et le retrait aussi');
  assert.ok(MODAL.includes('data-testid="sample-section-remove"') && MODAL.includes('Aucun repère en M${bar}'), 'un retrait sans repère le dit');
});

test('ALC-450 — « POSER LA PREMIÈRE SYLLABE » est un geste, et il explique ses refus', () => {
  assert.ok(MODAL.includes('data-testid="sample-first-syllable"'), 'la commande existe');
  assert.match(MODAL, /const plan = planEntryAlignment\(clip, segmentsFor\(clip\.deck\), \{ snapBars: snap \}\);/, 'elle passe par la loi, avec les phrases RÉELLES de la platine du clip');
  assert.match(MODAL, /Sélectionnez d’abord un clip vocal \(outil FLÈCHE, un clic sur le clip\), puis « POSER LA PREMIÈRE SYLLABE »\./, 'sans clip sélectionné, le refus porte le mode d’emploi');
  assert.match(MODAL, /la première syllabe tombe déjà sur M\$\{plan\.syllableBar\} — rien à corriger\./, 'un clip déjà juste le dit au lieu de ne rien faire');
  assert.match(MODAL, /snapshot\(`calage de la première syllabe de \$\{clip\.label \|\| clip\.id\}`\);/, 'et le calage est une opération annulable, nommée');
  assert.match(MODAL, /clips = clips\.map\(\(c\) => \(c\.id === clip\.id \? plan\.clip : c\)\);/, 'une seule écriture, celle que la loi a calculée');
});

test('ALC-450 — le tableau d’alignement donne à lire les SEPT colonnes, et les deux relations', () => {
  assert.ok(MODAL.includes('data-testid="sample-align-table"'), 'le tableau existe');
  for (const col of ['BPM base', 'BPM effectif', 'Vitesse', 'Camelot', 'Premier temps fort', 'Décalage de grille']) {
    assert.ok(MODAL.includes(`>${col}<`), `colonne présente : ${col}`);
  }
  // Chaque valeur vient du STORE — aucune n'est inventée dans la vue.
  assert.match(MODAL, /const pct = Number\.isFinite\(st\.pitchPercent\) \? st\.pitchPercent : 0;/, 'la vitesse vient du pitch de la platine');
  assert.match(MODAL, /const eff = computeEffectiveBpm\(baseBpm, pct\);/, 'le BPM effectif vient de la loi du tempo');
  assert.match(MODAL, /camelot: st\.camelotKey \|\| '—'/, 'la tonalité vient de la platine');
  assert.match(MODAL, /const firstBeat = firstBeatSecOf\(st\);/, 'le premier temps fort aussi');
  assert.match(MODAL, /gridOffset: Number\.isFinite\(st\.gridOffsetMs\) \? `\$\{Math\.round\(st\.gridOffsetMs\)\} ms` : '—'/, 'le décalage de grille aussi');
  assert.match(MODAL, /const d = effectiveBpmDelta\(Number\(a\.effBpm\), Number\(b\.effBpm\)\);/, 'l’écart de tempo est celui de la loi partagée');
  assert.match(MODAL, /const d = camelotRingDistance\(a\.camelot === '—' \? null : a\.camelot, b\.camelot === '—' \? null : b\.camelot\);/, 'et la relation harmonique est la distance au cercle Camelot (Δ)');
  assert.ok(MODAL.includes("d === 0 ? 'même tonalité'"), 'Δ0 se dit en clair');
  assert.ok(MODAL.includes('opposées (Δ7)'), 'et Δ7 aussi');
  // Quand la donnée manque, le tableau dit « — » au lieu d'un zéro qui ferait croire à une mesure.
  assert.ok(MODAL.includes("return 'écart inconnu (tempo manquant)';"), 'un tempo manquant est dit');
  assert.ok(MODAL.includes("camelot: st.camelotKey || '—'"), 'et une clé manquante ne fabrique pas « Δ0 »');
  assert.ok(MODAL.includes("data-testid={`sample-align-${row.deck}`}"), 'chaque platine a sa ligne');
});
