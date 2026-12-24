// ALC-432 — ÉDITEUR D'ÉCHANTILLONS NON DESTRUCTIF : découpe d'un clip, réordonnancement contigu
// (avec aimant) et compilation de la séquence en partition `MashupArrangementScore` v1.0
// directement exécutable, plus le contrat de structure de `SampleEditorModal.svelte` et de la
// touche ÉDITER SAMPLES du pupitre Mashup.
// Lancement : node --import ./tests/loader.mjs --test tests/alc432.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/lib/${p}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const MODAL = src('components/SampleEditorModal.svelte');
const BEATGRID = src('components/BeatgridView.svelte');

const {
  SAMPLE_CLIP_LIMITS,
  SAMPLE_CLIP_SNAPS,
  compileClipsToArrangementScore,
  normalizeSampleClip,
  parseAndValidateArrangementScore,
  reorderSampleClips,
  sampleClipBarsFromSeconds,
  sampleClipEndBar,
  sampleClipSourceEndBar,
  sampleClipsFromArrangementScore,
  serializeArrangementScore,
  snapSampleBarToGrid,
  splitSampleClipAtBar,
} = await import('$lib/audio/stemMix');
import type { MashupArrangementScore } from '$lib/audio/stemMix';

/** Un clip de référence : 8 mesures de VOIX de la platine A, source M1, séquence M1. */
const clip = (over: Record<string, unknown> = {}) =>
  normalizeSampleClip({
    id: 'c1',
    deck: 'A',
    stem: 'vocals',
    label: 'Voix A',
    sourceStartBar: 1,
    durationBars: 8,
    targetStartBar: 1,
    muted: false,
    gain: 0,
    ...over,
  });

test('ALC-432 — découpe : deux fragments contigus, durée totale conservée AU MILLIÈME', () => {
  const whole = clip();
  const parts = splitSampleClipAtBar(whole, 4.5);
  assert.equal(parts.length, 2, 'une coupe intérieure rend deux fragments');
  const [left, right] = parts;
  // Durée totale : la somme est EXACTE (le second fragment reçoit le reste, il ne le recalcule pas).
  assert.equal(left.durationBars + right.durationBars, whole.durationBars, 'aucune mesure perdue ni créée');
  // Contiguïté dans la SOURCE et dans la SÉQUENCE.
  assert.equal(sampleClipSourceEndBar(left), right.sourceStartBar, 'source continue');
  assert.equal(sampleClipEndBar(left), right.targetStartBar, 'séquence continue');
  assert.equal(right.sourceStartBar, 4.5, 'la coupe tombe sur la mesure demandée');
  // Identités distinctes, et l'identifiant du fragment de droite porte la coupe (unicité).
  assert.notEqual(left.id, right.id);
  assert.ok(right.id.includes('4.5'), `identifiant dérivé de la coupe : ${right.id}`);
  assert.equal(left.label, whole.label, 'le libellé est conservé (même matière musicale)');
  assert.equal(right.label, whole.label);
  // La découpe est NON destructive : le clip d'origine n'est pas modifié sur place.
  assert.equal(whole.durationBars, 8);
  assert.equal(whole.sourceStartBar, 1);
});

test('ALC-432 — découpe : aucune coupe qui fabriquerait un fragment vide, et aucun identifiant en double', () => {
  const whole = clip();
  for (const cut of [Number.NaN, 1, 0.5, 9, 12, -3]) {
    assert.equal(splitSampleClipAtBar(whole, cut).length, 1, `coupe refusée hors du clip : ${cut}`);
  }
  // Coupe trop près d'une borne : le plancher de fragment est respecté.
  assert.equal(splitSampleClipAtBar(whole, 1 + SAMPLE_CLIP_LIMITS.minSegmentBars / 2).length, 1, 'fragment gauche trop court');
  assert.equal(splitSampleClipAtBar(whole, 9 - SAMPLE_CLIP_LIMITS.minSegmentBars / 2).length, 1, 'fragment droit trop court');
  // Recouper la partie gauche à une autre mesure ne peut PAS reproduire un identifiant existant.
  const [left, right] = splitSampleClipAtBar(whole, 5);
  const again = splitSampleClipAtBar(left, 3);
  const ids = [...again, right].map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, `identifiants uniques : ${ids.join(', ')}`);
  assert.equal(
    [...again, right].reduce((s, c) => s + c.durationBars, 0),
    whole.durationBars,
    'la somme des fragments reste la durée d’origine'
  );
  // Une découpe de bout en bout ne perd jamais de matière, quel que soit le point (balayage).
  for (let cut = 1.25; cut < 9; cut += 0.25) {
    const p = splitSampleClipAtBar(whole, cut);
    const total = p.reduce((s, c) => s + c.durationBars, 0);
    assert.equal(total, whole.durationBars, `durée conservée à la coupe ${cut}`);
    for (const part of p) assert.ok(part.durationBars >= SAMPLE_CLIP_LIMITS.minSegmentBars, `fragment utilisable à ${cut}`);
  }
});

test('ALC-432 — réordonnancement : contigu sans aimant, aligné sur la grille avec aimant', () => {
  const trois = [
    normalizeSampleClip({ ...clip(), id: 'a', durationBars: 4, targetStartBar: 1 }),
    normalizeSampleClip({ ...clip(), id: 'b', durationBars: 2, targetStartBar: 5 }),
    normalizeSampleClip({ ...clip(), id: 'c', durationBars: 3, targetStartBar: 7 }),
  ];
  // Sans aimant : la chaîne est strictement contiguë, et le premier garde la mesure d'ancrage.
  const contigu = reorderSampleClips(trois, ['c', 'a', 'b']);
  const byId = new Map(contigu.map((c) => [c.id, c]));
  assert.equal(byId.get('c')!.targetStartBar, 1, 'le premier clip reste à l’ancrage');
  assert.equal(byId.get('a')!.targetStartBar, sampleClipEndBar(byId.get('c')!), 'le suivant colle au précédent');
  assert.equal(byId.get('b')!.targetStartBar, sampleClipEndBar(byId.get('a')!), 'et ainsi de suite');
  // Avec un aimant de 4 mesures : chaque clip part d’un multiple de 4, jamais en arrière.
  const aimante = reorderSampleClips(trois, ['a', 'b', 'c'], { snapBars: 4 });
  const placed = ['a', 'b', 'c'].map((id) => aimante.find((c) => c.id === id)!.targetStartBar);
  assert.equal(placed[0], 1, 'l’ancrage est un choix : il n’est pas décalé');
  for (const [i, start] of placed.entries()) {
    if (i === 0) continue;
    assert.equal(start % 4, 0, `départ sur la grille de 4 : M${start}`);
    assert.ok(start >= placed[i - 1] + 1, `jamais de recul entre M${placed[i - 1]} et M${start}`);
  }
  // L'aimant se choisit : les trois valeurs proposées sont les seules, toute autre retombe sur 1.
  // ALC-436 : la liste s'ÉLARGIT (OFF, 1/4, 1/2, puis 1, 4, 8 mesures) — elle reste la source
  // unique des aimants proposés par la règle de mesures.
  assert.deepEqual([...SAMPLE_CLIP_SNAPS], [0, 0.25, 0.5, 1, 4, 8], 'aimants de la règle');
  assert.equal(snapSampleBarToGrid(5, 8), 8);
  assert.equal(snapSampleBarToGrid(8, 8), 8, 'un clip déjà sur la grille n’est pas poussé');
  assert.equal(snapSampleBarToGrid(1, 4), 4);
  // ALC-436 : un aimant INCONNU retombe sur l'aimant strict (1 mesure) — il s'aligne donc comme lui
  // au lieu de ne rien aligner (l'ancien « aucun aimant » confondait l'absence d'aimant et la valeur
  // inconnue ; le mode libre porte maintenant son propre nom : `OFF`).
  assert.equal(snapSampleBarToGrid(3.2, 99), 4, 'aimant inconnu = aimant strict d’une mesure');
  assert.equal(snapSampleBarToGrid(3.2, 1), 4, 'l’aimant « 1 MES » aligne sur la mesure');
  // Identifier inconnu ou dupliqué : ignoré sans casser l'ordre des clips réels, voisins intacts.
  const avecAutreVoie = [...trois, normalizeSampleClip({ ...clip(), id: 'x', stem: 'drums', targetStartBar: 40 })];
  const melange = reorderSampleClips(avecAutreVoie, ['b', 'b', 'zzz', 'a'], { startBar: 2 });
  assert.equal(melange.find((c) => c.id === 'b')!.targetStartBar, 2, 'ancrage explicite respecté');
  assert.equal(melange.find((c) => c.id === 'x')!.targetStartBar, 40, 'un clip non listé n’est pas touché');
  assert.equal(melange.length, avecAutreVoie.length, 'aucun clip perdu');
  assert.deepEqual(reorderSampleClips(trois, []).map((c) => c.id), ['a', 'b', 'c'], 'liste vide = aucune réécriture');
});

test('ALC-432 — compilation : bornes de clips, ordre canonique des registres et coupure écrite', () => {
  const clips = [
    normalizeSampleClip({ ...clip(), id: 'v', stem: 'vocals', targetStartBar: 1, durationBars: 4 }),
    // Deux registres déclarés dans le DÉSORDRE : le repère doit les rendre dans l'ordre du format.
    normalizeSampleClip({ ...clip(), id: 'o', stem: 'other', targetStartBar: 1, durationBars: 4 }),
    normalizeSampleClip({ ...clip(), id: 'd', stem: 'drums', targetStartBar: 1, durationBars: 4 }),
    // Trou de M5 à M8 : le registre suivant ne reprend qu'à M9.
    normalizeSampleClip({ ...clip(), id: 'v2', stem: 'vocals', deck: 'B', targetStartBar: 9, durationBars: 3 }),
  ];
  const score = compileClipsToArrangementScore(clips, { title: 'Test ALC-432', masterBpm: 122.5 });
  assert.equal(score.version, '1.0', 'schéma v1.0');
  assert.equal(score.title, 'Test ALC-432');
  assert.equal(score.masterBpm, 122.5);
  const bars = score.timeline.map((c) => c.bar);
  assert.deepEqual(bars, [...bars].sort((a, b) => a - b), 'repères ordonnés');
  assert.ok(bars.every((b) => b >= 1 && Number.isInteger(b)), 'mesures entières et positives');
  const first = score.timeline[0];
  assert.deepEqual(first.deckA, ['vocals', 'drums', 'other'], 'stems dans l’ordre canonique du format');
  assert.deepEqual(first.deckB, [], 'aucun stem inventé sur la platine B');
  // Fin du bloc M1 : la coupure est ÉCRITE (sinon le repère précédent continuerait de sonner).
  const cut = score.timeline.find((c) => c.bar === 5);
  assert.ok(cut, 'une coupure est écrite à la fin du bloc');
  assert.deepEqual(cut.deckA, [], 'la platine est vidée au trou');
  assert.deepEqual(cut.deckB, []);
  // Fin de séquence : dernier clip closes à M12 (M9 + 3).
  const last = score.timeline[score.timeline.length - 1];
  assert.equal(last.bar, 12);
  assert.deepEqual(last.deckA, []);
  assert.deepEqual(last.deckB, []);
  // Deux repères consécutifs identiques sont fusionnés — aucun repère en double.
  const keys = score.timeline.map((c) => `${c.bar}|${c.deckA.join(',')}|${c.deckB.join(',')}`);
  assert.equal(new Set(keys).size, keys.length);
  for (let i = 1; i < score.timeline.length; i += 1) {
    const prev = score.timeline[i - 1];
    const cur = score.timeline[i];
    assert.ok(
      prev.deckA.join(',') !== cur.deckA.join(',') || prev.deckB.join(',') !== cur.deckB.join(','),
      `repère M${cur.bar} : un changement réel`
    );
  }
});

test('ALC-432 — compilation : clip MUTÉ, dosage en dB et filtre discret traversent la partition', () => {
  const clips = [
    normalizeSampleClip({ ...clip(), id: 'm', muted: true, targetStartBar: 1, durationBars: 4 }),
    normalizeSampleClip({ ...clip(), id: 'g', stem: 'drums', targetStartBar: 1, durationBars: 4, gain: -6 }),
    normalizeSampleClip({
      ...clip(),
      id: 'f',
      stem: 'bass',
      deck: 'B',
      targetStartBar: 1,
      durationBars: 4,
      filter: { type: 'hpf', freqHz: 140 },
    }),
  ];
  // Un clip muté n'écrit RIEN : seul le reste de la séquence compte.
  const solo = compileClipsToArrangementScore([clips[0]], {});
  assert.deepEqual(solo.timeline, [], 'un clip muté laisse un silence, pas un repère');
  const score = compileClipsToArrangementScore(clips, {});
  assert.deepEqual(score.timeline[0].deckA, ['drums'], 'le clip muté ne figure pas');
  assert.equal(score.timeline[0].gainA, -6, 'dosage en dB conservé tel quel');
  assert.equal(score.timeline[0].gainB, undefined, 'aucun gain fabriqué quand le dosage est neutre');
  assert.deepEqual(score.timeline[0].filterB, { type: 'hpf', freqHz: 140 }, 'filtre porté par la platine du clip');
  assert.equal(score.timeline[0].filterA, undefined, 'aucun filtre inventé sur l’autre platine');
  // Le dosage neutre (0 dB) reste ABSENT : un repère n'écrit pas ce qu'il n'a pas décidé.
  assert.equal(compileClipsToArrangementScore([clip()], {}).timeline[0].gainA, undefined);
});

test('ALC-432 — compilation : la partition compilée est ACCEPTÉE par le parseur canonique du moteur', () => {
  const clips = [
    normalizeSampleClip({ ...clip(), id: 'a1', targetStartBar: 1, durationBars: 4, gain: -3 }),
    normalizeSampleClip({ ...clip(), id: 'b1', deck: 'B', stem: 'vocals', targetStartBar: 5, durationBars: 4 }),
  ];
  const score = compileClipsToArrangementScore(clips, { title: 'Séquence', masterBpm: 118, crossfader: 0.25 });
  const verdict = parseAndValidateArrangementScore(serializeArrangementScore(score));
  assert.equal(verdict.ok, true, `partition refusée par le parseur : ${verdict.ok ? '' : verdict.error}`);
  assert.equal(verdict.score.timeline.length, score.timeline.length, 'aucun repère perdu au passage');
  assert.equal(verdict.score.title, 'Séquence');
  assert.equal(verdict.score.masterBpm, 118);
  assert.equal(verdict.score.crossfader, 0.25);
  // Sans clip : aucune partition inventée (timeline vide, donc refusée à l'import — c'est voulu).
  assert.deepEqual(compileClipsToArrangementScore([], {}).timeline, []);
  assert.equal(parseAndValidateArrangementScore(serializeArrangementScore(compileClipsToArrangementScore([], {}))).ok, false);
});

test('ALC-432 — compilation : l’en-tête scellé de la partition de référence est CONSERVÉ', () => {
  const base: MashupArrangementScore = {
    version: '1.0',
    title: 'Partition scellée',
    masterBpm: 124,
    crossfader: 0.5,
    eq: { duckTarget: 'A.other', duckFreqHz: 2000, duckGainDb: -3, duckQ: 1.2, hpfHz: { A: 115, B: 115 } },
    deckA: { role: 'rhythm', startBar: 1 },
    deckB: { role: 'vocal', startBar: 1, entryBar: 5, sourceStartBar: 3 },
    timeline: [{ bar: 1, deckA: ['other'], deckB: [] }],
  };
  const score = compileClipsToArrangementScore([clip({ targetStartBar: 1, durationBars: 4 })], { base });
  assert.deepEqual(score.eq, base.eq, 'le réglage EQ scellé traverse la compilation');
  assert.deepEqual(score.deckB, base.deckB, 'le calage de source de la platine B est conservé');
  assert.deepEqual(score.deckA, base.deckA);
  assert.equal(score.title, base.title, 'titre conservé quand l’éditeur n’en donne pas');
  assert.equal(score.masterBpm, 124, 'BPM de la partition de référence');
  // Seule la timeline est remplacée : un repère d'ouverture M1 et la coupure de fin M5.
  assert.equal(score.timeline.length, 2, 'seule la timeline est remplacée');
  assert.equal(score.timeline[0].bar, 1);
  assert.deepEqual(score.timeline[0].deckA, ['vocals']);
  assert.equal(score.timeline[1].bar, 5, 'la séquence se referme sur une coupure écrite');
  assert.deepEqual(score.timeline[1].deckA, []);
  // Sans référence, RIEN n'est inventé : ni rôle de platine, ni EQ.
  const nu = compileClipsToArrangementScore([clip()], {});
  assert.equal(nu.deckA, undefined, 'aucun rôle inventé');
  assert.equal(nu.deckB, undefined);
  assert.equal(nu.eq, undefined, 'aucun EQ inventé');
});

test('ALC-432 — aller-retour : une partition rechargée dans l’éditeur se recompile à l’identique', () => {
  const clips = [
    normalizeSampleClip({ ...clip(), id: 'a1', stem: 'vocals', targetStartBar: 1, durationBars: 4 }),
    normalizeSampleClip({ ...clip(), id: 'a2', stem: 'drums', targetStartBar: 1, durationBars: 4, gain: -2.5 }),
    normalizeSampleClip({ ...clip(), id: 'a3', stem: 'vocals', targetStartBar: 5, durationBars: 2 }),
    normalizeSampleClip({ ...clip(), id: 'b1', deck: 'B', stem: 'other', targetStartBar: 3, durationBars: 6 }),
  ];
  const once = compileClipsToArrangementScore(clips, { title: 'Aller-retour', masterBpm: 120 });
  const back = sampleClipsFromArrangementScore(once);
  const twice = compileClipsToArrangementScore(back, { base: once });
  const structural = (s: { timeline: { bar: number; deckA: string[]; deckB: string[]; gainA?: number; gainB?: number }[] }) =>
    s.timeline.map((c) => `${c.bar}:${c.deckA.join('+')}|${c.deckB.join('+')}@${c.gainA ?? 0}/${c.gainB ?? 0}`);
  assert.deepEqual(structural(twice), structural(once), 'la séquence relue rejoue exactement la même partition');
  assert.equal(back.length, 3, 'une plage sonnante par voie et par état');
  // Propriété du format, verrouillée ici : deux plages VOISINES de même registre ET de même dosage
  // se relisent en UNE seule plage (la partition ne porte pas l'identité d'un clip). Les bornes
  // restent donc celles de la partition, pas celles de la sélection d'édition.
  const vocalsA = back.filter((c) => c.deck === 'A' && c.stem === 'vocals');
  assert.equal(vocalsA.length, 1, 'les deux plages de voix joignables ont fusionné');
  assert.equal(vocalsA[0].targetStartBar, 1);
  assert.equal(vocalsA[0].durationBars, 6, 'M1 → M7');
  assert.ok(back.some((c) => c.deck === 'B' && c.stem === 'other' && c.targetStartBar === 3 && c.durationBars === 6));
  // Une plage MUTÉE n'existe pas dans le format : elle revient en TROU, et c'est assumé.
  const muteScore = compileClipsToArrangementScore(clips, {});
  const relecture = sampleClipsFromArrangementScore(muteScore, { idPrefix: 'x' });
  assert.ok(relecture.every((c) => !c.muted), 'aucun clip muté n’est fabriqué à partir d’un silence');
  assert.ok(relecture.every((c) => c.sourceStartBar === c.targetStartBar), 'source identitaire (le format n’en porte pas)');
  assert.deepEqual(sampleClipsFromArrangementScore(null), [], 'aucune partition = aucune piste');
});

test('ALC-432 — mesure d’un nombre de mesures depuis une durée : bornée et neutre', () => {
  // 4 temps par mesure : 60 s à 120 BPM = 30 mesures.
  assert.equal(sampleClipBarsFromSeconds(60, 120), 30);
  assert.equal(sampleClipBarsFromSeconds(0, 120), SAMPLE_CLIP_LIMITS.defaultBars, 'durée inconnue = repli, jamais 0');
  assert.equal(sampleClipBarsFromSeconds(Number.NaN, 120), SAMPLE_CLIP_LIMITS.defaultBars);
  assert.equal(sampleClipBarsFromSeconds(600, 0), SAMPLE_CLIP_LIMITS.defaultBars, 'tempo inconnu = repli');
  assert.equal(sampleClipBarsFromSeconds(1e9, 200), SAMPLE_CLIP_LIMITS.maxBars, 'plafonné');
  assert.equal(sampleClipBarsFromSeconds(0.001, 120), SAMPLE_CLIP_LIMITS.minBars, 'jamais sous une mesure');
});

test('ALC-432 — éditeur de samples : contrat de structure de la modale', () => {
  // Ouvre/ferme piloté par le parent, comme les autres tiroirs du projet.
  assert.ok(MODAL.includes("let { open = $bindable(false) }: { open: boolean } = $props();"), 'prop `open` bindable');
  assert.match(MODAL, /role="dialog"[\s\S]{0,400}?aria-modal="true"/, 'surcouche de dialogue');
  assert.match(MODAL, /e\.key === 'Escape'[\s\S]{0,80}?closeModal\(\)/, 'Échap referme');
  // Les deux sous-fenêtres du ticket : sélection/découpe ET ordonnancement.
  assert.ok(MODAL.includes('STEM_CONFIG'), 'libellés et glyphes viennent de la table des registres (ALC-356)');
  assert.ok(MODAL.includes('data-testid={`sample-track-${lane.key}`}'), 'une frise par voie');
  assert.ok(MODAL.includes('data-testid={`sample-clip-${clip.id}`}'), 'chaque clip est une cible');
  // ALC-445 : le déplacement se fait au POINTEUR (capture + ligne d'atterrissage en direct).
  // ALC-448 : le glisser d'un clip cède la place au geste de PLAGE quand c'est lui qu'on a choisi
  // (outil PLAGE, ou Maj enfoncée) — le reste du temps, c'est toujours le pointeur qui déplace le clip.
  assert.ok(
    MODAL.includes('onpointerdown={(e) => { if (tool === \'plage\' || e.shiftKey) return; beginClipDrag(e, clip); }}') &&
      MODAL.includes('(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);'),
    'glisser-déposer des clips à la souris',
  );
  // ALC-437 : le glisser-déposer REMPLACE les touches « monter / descendre » — un clip change de voie.
  // ALC-448 : la même fin de geste referme la PLAGE et le déplacement — un seul relâchement, deux gestes servis.
  assert.ok(
    MODAL.includes('onpointerup={(e) => {') &&
      MODAL.includes('endRange();') &&
      MODAL.includes('endClipDrag(e);') &&
      MODAL.includes('function placeClip('),
    'déplacement vers une autre voie (la piste sous le pointeur décide)',
  );
  // ALC-440 : un clip se POSE à la mesure annoncée (voie = axe), il n’est plus rangé dans une file.
  assert.ok(MODAL.includes('function placeClip(') && MODAL.includes('snapSampleBarToGrid(Math.max(1, Math.min(maxBar, bar)), snap)'), 'placement libre borné, aimant appliqué');
  assert.ok(MODAL.includes('function startTrim(') && MODAL.includes('class="egrip l"'), 'poignées de rognage');
  assert.ok(MODAL.includes('duplicateClip') && MODAL.includes('removeClip') && MODAL.includes('toggleMute'), 'renommer, dupliquer, muter, supprimer');
  assert.ok(MODAL.includes("setFilterType(selected, kind as 'none' | 'hpf' | 'lpf')"), 'filtre HPF / LPF discret');
  assert.ok(MODAL.includes('bind:value={selected.label}'), 'renommage du clip');
  // Outil Couper + aimant choisi parmi les valeurs de la loi.
  // ALC-448 : un TROISIÈME outil s'ajoute (PLAGE) — la coupe au clic reste le mode par défaut.
  assert.ok(MODAL.includes("tool = $state<'coupe' | 'selection' | 'plage'>('coupe')"), 'outil Couper au clic');
  assert.ok(MODAL.includes('{#each SAMPLE_CLIP_SNAPS as s (s)}'), 'aimant 1 / 4 / 8 mesures issu de la loi');
  // ALC-440 : la vue ne recolle plus les voies (elle POSE chaque clip) — l'intention demeure : les
  // décisions passent par les lois pures, jamais par une seconde implémentation dans la vue.
  assert.ok(
    MODAL.includes('splitSampleClipAtBar(') &&
      MODAL.includes('snapSampleBarToGrid(') &&
      MODAL.includes('mergeSampleClipWithNext(') &&
      MODAL.includes('sampleClipBlocksFrom('),
    'la loi pure est appelée, pas réécrite',
  );
  assert.ok(!MODAL.includes('function splitSample') && !MODAL.includes('function reorderSample'), 'aucune seconde loi dans la vue');
  // Pré-écoute : la sélection est jouée puis l'état rendu tel quel.
  // ALC-436 : la pré-écoute de la coupe part de la LAME — la mesure de source est décalée de l'écart
  // de séquence, borné à la fenêtre du clip : l'audition est toujours adressée à la source.
  assert.ok(MODAL.includes('mixerStore.arrangementSourceSecAtBar(deck, clip.sourceStartBar + offsetBar)'), 'pré-écoute adressée à la source');
  assert.ok(MODAL.includes('previewWasMode'), 'transport rendu tel quel après la pré-écoute');
  assert.ok(MODAL.includes('for (const stem of previewTouched)'), 'les mutes du DJ sont rendus tels quels');
  // Application : le SEUL chemin d'écriture est l'import de partition du store.
  assert.ok(MODAL.includes('mixerStore.importArrangementScoreText(compiledJson)'), 'APPLIQUER passe par le store');
  assert.ok(MODAL.includes('mixerStore.activeArrangementScore'), 'la partition active sert de référence');
  assert.ok(!/activeArrangementScore\s*=/.test(MODAL), 'la vue n’écrit jamais la partition à la main');
  assert.ok(MODAL.includes('APPLIQUER AU BEATGRID') && MODAL.includes('COPIER LE JSON'), 'les deux actions du ticket');
  assert.ok(MODAL.includes('sampleClipsFromVocalSegments('), 'découpe automatique par la loi pure');
  assert.ok(MODAL.includes('navigator.clipboard.writeText(compiledJson)'), 'copie du JSON compilé');
});

test('ALC-432 — éditeur de samples : a11y, charte Venezia et plancher typographique', () => {
  // Surface de découpe : le rôle interactif exigé pour un élément portant un geste (règle du dépôt).
  assert.ok(MODAL.includes('role="slider"'), 'la frise est un curseur accessible');
  assert.ok(MODAL.includes('aria-valuemin={1}') && MODAL.includes('aria-valuemax={totalBars}') && MODAL.includes('aria-valuenow={cursorOf(lane.key)}'), 'bornes et valeur annoncées');
  assert.ok(MODAL.includes("e.key === 'ArrowRight'") && MODAL.includes("e.key === 'ArrowLeft'"), 'flèches = déplacement du curseur');
  assert.ok(MODAL.includes("e.key === 'Enter' || e.key === ' '"), 'Entrée / Espace = coupe au curseur');
  assert.equal((MODAL.match(/material-symbols-outlined/g) ?? []).length >= 12, true, 'icônes Material Symbols');
  // La charte se vérifie sur la PROPRIÉTÉ rendue, pas sur le nom de l’utilitaire qui la portait avant.
  assert.ok(MODAL.includes('font-variant-numeric: tabular-nums') && MODAL.includes('white-space: nowrap'), 'chiffres tabulaires + valeurs insécables');
  for (const hex of ['#edbf7a', '#4f4539', '#17120f', '#201a17', '#10b981', '#34d399']) {
    assert.ok(MODAL.includes(hex), `charte Venezia : ${hex}`);
  }
  assert.ok(MODAL.includes('prefers-reduced-motion'), 'mouvement réduit respecté');
  assert.ok(MODAL.includes('108,196,255') || MODAL.includes('#6cc4ff'), 'canal B de la charte présent');
  // ALC-436 : le plancher du projet est 9 px pour le CHROME (repères de règle, lame, badge de fondu)
  // et 11 px pour le CONTENU. Sous 9 px rien n'est admis.
  assert.deepEqual(MODAL.match(/text-\[[6-8]px\]/g) ?? [], [], 'plancher utilitaire');
  assert.deepEqual(MODAL.match(/font-size: [6-8]px/g) ?? [], [], 'plancher CSS');
  assert.ok(/font-size: 11px/.test(MODAL), 'le contenu (clip, champs) reste au plancher de 11 px');
  // ALC-436 : la largeur d'une mesure n'est plus figée — elle vient du ZOOM (`pxPerBar`), et la feuille
  // la reçoit par `--vz-px-bar` avec 14 px de repli : une seule mesure pour la règle, les pistes et les clips.
  assert.ok(MODAL.includes("const pxPerBar = $derived("), 'pas de mesure calculé par le zoom');
  assert.ok(MODAL.includes('style="--pm:{pxPerBar}px'), 'pas de mesure transmis à la feuille');
  assert.ok(MODAL.includes('transparent 1px var(--pm, 14px)'), 'les pistes suivent le même pas');
  assert.ok(!MODAL.includes('PX_PER_BAR}'), 'plus aucun pas de mesure figé dans la géométrie');
  // Aucune dépendance nouvelle, aucun Rust, aucun accès réseau.
  assert.ok(!/from '\$lib\/ipc|invoke\(|fetch\(/.test(MODAL), 'aucun appel IPC ni réseau ajouté');
});

test('ALC-432 — la touche ÉDITER SAMPLES entre dans le pupitre Mashup sans hauteur ajoutée', () => {
  assert.ok(BEATGRID.includes("import SampleEditorModal from './SampleEditorModal.svelte';"), 'la modale est importée (aucun composant orphelin)');
  assert.ok(BEATGRID.includes('let sampleEditorOpen = $state(false);'), 'état d’ouverture local');
  assert.ok(BEATGRID.includes('<SampleEditorModal bind:open={sampleEditorOpen} />'), 'montage en surcouche');
  assert.ok(BEATGRID.includes('>ÉDITER SAMPLES</VzKey>'), 'libellé du ticket');
  assert.ok(BEATGRID.includes('onclick={() => (sampleEditorOpen = true)}'), 'la touche ouvre l’éditeur');
  assert.ok(BEATGRID.includes('icon="content_cut"'), 'glyphe Material Symbols');
  assert.ok(BEATGRID.includes("reason=\"Séparer d'abord les stems (extraction IA) d'une platine\""), 'désactivation expliquée');
  // La touche vit dans la rangée d'actions du panneau Mashup : même grille qu'avant, une colonne de plus.
  const mashupAt = BEATGRID.indexOf("id=\"vz-panel-mashup\"");
  const cuesAt = BEATGRID.indexOf("id=\"vz-panel-cues\"");
  const buttonAt = BEATGRID.indexOf('>ÉDITER SAMPLES</VzKey>');
  assert.ok(mashupAt > 0 && buttonAt > mashupAt && buttonAt < cuesAt, 'dans l’onglet Mashup & IA');
  const row = BEATGRID.slice(BEATGRID.lastIndexOf('<div class="grid grid-cols-', buttonAt), buttonAt);
  assert.ok(row.includes('grid-cols-[1.55fr_1fr]'), 'une seule rangée, deux colonnes');
  assert.ok(!row.includes('grid-cols-2'), 'aucune seconde rangée créée pour la touche');
});
