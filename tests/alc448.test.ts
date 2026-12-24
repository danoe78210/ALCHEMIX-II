// ALC-448 (sous-tâches ALC-446 LOT 1) — SÉLECTION PAR PLAGE : lois pures de la plage, de la découpe aux
// bornes, des opérations (silence NON destructif, suppression, dosage relatif, fondus, filtre) et du
// presse-papier (écraser / insérer). On les REJOUE ici : c'est le moteur du geste, il doit être juste
// avant que la vue s'y appuie.
// Lancement : node --import ./tests/loader.mjs --test tests/alc448.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  applyRangeOperation,
  copySampleRange,
  normalizeSampleClip,
  normalizeSampleRange,
  pasteSampleClips,
  sampleClipEndBar,
  sampleClipsSpan,
  splitClipsAtRange,
  type SampleClip,
} from '$lib/audio/stemMix';

const duree = (list: readonly SampleClip[]) => Math.round(list.reduce((n, c) => n + c.durationBars, 0) * 100) / 100;
const MODAL = readFileSync(fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)), 'utf8');

const clip = (over: Partial<SampleClip> = {}): SampleClip =>
  normalizeSampleClip({
    id: 'c1',
    deck: 'A',
    stem: 'vocals',
    label: 'V1',
    sourceStartBar: 1,
    durationBars: 16,
    targetStartBar: 1,
    muted: false,
    gain: 0,
    ...over,
  });


test('ALC-448 — une plage ordonne ses bornes, suit l’aimant et refuse d’être nulle', () => {
  assert.deepEqual(normalizeSampleRange({ fromBar: 24, toBar: 8 }), { fromBar: 8, toBar: 24 }, 'les bornes sont ordonnées');
  // La grille ramène AU-DESSUS, jamais en arrière (loi de l'aimant du projet) : 4 est déjà sur la grille de 4.
  assert.deepEqual(normalizeSampleRange({ fromBar: 4, toBar: 12 }, { snapBars: 4 }), { fromBar: 4, toBar: 12 });
  assert.deepEqual(normalizeSampleRange({ fromBar: 3, toBar: 11 }, { snapBars: 4 }), { fromBar: 4, toBar: 12 }, 'jamais avant, jamais sous M1');
  assert.equal(normalizeSampleRange({ fromBar: 8, toBar: 8 }), null, 'une plage nulle n’est pas une plage');
  assert.equal(normalizeSampleRange({ fromBar: 8, toBar: 8.1 }), null, 'et une plage sous le plancher du modèle non plus');
  assert.deepEqual(normalizeSampleRange({ fromBar: 0, toBar: 0 }), null, 'deux zéros ne fabriquent pas une plage');
});

test('ALC-448 — la plage DÉCOUPE aux deux bornes, et laisse le dehors intact', () => {
  const grand = clip({ id: 'grand', sourceStartBar: 1, durationBars: 32, targetStartBar: 1 });
  const dehors = clip({ id: 'dehors', targetStartBar: 40, sourceStartBar: 40 });
  const { clips, insideIds } = splitClipsAtRange([grand, dehors], { fromBar: 9, toBar: 17 });
  assert.equal(clips.length, 4, 'le grand clip donne trois morceaux, l’étranger reste entier');
  assert.deepEqual(insideIds, ['grand@9'], 'un seul morceau est DEDANS, et il porte le nom de sa coupe');
  const avant = clips.find((c) => c.id === 'grand')!;
  const dedans = clips.find((c) => c.id === 'grand@9')!;
  const apres = clips.find((c) => c.id === 'grand@17')!;
  assert.equal(avant.targetStartBar, 1, 'le morceau d’avant garde le nom et la place du clip');
  assert.equal(sampleClipEndBar(avant), 9, 'et finit à la borne d’entrée');
  assert.equal(dedans.targetStartBar, 9, 'le morceau dedans commence à la borne');
  assert.equal(sampleClipEndBar(dedans), 17, 'et finit à la borne de sortie');
  assert.equal(apres.targetStartBar, 17, 'le morceau d’après reprend à la sortie');
  assert.equal(apres.sourceStartBar, 17, 'et sa fenêtre SOURCE suit le même décalage (le morceau ne bouge pas)');
  assert.equal(clips.find((c) => c.id === 'dehors')!.durationBars, 16, 'un clip étranger à la plage n’est jamais touché');
  // Un clip qui commence DEDANS ne donne que deux morceaux.
  const entrant = clip({ id: 'entrant', targetStartBar: 12, sourceStartBar: 12 });
  assert.equal(splitClipsAtRange([entrant], { fromBar: 9, toBar: 17 }).clips.length, 2, 'deux morceaux : dedans, puis après');
  // Un clip entièrement dans la plage reste UN morceau, déjà dedans.
  const miniature = clip({ id: 'mini', targetStartBar: 11, sourceStartBar: 11, durationBars: 4 });
  const seul = splitClipsAtRange([miniature], { fromBar: 9, toBar: 17 });
  assert.equal(seul.clips.length, 1, 'aucune coupe inutile');
  assert.deepEqual(seul.insideIds, ['mini'], 'et il est dedans tel quel');
});

test('ALC-448 — SILENCE est non destructif, SUPPRIMER retire le contenu', () => {
  const source = [clip({ id: 'a', durationBars: 32 }), clip({ id: 'b', targetStartBar: 40, sourceStartBar: 40 })];
  const plage = { fromBar: 9, toBar: 17 };
  const silence = applyRangeOperation(source, plage, { kind: 'silence' });
  assert.equal(silence.length, 4, 'le silence ne retire RIEN : les morceaux restent');
  assert.equal(silence.filter((c) => c.muted).length, 1, 'et un seul est muet — celui de la plage');
  assert.ok(silence.some((c) => c.id === 'b' && !c.muted), 'les clips étrangers restent audibles');
  assert.equal(duree(silence), duree(splitClipsAtRange(source, plage).clips), 'la durée totale ne bouge pas d’un iota');

  const retire = applyRangeOperation(source, plage, { kind: 'remove' });
  assert.equal(retire.length, 3, 'la suppression retire le morceau de la plage (le trou reste un silence)');
  assert.ok(!retire.some((c) => c.id === 'a@9'), 'et c’est bien le morceau de la plage qui disparaît');
  assert.ok(retire.some((c) => c.id === 'b'), 'le reste est intact');
  assert.equal(duree(retire), duree(source) - 8, 'la durée totale a perdu exactement la plage');
});

test('ALC-448 — le dosage est RELATIF et borné, les fondus tombent aux deux bouts de la plage', () => {
  const source = [clip({ id: 'a', durationBars: 32, gain: -3 })];
  const plage = { fromBar: 9, toBar: 17 };
  const dose = applyRangeOperation(source, plage, { kind: 'gain', gainDb: -2.5 });
  assert.equal(dose.find((c) => c.id === 'a@9')!.gain, -5.5, '−2,5 dB S’AJOUTENT aux −3 dB déjà posés');
  assert.equal(dose.find((c) => c.id === 'a')!.gain, -3, 'le reste du clip garde son dosage');
  assert.equal(dose.find((c) => c.id === 'a@17')!.gain, -3, 'et l’après aussi');
  const borne = applyRangeOperation(source, plage, { kind: 'gain', gainDb: -100 });
  assert.equal(borne.find((c) => c.id === 'a@9')!.gain, -24, 'la borne du modèle est respectée');

  const fondu = applyRangeOperation(source, plage, { kind: 'fade', fadeMs: 60 });
  assert.equal(fondu.find((c) => c.id === 'a@9')!.fadeInMs, 60, 'fondu d’entrée sur le premier morceau de la plage');
  assert.equal(fondu.find((c) => c.id === 'a@9')!.fadeOutMs, 60, 'et fondu de sortie sur le dernier (un seul morceau ici)');
  assert.equal(fondu.find((c) => c.id === 'a')!.fadeInMs, undefined, 'le dehors ne reçoit aucun fondu');

  // Deux morceaux dans la plage : le fondu d'entrée va au premier, le fondu de sortie au dernier.
  const deux = [clip({ id: 'x', durationBars: 8 }), clip({ id: 'y', targetStartBar: 9, sourceStartBar: 9, durationBars: 8 })];
  const deuxFondu = applyRangeOperation(deux, { fromBar: 1, toBar: 17 }, { kind: 'fade', fadeMs: 40 });
  assert.equal(deuxFondu.find((c) => c.id === 'x')!.fadeInMs, 40, 'entrée sur le premier');
  assert.equal(deuxFondu.find((c) => c.id === 'x')!.fadeOutMs, undefined, 'et pas de sortie sur lui');
  assert.equal(deuxFondu.find((c) => c.id === 'y')!.fadeOutMs, 40, 'sortie sur le dernier');
});

test('ALC-448 — le filtre s’applique à la plage seule, et se retire', () => {
  const source = [clip({ id: 'a', durationBars: 32 })];
  const plage = { fromBar: 1, toBar: 9 };
  const pose = applyRangeOperation(source, plage, { kind: 'filter', filter: { type: 'hpf', freqHz: 280 } });
  assert.deepEqual(pose.find((c) => c.id === 'a')!.filter, { type: 'hpf', freqHz: 280 }, 'le passe-haut de la règle du mashup');
  assert.equal(pose.find((c) => c.id === 'a@9')!.filter, undefined, 'le reste du clip reste sans filtre');
  const retire = applyRangeOperation(pose, plage, { kind: 'filter', filter: null });
  assert.equal(retire.find((c) => c.id === 'a')!.filter, undefined, 'et on peut le retirer');
});

test('ALC-448 — COPIER prend une copie neuve, COLLER l’écrase ou l’insère', () => {
  const source = [
    clip({ id: 'a', durationBars: 8, targetStartBar: 1 }),
    clip({ id: 'b', durationBars: 8, targetStartBar: 9, sourceStartBar: 9 }),
  ];
  const presse = copySampleRange(source, { fromBar: 9, toBar: 17 });
  assert.equal(presse.length, 1, 'la plage contient un clip');
  assert.equal(presse[0].targetStartBar, 1, 'la copie est ramenée au début : le collage décide où elle va');
  assert.ok(presse[0].id.startsWith('copie-'), 'avec un identifiant NEUF (on colle plusieurs fois)');
  assert.equal(presse[0].sourceStartBar, 9, 'et sa fenêtre source est celle du morceau');
  assert.equal(sampleClipsSpan(presse), 8, 'l’étendue copiée est celle de la plage');

  const ecrase = pasteSampleClips(source, presse, 1, 'overwrite');
  assert.ok(!ecrase.some((c) => c.id === 'a'), 'la cible est écrasée');
  assert.ok(ecrase.some((c) => c.id.startsWith('colle-')), 'et le presse-papier est posé à sa place');
  assert.ok(ecrase.some((c) => c.id === 'b'), 'le clip suivant est conservé');

  const insere = pasteSampleClips(source, presse, 1, 'insert');
  assert.equal(insere.length, 3, 'insertion = rien de retiré, le presse-papier EN PLUS');
  assert.equal(insere.find((c) => c.id === 'a')!.targetStartBar, 9, 'le clip qui suivait s’est décalé de 8 mesures');
  assert.equal(insere.find((c) => c.id === 'b')!.targetStartBar, 17, 'et le suivant aussi, en bloc');
  assert.equal(insere.find((c) => c.id.startsWith('colle-'))!.targetStartBar, 1, 'la copie occupe la place libérée');
  assert.equal(duree(insere), duree(source) + 8, 'et la séquence s’est allongée exactement de l’étendue collée');

  // Deux collages successifs ne partagent aucun identifiant.
  const deux = pasteSampleClips(insere, presse, 40, 'insert');
  const ids = deux.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, 'aucun doublon d’identifiant après deux collages');
});

// ══════════════════════════════════════════════════════════════════════════════════════════════════════
// LA VUE : une loi juste que personne ne peut atteindre ne sert à rien. On vérifie donc les CONTRATS de
// l'écran — le geste, le dessin, les commandes, le clavier, et les refus qui portent leur mode d'emploi.
// ══════════════════════════════════════════════════════════════════════════════════════════════════════

test('ALC-448 — le geste de plage existe, il n’est pas réservé à un outil, et il capture le pointeur', () => {
  assert.ok(MODAL.includes("let tool = $state<'coupe' | 'selection' | 'plage'>('coupe');"), 'un troisième outil, PLAGE');
  assert.ok(MODAL.includes('data-testid=\"sample-tool-range\"'), 'atteignable à la souris');
  assert.match(MODAL, /function startRange\(e: PointerEvent, host: HTMLElement\): boolean \{\s*if \(!\(tool === 'plage' \|\| e\.shiftKey\)\) return false;/, 'outil PLAGE **ou** Maj — le geste suit l’intention, pas le mode');
  assert.match(MODAL, /function dragRange\(e: PointerEvent, host: HTMLElement\): boolean \{/, 'la plage se dessine au glissement');
  assert.match(MODAL, /function endRange\(\): void \{/, 'et se referme au relâchement');
  // Le geste part de la règle ET de chaque piste, avec capture du pointeur : il survit à une sortie de piste.
  assert.equal(
    [...MODAL.matchAll(/startRange\(e, e\.currentTarget as HTMLElement\)/g)].length,
    2,
    'le geste de plage part de la règle et des pistes',
  );
  assert.ok(
    [...MODAL.matchAll(/setPointerCapture\?\.\(e\.pointerId\)/g)].length >= 2,
    'avec capture du pointeur dans les deux cas',
  );
  assert.match(MODAL, /onpointerup=\{\(e\) => \{\s*endRange\(\);\s*endClipDrag\(e\);/, 'la fin de geste referme la plage et le glissement de clip ensemble');
  // Un clic n'est pas une plage : un refus, mais un refus qui dit quoi faire.
  assert.match(MODAL, /glissez au moins un quart de mesure/, 'un geste trop court est refusé EN LE DISANT');
});

test('ALC-448 — la plage se VOIT sur la règle et sur toutes les voies, bornes nommées', () => {
  assert.ok(MODAL.includes('data-testid="sample-range-ruler"'), 'bandeau sur la règle');
  assert.ok(MODAL.includes('data-testid={`sample-range-${lane.key}`}'), 'et sur CHAQUE voie — c’est ce qui montre ce que l’opération va toucher');
  assert.match(MODAL, /\.esel \{[\s\S]{0,240}?pointer-events: none;/, 'le bandeau ne mange aucun geste');
  assert.match(MODAL, /<span class="eseltag start"[^>]*>M\{selection\.fromBar\}<\/span>/, 'la borne d’entrée est NOMMÉE');
  assert.match(MODAL, /<span class="eseltag end"[^>]*>M\{selection\.toBar\}<\/span>/, 'la borne de sortie aussi');
  assert.match(MODAL, /\.etab \{ font-variant-numeric: tabular-nums;/, 'et les chiffres sont tabulaires');
  // Les deux lectures demandées : mesures ET m:ss.ms, calculées sur le tempo réel de la partition.
  assert.match(
    MODAL,
    /const rangeClockText = \$derived\.by\(\(\) => \{[\s\S]{0,260}?arrangementBarSeconds\(bpm\)/,
    'la durée de la plage se lit en m:ss.ms sur le tempo effectif',
  );
  // Les deux lectures sont affichées ENSEMBLE, chiffres tabulaires : les mesures et le temps.
  assert.match(MODAL, /PLAGE <b class="etab">M\{selection\.fromBar\} → M\{selection\.toBar\}<\/b>/, 'bornes en mesures');
  assert.match(MODAL, /<b class="etab">\{rangeSpanBars\}<\/b> mesures/, 'étendue en mesures');
  assert.match(MODAL, /<b class="etab">\{rangeClockText\}<\/b>/, 'et la durée en m:ss.ms, à côté');
});

test('ALC-448 — les huit opérations sont atteignables SANS clavier, chacune par une loi', () => {
  for (const id of [
    'sample-range-cut',
    'sample-range-copy',
    'sample-range-delete',
    'sample-range-silence',
    'sample-range-gain',
    'sample-range-fade',
    'sample-range-filter',
    'sample-range-unfilter',
    'sample-paste',
    'sample-range-clear',
  ]) {
    assert.ok(MODAL.includes(`data-testid="${id}"`), `commande présente : ${id}`);
  }
  assert.ok(MODAL.includes("runRange({ kind: 'remove' }, 'suppression')"), 'SUPPRIMER retire la matière');
  assert.ok(MODAL.includes("runRange({ kind: 'silence' }, 'silence')"), 'SILENCE la met à zéro SANS la retirer');
  assert.ok(MODAL.includes("runRange({ kind: 'gain', gainDb: rangeGainDb }"), 'GAIN est relatif et prend sa valeur d’un champ');
  assert.ok(MODAL.includes("runRange({ kind: 'fade', fadeMs: 60 }"), 'FONDU pose l’entrée et la sortie');
  assert.ok(MODAL.includes("runRange({ kind: 'filter', filter: { type: rangeFilterKind, freqHz: rangeFilterHz } }"), 'FILTRE prend son type et sa fréquence');
  // Aucune de ces commandes ne réimplémente la loi : elles l'appellent.
  assert.match(MODAL, /clips = applyRangeOperation\(clips, range, operation\);/, 'une seule voie d’écriture, celle de la loi');
  assert.match(MODAL, /clips = pasteSampleClips\(clips, clipboard, at, pasteMode\);/, 'le collage aussi passe par la loi');
  assert.match(MODAL, /const presse = copySampleRange\(clips, range\);/, 'et la copie');
});

test('ALC-448 — les deux modes de dépôt sont DITS, et INSÉRER allonge la séquence sans la perdre', () => {
  assert.ok(MODAL.includes('data-testid="sample-paste-overwrite"') && MODAL.includes('data-testid="sample-paste-insert"'), 'les deux modes sont des boutons');
  assert.ok(MODAL.includes('ÉCRASER') && MODAL.includes('INSÉRER'), 'et sont dits en clair');
  assert.match(MODAL, /let pasteMode = \$state<'overwrite' \| 'insert'>\('overwrite'\);/, 'l’écrasement est le mode par défaut');
  assert.match(MODAL, /if \(pasteMode === 'insert'\) sequenceBars = Math\.max\(sequenceBars, Math\.ceil\(at \+ span\)\);/, 'INSÉRER allonge l’axe');
  assert.match(MODAL, /n = Math\.max\(n, sequenceBars\);/, 'et l’axe tient compte de cet allongement');
  // Mais un DÉPLACEMENT ne doit jamais toucher l'axe : c'est la leçon d'ALC-443, tenue ici par contrat.
  // ALC-460 : la règle s'est précisée — l'axe s'allonge SEULEMENT quand un clip est poussé au-delà de
  // la fin (sinon un clip de la longueur de la séquence ne pouvait pas bouger du tout), et il ne
  // rétrécit jamais.
  const corpsPlace = MODAL.slice(MODAL.indexOf('function placeClip('), MODAL.indexOf('function placeClip(') + 1800);
  assert.match(corpsPlace, /if \(axisBars > totalBars\) sequenceBars = axisBars;/, 'l’axe ne s’allonge que si le clip dépasse la fin');
  assert.ok(!/sequenceBars = Math\.(min|round)/.test(corpsPlace), 'et un déplacement ne le rétrécit jamais');
});

test('ALC-448 — le clavier complet, sous garde de frappe, et M/S sur la voie survolée', () => {
  for (const [motif, dit] of [
    [/if \(key === 'x'\) \{ e\.preventDefault\(\); cutSelection\(\); return; \}/, 'Ctrl+X coupe dans le presse-papier'],
    [/if \(key === 'c'\) \{ e\.preventDefault\(\); copySelection\(\); return; \}/, 'Ctrl+C copie'],
    [/if \(key === 'v'\) \{ e\.preventDefault\(\); pasteSelection\(\); return; \}/, 'Ctrl+V colle'],
    [/if \(key === 'a'\) \{ e\.preventDefault\(\); selectWholeSequence\(\); return; \}/, 'Ctrl+A prend toute la séquence'],
    [/if \(key === 'd'\) \{ e\.preventDefault\(\); duplicateSelection\(\); return; \}/, 'Ctrl+D duplique à la suite'],
    [/if \(e\.key === 'Delete' \|\| e\.key === 'Backspace'\) \{/, 'Suppr retire la plage'],
  ] as const) {
    assert.match(MODAL, motif, dit);
  }
  assert.ok(MODAL.includes("if ((e.ctrlKey || e.metaKey) && !isTypingTarget(e.target))"), 'tout le bloc reste sous la garde de frappe');
  assert.ok(MODAL.includes("if (isTypingTarget(e.target)) return;"), 'y compris la suppression');
  assert.match(MODAL, /if \(!isTypingTarget\(e\.target\) && \(e\.key === 'm' \|\| e\.key === 's'\)/, 'M et S agissent sur la voie sous le pointeur');
  assert.ok(MODAL.includes('hoverLaneKey = lane.key;'), 'la voie survolée est suivie');
  assert.ok(MODAL.includes("Ctrl+X couper · Ctrl+C copier"), 'et le jeu de raccourcis est AFFICHÉ');
});

test('ALC-448 — un refus de plage porte le MODE D’EMPLOI, jamais seulement la cause', () => {
  const bloc = MODAL.slice(MODAL.indexOf('function needRange()'), MODAL.indexOf('function needRange()') + 400);
  assert.match(bloc, /notice = 'Tracez d’abord une plage/, 'on dit quoi faire');
  assert.match(bloc, /outil PLAGE \(ou Maj\+glisser sur une piste\), puis glissez sur la règle/, 'et comment le faire');
  assert.match(MODAL, /Presse-papier vide : copiez d’abord une plage \(Ctrl\+C\)/, 'un presse-papier vide s’explique aussi');
  assert.match(MODAL, /Rien à couper : aucune matière entre M\$\{range\.fromBar\} et M\$\{range\.toBar\}\./, 'une plage sans matière le dit');
});

test('ALC-448 — la plage est une OPÉRATION annulable, nommée dans l’historique', () => {
  assert.match(MODAL, /snapshot\(label\);\s*clips = applyRangeOperation\(clips, range, operation\);/, 'chaque opération de plage dépose son point de retour');
  assert.ok(MODAL.includes('snapshot(pasteMode === \'insert\' ? `insertion à M${at}` : `collage à M${at}`)'), 'y compris le collage, sous son vrai nom');
  assert.ok(MODAL.includes('snapshot(`duplication de la plage à M${at}`)'), 'et la duplication');
  assert.ok(MODAL.includes("runRange({ kind: 'remove' }, 'coupe')"), 'la coupe de plage est nommée « coupe »');
});
