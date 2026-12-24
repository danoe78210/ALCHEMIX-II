// ALC-436 : précision de découpe dans l'éditeur d'échantillons — lois pures de l'aimant sous-mesure,
// de la position annoncée par la lame (Mxx.t / ss.ms), de la conservation EXACTE de la durée totale
// après découpe, de la fusion de fragments contigus, du bornage des fondus anti-clic et du tracé de
// l'enveloppe d'un clip.
// Lancement : node --import ./tests/loader.mjs --test tests/alc436.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SAMPLE_CLIP_LIMITS,
  SAMPLE_CLIP_SNAPS,
  SAMPLE_CLIP_SNAP_LABELS,
  SAMPLE_CLIP_ZOOMS,
  SAMPLE_CLIP_ZOOM_LABELS,
  sampleClipZoom,
  sampleClipSnap,
  sampleClipFade,
  snapSampleBarToGrid,
  normalizeSampleClip,
  splitSampleClipAtBar,
  sampleClipEndBar,
  sampleClipRange,
  sampleClipSecondsAtBar,
  sampleClipSecondsText,
  sampleClipPositionText,
  sequenceBarForSourceBar,
  mergeSampleClipWithNext,
  sampleClipEnvelopeSamples,
  arrangementBarSeconds,
  type SampleClip,
} from '$lib/audio/stemMix';

const BPM = 120; // 1 mesure = 2 s : les valeurs attendues se lisent à l'œil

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

test('ALC-436 — aimant élargi : OFF, 1/4, 1/2, 1, 4, 8 mesures', () => {
  assert.deepEqual([...SAMPLE_CLIP_SNAPS], [0, 0.25, 0.5, 1, 4, 8]);
  assert.deepEqual(SAMPLE_CLIP_SNAPS.map((s) => SAMPLE_CLIP_SNAP_LABELS[s]), ['OFF', '1/4', '1/2', '1 MES', '4 MES', '8 MES']);
  // Valeur inconnue → aimant strict, jamais un aimant inventé.
  assert.equal(sampleClipSnap(3), 1);
  assert.equal(sampleClipSnap(0), 0);
  // Sous-mesure : le quart et le demi ramènent sur le multiple AU-DESSUS, jamais en arrière.
  assert.equal(snapSampleBarToGrid(1.1, 0.25), 1.25);
  assert.equal(snapSampleBarToGrid(1.26, 0.25), 1.5);
  assert.equal(snapSampleBarToGrid(1.1, 0.5), 1.5);
  assert.equal(snapSampleBarToGrid(3.02, 0.5), 3.5);
  // La mesure reste bornée en bas (jamais avant M1).
  assert.equal(snapSampleBarToGrid(0.4, 0.25), 1);
  assert.equal(snapSampleBarToGrid(-3, 0), 1);
  // AIMANT DÉSACTIVÉ : la position est conservée au millième — c'est tout l'intérêt du mode OFF.
  assert.equal(snapSampleBarToGrid(6.3137, 0), 6.314);
  assert.equal(snapSampleBarToGrid(12.0004, 0), 12);
  // Et l'aimant entier historique ne bouge pas (aucune régression du comportement avant ALC-436).
  assert.equal(snapSampleBarToGrid(4.2, 1), 5);
  assert.equal(snapSampleBarToGrid(5, 4), 8);
});

test('ALC-436 — zooms de l’éditeur et libellés uniques', () => {
  assert.deepEqual([...SAMPLE_CLIP_ZOOMS], ['global', 32, 16, 8, 4, 2]);
  assert.deepEqual(SAMPLE_CLIP_ZOOMS.map((z) => SAMPLE_CLIP_ZOOM_LABELS[z]), ['GLOBAL', '32 MES', '16 MES', '8 MES', '4 MES', '2 MES']);
  assert.equal(sampleClipZoom(16), 16);
  assert.equal(sampleClipZoom('32'), 'global', 'une valeur textuelle n’est pas un zoom');
  assert.equal(sampleClipZoom(null), 'global');
});

test('ALC-436 — position annoncée par la lame : Mxx.t et ss.ms, sur la mesure de l’exécution', () => {
  // La mesure dure 2 s à 120 BPM : M3 = 4 s, M3.5 (milieu de mesure) = 5 s.
  assert.equal(arrangementBarSeconds(BPM), 2);
  assert.equal(sampleClipSecondsAtBar(1, BPM), 0);
  assert.equal(sampleClipSecondsAtBar(3, BPM), 4);
  assert.equal(sampleClipSecondsAtBar(3.5, BPM), 5);
  const pos = sampleClipPositionText(3.5, BPM);
  assert.equal(pos.measure, 'M3.50', 'mesure + temps décimal');
  assert.equal(pos.seconds, '0:05.000');
  assert.equal(pos.beat, 3);
  // Le libellé de position ne dépend QUE de la loi de secondes (aucun arrondi d'affichage divergent).
  assert.equal(sampleClipPositionText(3.5, BPM).seconds, sampleClipSecondsText(sampleClipSecondsAtBar(3.5, BPM)));
  // Quart de mesure = 0,5 s à 120 BPM : la précision demandée par l'aimant 1/4 est lisible.
  assert.equal(sampleClipPositionText(3.25, BPM).seconds, '0:04.500');
  assert.equal(sampleClipPositionText(3.25, BPM).measure, 'M3.25');
  // Au-delà d'une minute, le format reste stable (m:ss.mmm).
  assert.equal(sampleClipSecondsText(125.5), '2:05.500');
  // Origine décalée (partition qui démarre à M17) : le temps se compte depuis l'origine.
  assert.equal(sampleClipSecondsAtBar(17, BPM, 17), 0);
  assert.equal(sampleClipPositionText(19, BPM, 17).measure, 'M3.00');
  // Valeurs non finies : jamais de NaN dans l'affichage.
  assert.equal(sampleClipSecondsText(Number.NaN), '0:00.000');
  assert.equal(sampleClipSecondsAtBar(Number.NaN, BPM), 0);
});

test('ALC-436 — la découpe CONSERVE la durée totale, même en sous-mesure', () => {
  for (const cut of [2, 2.25, 3.5, 6.751]) {
    const src = clip({ durationBars: 8, sourceStartBar: 1, targetStartBar: 1 });
    const parts = splitSampleClipAtBar(src, cut);
    assert.equal(parts.length, 2, `découpe en deux morceaux à M${cut}`);
    const total = parts.reduce((sum, c) => sum + c.durationBars, 0);
    assert.equal(total, src.durationBars, 'durée totale conservée au millième');
    // Les deux morceaux se SUIVENT, dans la source comme dans la séquence : aucun trou, aucun recouvrement.
    assert.equal(parts[0].sourceStartBar, src.sourceStartBar);
    assert.equal(parts[1].sourceStartBar, parts[0].sourceStartBar + parts[0].durationBars);
    assert.equal(parts[1].targetStartBar, sampleClipEndBar(parts[0]));
    assert.equal(parts[1].sourceStartBar + parts[1].durationBars, src.sourceStartBar + src.durationBars);
    // Le second morceau garde le deck, le registre, le dosage et les fondus du premier.
    assert.equal(parts[1].deck, src.deck);
    assert.equal(parts[1].stem, src.stem);
    assert.equal(parts[1].gain, src.gain);
  }
  // Une coupe trop près d'un bord est REFUSÉE (plancher du modèle) : le clip reste entier.
  const src = clip({ durationBars: 8 });
  assert.equal(splitSampleClipAtBar(src, src.sourceStartBar).length, 1);
  assert.equal(splitSampleClipAtBar(src, src.sourceStartBar + 0.1).length, 1);
  assert.equal(splitSampleClipAtBar(src, src.sourceStartBar + 8).length, 1);
  assert.equal(splitSampleClipAtBar(src, Number.NaN).length, 1);
});

test('ALC-436 — fusion : seulement des fragments CONTIGUS, durée totale conservée', () => {
  const a = clip({ id: 'a', durationBars: 4, sourceStartBar: 1, targetStartBar: 1 });
  const b = clip({ id: 'b', durationBars: 2, sourceStartBar: 5, targetStartBar: 5 });
  const out = mergeSampleClipWithNext([a, b], 'a');
  assert.equal(out.mergedId, 'a');
  assert.equal(out.reason, '');
  assert.equal(out.clips.length, 1, 'les deux fragments n’en font plus qu’un');
  assert.equal(out.clips[0].durationBars, 6, 'durée totale conservée');
  assert.equal(out.clips[0].sourceStartBar, 1, 'la source du premier fragment est conservée');
  // Un trou (ou un autre clip) interdit la fusion : refus EXPLIQUÉ, liste inchangée.
  const c = clip({ id: 'c', durationBars: 2, sourceStartBar: 11, targetStartBar: 11 });
  const refuse = mergeSampleClipWithNext([a, b, c], 'b');
  assert.equal(refuse.mergedId, null);
  assert.match(refuse.reason, /contigu/i);
  assert.equal(refuse.clips.length, 3, 'aucune perte de clip sur un refus');
  // Un registre (ou une platine) différent n'est jamais fusionné.
  const other = clip({ id: 'd', deck: 'B', durationBars: 4, sourceStartBar: 5, targetStartBar: 5 });
  const cross = mergeSampleClipWithNext([a, other], 'a');
  assert.equal(cross.mergedId, null);
  assert.equal(cross.clips.length, 2);
  // Refus au-delà de la borne du modèle.
  const big = clip({ id: 'e', durationBars: SAMPLE_CLIP_LIMITS.maxBars, targetStartBar: 1 });
  const big2 = clip({ id: 'f', durationBars: 4, sourceStartBar: SAMPLE_CLIP_LIMITS.maxBars + 1, targetStartBar: SAMPLE_CLIP_LIMITS.maxBars + 1 });
  assert.equal(mergeSampleClipWithNext([big, big2], 'e').mergedId, null);
});

test('ALC-436 — fondus anti-clic bornés, et reportés dans la plage du clip', () => {
  assert.equal(SAMPLE_CLIP_LIMITS.minFadeMs, 0);
  assert.ok(SAMPLE_CLIP_LIMITS.maxFadeMs > 0 && SAMPLE_CLIP_LIMITS.maxFadeMs <= 500);
  assert.equal(sampleClipFade(undefined), 0, 'champ absent = coupe franche');
  assert.equal(sampleClipFade(-40), 0);
  assert.equal(sampleClipFade(1e6), SAMPLE_CLIP_LIMITS.maxFadeMs, 'borné au maximum');
  assert.equal(sampleClipFade(12.345), 12.35, 'deux décimales');
  // La normalisation range le fondu et n'écrit pas un zéro inutile dans le clip.
  const withFades = normalizeSampleClip({ ...clip(), fadeInMs: 500, fadeOutMs: 30 });
  assert.equal(withFades.fadeInMs, SAMPLE_CLIP_LIMITS.maxFadeMs);
  assert.equal(withFades.fadeOutMs, 30);
  const none = normalizeSampleClip({ ...clip(), fadeInMs: 0 });
  assert.equal(none.fadeInMs, undefined, 'aucun fondu inutile conservé');
  // La plage expose les deux lectures de l'inspecteur : mesures et secondes, cohérentes entre elles.
  const range = sampleClipRange(clip({ durationBars: 8, targetStartBar: 5 }), BPM);
  assert.equal(range.startBar, 5);
  assert.equal(range.endBar, 13);
  assert.equal(range.startSeconds, 8);
  assert.equal(range.endSeconds, 24);
  assert.equal(range.durationSeconds, 16);
  assert.equal(range.endSeconds - range.startSeconds, sampleClipRange(clip({ durationBars: 8, targetStartBar: 5 }), BPM).durationSeconds);
});

test('ALC-436 — repères de phrase sur la règle : la mesure de SÉQUENCE du clip qui l’entend', () => {
  const clips = [clip({ id: 'a', sourceStartBar: 9, durationBars: 8, targetStartBar: 1 })];
  // M9 de la source est le début du clip → M1 de la séquence ; M13 → M5.
  assert.equal(sequenceBarForSourceBar(clips, 'A', 9), 1);
  assert.equal(sequenceBarForSourceBar(clips, 'A', 13), 5);
  // Hors du clip : aucune position inventée.
  assert.equal(sequenceBarForSourceBar(clips, 'A', 8), null);
  assert.equal(sequenceBarForSourceBar(clips, 'A', 17), null);
  assert.equal(sequenceBarForSourceBar(clips, 'A', Number.NaN), null);
  // L'autre platine n'est pas concernée par ce clip-ci.
  assert.equal(sequenceBarForSourceBar(clips, 'B', 13), null);
});

test('ALC-436 — enveloppe d’un clip : bornée, normalisée, et repli propre sans signal', () => {
  const env = new Float32Array([0, 0.2, 0.4, 0.8, 0.3, 0.1, 0.9, 1]);
  const samples = sampleClipEnvelopeSamples(env, clip({ sourceStartBar: 1, durationBars: 8 }), {
    bpm: BPM,
    sourceSeconds: 16,
    samples: 4,
  });
  assert.equal(samples.length, 4);
  assert.ok(samples.every((v) => v >= 0 && v <= 1), 'crêtes normalisées 0..1');
  assert.ok(Math.max(...samples) > 0.5, 'le signal est bien lu');
  // Fenêtre PARTIELLE : les crêtes restent dans la plage lue.
  const half = sampleClipEnvelopeSamples(env, clip({ sourceStartBar: 1, durationBars: 4 }), {
    bpm: BPM,
    sourceSeconds: 16,
    samples: 8,
  });
  assert.equal(half.length, 8);
  assert.ok(half.every((v) => v <= 1));
  // Repli : sans enveloppe (stems non séparés) ou sans durée de source → AUCUN échantillon inventé.
  assert.deepEqual(sampleClipEnvelopeSamples(null, clip(), { bpm: BPM, sourceSeconds: 16 }), []);
  assert.deepEqual(sampleClipEnvelopeSamples(new Float32Array(0), clip(), { bpm: BPM, sourceSeconds: 16 }), []);
  assert.deepEqual(sampleClipEnvelopeSamples(env, clip(), { bpm: BPM, sourceSeconds: 0 }), []);
  // Un clip au-delà de la source ne lit pas hors bornes (aucun NaN, aucune exception).
  const beyond = sampleClipEnvelopeSamples(env, clip({ sourceStartBar: 400, durationBars: 8 }), {
    bpm: BPM,
    sourceSeconds: 16,
    samples: 6,
  });
  assert.equal(beyond.length, 6);
  assert.ok(beyond.every((v) => Number.isFinite(v) && v >= 0 && v <= 1));
});

const MODAL = readFileSync(fileURLToPath(new URL('../src/lib/components/SampleEditorModal.svelte', import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const CSS = MODAL.slice(MODAL.indexOf('<style>'));
const MARKUP = MODAL.slice(MODAL.lastIndexOf('</script>'), MODAL.indexOf('<style>'));

test('ALC-436 — la vue : zoom, règle graduée, lame suivie, enveloppes et inspecteur de précision', () => {
  // 1. Rails : zoom issu de la LOI (aucune variante écrite dans la vue) et aimants libellés au dictionnaire.
  // ALC-463 : le rail de cinq boutons de zoom a disparu (redondant avec la molette et la fenêtre
  // panoramique). Le zoom reste celui du projet, et la vue dit lequel est actif.
  assert.ok(!MARKUP.includes('sample-zoom-'), 'plus de rail de boutons de zoom');
  assert.ok(MODAL.includes("Zoom · {zoom === 'global' ? 'GLOBAL' : `${zoom} mesures`}"), 'la fenêtre panoramique ANNONCE le zoom actif');
  assert.ok(MARKUP.includes('{#each SAMPLE_CLIP_SNAPS as s (s)}'), 'rail d’aimant alimenté par la loi');
  assert.ok(MARKUP.includes('{SAMPLE_CLIP_SNAP_LABELS[s]}'), 'libellés d’aimant du dictionnaire');
  assert.ok(MARKUP.includes('onclick={() => setSnap(s)}'), 'le rail d’aimant pilote l’état');
  // 2. Règle graduée PAR le zoom : subdivisions et numérotation décidées par le pas de mesure.
  assert.ok(MODAL.includes('const pxPerBar = $derived('), 'pas de mesure = largeur mesurée / fenêtre du zoom');
  assert.ok(MODAL.includes('bind:clientWidth={trackWidth}'), 'largeur MESURÉE, jamais devinée');
  assert.ok(MODAL.includes('const sub = pxPerBar >= 56 ? 0.25 : pxPerBar >= 22 ? 1 : 2;'), 'gradation selon le zoom');
  assert.ok(MODAL.includes('style="--pm:{pxPerBar}px'), 'le pas de mesure est transmis à la feuille');
  assert.ok(CSS.includes('transparent 1px var(--pm, 14px)'), 'une seule largeur pour la règle et les pistes');
  // 3. Repères V1 / V2 sur la règle : ramenés par le clip qui les fait entendre (même axe que les pistes).
  assert.ok(MODAL.includes('sequenceBarForSourceBar(clips, deck, srcBar)'), 'les repères de phrase passent par la loi');
  assert.ok(MARKUP.includes('class="erphrase"'), 'les repères sont peints SUR la règle');
  // 4. Lame de coupe : posée au pointeur, affichée avec sa position (Mxx.t + ss.ms), et la coupe qui va avec.
  assert.ok(MODAL.includes('function bladeFromEvent('), 'la lame suit le pointeur');
  assert.ok(MODAL.includes('sampleClipPositionText(bladeBar, seqBpm)'), 'position de la lame par la loi');
  assert.ok(MARKUP.includes('data-testid="sample-blade-tip"'), 'aperçu du point de coupe');
  assert.ok(MARKUP.includes('COUPER AU CURSEUR') && MARKUP.includes('onclick={cutAtBlade}'), 'coupe au curseur branchée');
  assert.ok(MODAL.includes('const bladeTarget = $derived(bladeClip ?? selected);'), 'cible = clip sous la lame, sinon sélection');
  // 5. Enveloppes DANS les clips (repli explicite) + fondus visibles sur le clip.
  assert.ok(MODAL.includes('sampleClipEnvelopeSamples(env, clip'), 'enveloppes tracées par la loi pure');
  assert.ok(MARKUP.includes('class="eenv" data-d={clip.deck}'), 'enveloppe par platine');
  assert.ok(CSS.includes(".eclip[data-d='A'] .eenv path") && CSS.includes(".eclip[data-d='B'] .eenv path"), 'émeraude pour A, bleu pour B');
  assert.ok(MARKUP.includes('class="eflat"'), 'repli discret sans enveloppe');
  assert.ok(MARKUP.includes('class="efade"'), 'les fondus s’affichent sur le clip');
  // 6. Inspecteur : les six contrôles de précision demandés, plus la pré-écoute de la coupe et la fusion.
  for (const id of ['sample-prec-start', 'sample-prec-end', 'sample-prec-source', 'sample-fade-in', 'sample-fade-out', 'sample-preview-join', 'sample-clip-merge']) {
    assert.ok(MARKUP.includes(`data-testid="${id}"`), `contrôle présent : ${id}`);
  }
  assert.ok(MARKUP.includes("M{selectedRange?.startBar} · {sampleClipSecondsText(selectedRange?.startSeconds ?? 0)}"), 'début en mesures ET secondes');
  assert.ok(MODAL.includes("oninput={(e) => setFade('fadeInMs'") && MODAL.includes("oninput={(e) => setFade('fadeOutMs'"), 'les deux fondus sont réglables');
  assert.ok(MODAL.includes('function mergeSelected(') && MODAL.includes('mergeSampleClipWithNext(clips, selected.id)'), 'fusion par la loi pure');
  // ALC-463 : les trois pré-écoutes sont fusionnées en « ÉCOUTER AUTOUR » (une fonction, un bouton).
  assert.ok(MODAL.includes('function previewJoin(') && MODAL.includes('ÉCOUTER AUTOUR'), 'pré-écoute autour du bord présente');
  // 7. Aucune loi réécrite dans la vue, et le panneau reste borné (charte : pas de débordement de page).
  for (const interdit of ['function splitSample', 'function normalizeSample', 'function snapSampleBar', 'function mergeSampleClipWithNext']) {
    assert.ok(!MODAL.includes(interdit), `aucune seconde loi dans la vue : ${interdit}`);
  }
  // ALC-437 : la modale devient une VUE plein écran — pas de débordement de page, tout tient dans la vue.
  assert.ok(CSS.includes('position: fixed') && CSS.includes('inset: 0'), 'surcouche plein écran');
  // ALC-455-7 : la rangée d'outils n'est plus FIGÉE à 40 px — sous `overflow: hidden` elle élaguait en
  // silence son tiers droit (ALIGNER B SUR A-DÉBUT et CADRER B DANS [A-DÉBUT, A-FIN] tombaient à
  // x≈2146 pour 1920 px visibles). Elle est désormais SOUPLE et se replie ; les barres d'identité et
  // de pied gardent leur hauteur.
  // ALC-456 : la ligne du CORPS passe de `1fr` à `minmax(0, 1fr)` — `1fr` laisse une piste grandir au-delà
  // de sa cellule (min-content), donc le panneau central dépassait le cadre et les voies basses étaient
  // rognées par le viewport au lieu de défiler dans `.elanes`. Le corps est désormais BORNÉ.
  // ALC-458 : contrat resserré à DEUX barres (40 px transport + 32 px playlist) et un pied de 22 px —
  // les hauteurs restent FIGÉES et le corps reste BORNÉ (`minmax(0, 1fr)`), seule la hauteur change.
  assert.ok(
    /grid-template-rows: 40px 32px minmax\(0, 1fr\) auto 22px/.test(CSS),
    'deux barres figées, corps BORNÉ (minmax(0, 1fr)), pied mince',
  );
  assert.ok(/\.etools \{[^}]*flex-wrap: wrap/s.test(CSS), 'la rangée d’outils se replie au lieu de rogner ses derniers groupes');
  assert.ok(/\.efoot \{[^}]*flex-wrap: wrap/s.test(CSS), 'le pied se replie : ses libellés `nowrap` élargissaient la colonne de la grille au-delà de la fenêtre');
  assert.ok(CSS.includes('overflow: auto'), 'une seule zone défilante (les pistes)');
  assert.ok(CSS.includes('font-variant-numeric: tabular-nums') || MODAL.includes('vn-table'), 'chiffres alignés');
});
