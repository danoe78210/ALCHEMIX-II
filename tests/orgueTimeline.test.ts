// ALC-360 : contrats de la TIMELINE multipiste de l'éditeur « Orgue de Barbarie » (mission de refonte).
// Vérifie les zones de la mission sur la SOURCE RÉELLE des composants : barre de commandes, bande de
// structure, règle adaptative, huit pistes à colonne d'en-tête fixe, événements en rouleau perforé,
// tête de lecture unique et mini-carte. Aucun rendu : ce sont des contrats de structure et de loi.
// Lancement : node --import ./tests/loader.mjs --test tests/orgueTimeline.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROLL = readFileSync(fileURLToPath(new URL('../src/lib/components/ArrangementRoll.svelte', import.meta.url)), 'utf8');
const HEAD = readFileSync(fileURLToPath(new URL('../src/lib/components/orgue/RollPlayhead.svelte', import.meta.url)), 'utf8');
const TIP = readFileSync(fileURLToPath(new URL('../src/lib/components/orgue/EventTooltip.svelte', import.meta.url)), 'utf8');
const MIXER = readFileSync(fileURLToPath(new URL('../src/lib/stores/mixer.svelte.ts', import.meta.url)), 'utf8');
const MARKUP = ROLL.slice(ROLL.indexOf('</script>'));

test('ALC-360 §C : une SEULE origine d’axe pour la règle, les pistes, la tête et le cadre', () => {
  // La largeur de la colonne d'en-tête est déclarée UNE fois puis lue partout : aucune surface ne peut
  // se tromper d'axe (défaut relevé : les icônes de registre flottaient sur les mesures M1–M3).
  assert.equal((ROLL.match(/--orgue-head-w:/g) ?? []).length, 1, 'une seule déclaration de la colonne d’en-tête');
  // ALC-360 (correctif) : `padding-left` ne décalait PAS les graduations (enfants en position absolue,
  // référés à la boîte de rembourrage) — c'est un DÉCALAGE DE BOÎTE qui met la règle sur l'axe.
  assert.ok(ROLL.includes('.vz-roll-ruler') && ROLL.includes('margin-left: var(--orgue-head-w)'), 'la règle démarre après la colonne d’en-tête');
  assert.ok(ROLL.includes('margin-left: calc(-1 * var(--orgue-head-w))') && ROLL.includes('width: calc(100% + var(--orgue-head-w))'), 'la pile des huit registres déborde d’une largeur d’en-tête : la colonne d’en-tête vit HORS de l’axe temporel');
  assert.ok(ROLL.includes('left: var(--orgue-head-w);'), 'le conteneur d’axe démarre après la colonne d’en-tête');
  assert.ok(ROLL.includes('.vz-reg-axis'), 'chaque piste a son axe temporel, à droite de sa colonne d’en-tête');
  // ALC-378 : le conteneur a gagné le survol (infobulle) sur plusieurs lignes — l'invariant reste
  // « un seul conteneur d'axe », pas « une seule ligne de markup ».
  assert.match(
    MARKUP,
    /class="vz-roll-axis"[\s\S]{0,120}?bind:this=\{axisRef\}/,
    'un conteneur d’axe unique porte grille, bande, filtres, cadre et tête'
  );
  // La géométrie est celle de l'adaptateur, jamais un recalcul local en pourcentage de la largeur totale.
  assert.ok(ROLL.includes('playheadPixels(playheadBar, axis, axisW)'), 'tête calculée par la couche d’adaptation');
  assert.ok(ROLL.includes('let axisW = $state(0)') && ROLL.includes('axisRef'), 'largeur d’axe MESURÉE, pas supposée');
});

test('ALC-360 §C : règle adaptative — mesures, renfort de 4 mesures, temps quand ils tiennent', () => {
  // Numérotation : toujours présente (plus de règle muette), avec un pas choisi sur la largeur réelle.
  assert.ok(MARKUP.includes('data-testid="ruler-label"'), 'la règle numérote les mesures');
  // Le départ d'une partition ouverte sur un point d'entrée non nul est DIT sur la première graduation.
  assert.ok(
    ROLL.includes('const entryOffsetLabel = $derived.by(') && MARKUP.includes("{bar === 1 ? entryOffsetLabel ?? 'M1' : `M${bar}`}"),
    'calage M1 → point d’entrée affiché sur la règle'
  );
  assert.ok(!MARKUP.includes('{#if !(score && chapters.length)}') || MARKUP.indexOf('ruler-label') < MARKUP.indexOf('{#if !(score && chapters.length)}'), 'numérotation jamais conditionnée à l’absence de partition');
  assert.ok(ROLL.includes('const labelStep = $derived.by('), 'pas d’étiquetage calculé (largeur réelle / 34 px)');
  // ALC-366 : le SUIVI ne réécrit plus `viewStart` à chaque trame (une seconde passe réactive par
  // trame livrait le déroulement à ~39 écritures/s au lieu de 60, mesuré à 1772×1372, axe M104).
  // `viewStart` reste le départ MANUEL et se recale une seule fois, quand le suivi s'arrête.
  assert.ok(
    !ROLL.includes('if (scrollable && follow && viewStartEff !== viewStart) viewStart = viewStartOv;'),
    'aucune réécriture de viewStart par trame en mode suivi'
  );
  assert.ok(
    ROLL.includes('follow = false;\n      viewStart = viewStartOv;'),
    'le départ manuel se recale UNE fois à l’arrêt du suivi'
  );
  assert.ok(ROLL.includes('aria-valuenow={Math.round(viewStartOv)}'), 'la glissière annonce la fenêtre RÉELLE');
  // ALC-389 : le repère du DJ est la phrase de 4 mesures. Le pas part de 4 et ne descend à 8/16/32
  // que si la place manque — l'ancienne règle partait du pas minimal et n'affichait plus que les bords.
  assert.ok(
    ROLL.includes('return needed <= 4 ? 4 : needed <= 8 ? 8 : needed <= 16 ? 16 : needed <= 32 ? 32 : 64;'),
    'pas de 4 mesures d’abord, jamais un pas arbitraire'
  );
  assert.ok(ROLL.includes('for (let b = labelStep; b <= total; b += labelStep) bars.add(b);') && ROLL.includes('new Set<number>([1])'), 'graduations au pas calculé, mesure 1 toujours présente et sans doublon');
  // Renfort toutes les 4 mesures + tracé dans la grille.
  assert.ok(ROLL.includes('for (let b = 4; b <= axis; b += 4) out.push(b);'), 'renfort de 4 mesures');
  assert.ok(MARKUP.includes('data-testid="grid-quad"'), 'renforts tracés dans la grille, sous les lignes de graduation');
  // Séparation des temps : seulement si une mesure fait au moins 26 px (sinon, bruit).
  assert.ok(ROLL.includes('axisW / Math.max(1, axis) >= 26'), 'séparation des temps bornée par la place réelle');
  assert.ok(MARKUP.includes('class="vz-roll-beat"'), 'temps tracés dans la règle');
});

test('ALC-360 §B : la bande de structure porte nom, bornes et provenance', () => {
  assert.ok(MARKUP.includes('class="vz-roll-chapter-title"'), 'nom de la section');
  assert.ok(MARKUP.includes('class="vz-roll-chapter-span"'), 'mesures de début et de fin');
  assert.ok(MARKUP.includes('class="vz-roll-chapter-prov"'), 'provenance (A / B / A+B) lue sur les stems');
  assert.ok(ROLL.includes('orgueSections(score, totalBars)'), 'sections lues par la couche d’adaptation');
  assert.ok(ROLL.includes("{c.label ?? 'repère sans nom'}"), 'un repère sans libellé est DIT sans nom, jamais inventé');
  // Une travée étroite garde au moins son repère de mesure : aucune travée muette.
  assert.ok(MARKUP.includes('{#if c.bars < 4 && barLabel.mode'), 'repère seul dans une travée trop étroite');
});

test('ALC-360 §D : huit pistes, colonne d’en-tête fixe, état actif/inactif annoncé', () => {
  assert.equal((MARKUP.match(/class="vz-reg-lane /g) ?? []).length, 1, 'une seule fabrique de piste, huit instances');
  assert.ok(MARKUP.includes('{#each registerRows as row (row.key)}'), 'les huit registres viennent de la loi partagée');
  assert.ok(MARKUP.includes('aria-label={`Registre ${row.full} — Platine ${row.deck} — ${laneOn ?'), 'état actif/inactif annoncé aux lecteurs d’écran');
  assert.ok(MARKUP.includes('data-on={laneOn ? \'true\' : \'false\'}'), 'état exposé à l’inspection');
  assert.ok(ROLL.includes('.vz-reg-lane.empty.a') && ROLL.includes('.vz-reg-lane.empty.b'), 'pistes vides atténuées (les blocs actifs dominent)');
  assert.ok(ROLL.includes('.vz-reg-lane::before'), 'bandeau d’en-tête de piste (fond + filet de laiton)');
  // ALC-365 : le libellé du registre est ÉCRIT (« VOIX A » … « INSTRU A ») et il est la touche du
  // registre — la couleur de platine n'est jamais le seul repère.
  assert.ok(MARKUP.includes('<span class="vz-reg-name-txt">{row.short}</span>') && MARKUP.includes('{row.deck}</span>'), 'libellé texte complet sur la piste (VOIX / BATT / BASSE / INSTRU + platine)');
  assert.ok(MARKUP.includes('aria-label={`${laneStem.label} — Platine ${row.deck} · ${consoleState.stemControlStateLabel(laneState)}`}'), 'nom complet du registre et platine dans le nom accessible');
  assert.ok(ROLL.includes('.vz-reg-ctl.a .vz-reg-name-txt { color: #6ee7b7; }') && ROLL.includes('.vz-reg-ctl.b .vz-reg-name-txt { color: #93c5fd; }'), 'accent émeraude (A) / bleu électrique (B) sur le libellé');
});

test('ALC-360 §E : événements en rouleau perforé, sélection ambre et inspection complète', () => {
  // Position et largeur : mêmes pourcentages que la règle (une seule échelle), jamais une largeur fixe.
  assert.ok(MARKUP.includes('style="left:{pct(seg.bar - 1)};width:{pct(seg.bars)};"'), 'bloc positionné à sa mesure, large de sa durée');
  assert.ok(MARKUP.includes("data-selected={isSelected("), 'état de sélection exposé sur la travée');
  assert.ok(ROLL.includes('.vz-perf.a.sel') && ROLL.includes('.vz-perf.b.sel') && ROLL.includes('outline: 2px solid #edbf7a'), 'contour ambré du carton à la sélection (porté à la force des règles de creux/respiration)');
  // Inspection : les champs de la mission, servis par la couche d’adaptation (jamais devinés).
  assert.ok(MARKUP.includes('<EventTooltip rows={selectedDetail} selected />'), 'inspection branchée sur la travée retenue');
  assert.ok(ROLL.includes('orgueEventDetail(selectedEvent, { deckFile:'), 'source audio nommée à partir du fichier réellement chargé');
  for (const code of ["'stem'", "'deck'", "'source'", "'start'", "'end'", "'duration'", "'state'"]) {
    assert.ok(readFileSync(fileURLToPath(new URL('../src/lib/components/orgue/orgueAdapter.ts', import.meta.url)), 'utf8').includes(`code: ${code}`), `champ ${code} servi par l’adaptation`);
  }
  assert.ok(TIP.includes('data-testid="event-tooltip"') && TIP.includes('<i>{r.label}</i>{r.value}'), 'infobulle lisible : libellé + valeur');
  assert.ok(!MARKUP.includes('title={chapterTitle(c)}'), 'plus d’infobulle NATIVE sur les blocs (défaut ALC-354 : elle recouvrait ce qu’elle décrit)');
  // Sélection retenue par (platine, registre, mesure) : elle survit à un recalcul du carton.
  assert.ok(ROLL.includes('let selected = $state<{ deck: string; stem: string; bar: number } | null>(null);'), 'sélection stable, pas une référence DOM');
  assert.ok(ROLL.includes("if (e.key === 'Escape')") && MARKUP.includes('data-testid="roll-selection-clear"'), 'relâchement au clavier (Échap) et au bouton');
});

test('ALC-360 §F : une seule tête de lecture, sur la position du moteur, en transform', () => {
  assert.equal((MARKUP.match(/<RollPlayhead /g) ?? []).length, 1, 'une seule tête rendue');
  assert.ok(MARKUP.includes('<RollPlayhead x={readLinePos} lit={litKeys.size > 0} />'), 'barre de lecture fixe, témoin d’allumage branché');
  assert.ok(!ROLL.includes('vz-roll-needle') && !ROLL.includes('playX * 100'), 'ancienne aiguille retirée : jamais deux têtes');
  assert.ok(HEAD.includes('style="transform:translateX({x}px)"') && HEAD.includes('will-change: transform'), 'déplacement GPU, sans reprise de mise en page');
  assert.ok(HEAD.includes('contain: layout style paint'), 'rendu isolé des huit pistes');
  assert.ok(HEAD.includes('{#if x != null}'), 'aucune tête quand aucune position n’existe');
  assert.ok(ROLL.includes('mixerStore.arrangementPlayheadBar ?? playMeasure'), 'position lue au store (partition) ou sur la platine');
  // Même origine que le compteur : la tête ne peut pas diverger de `M<n>`.
  assert.ok(MIXER.includes('this.arrangementBarNow = bar;') && MIXER.includes('this.arrangementPlayheadBar = scorePositionBar(posA, this._arrDownbeatA, barDur);'), 'compteur et tête posés côte à côte, même loi');
  assert.ok(MIXER.includes('requestAnimationFrame(() => this.arrangementTick())'), 'rafraîchissement par la boucle du moteur, aucun minuteur propre');
});

test('ALC-360 §A/G : zoom à quatre crans, mini-carte, suivi et clavier local', () => {
  assert.ok(MARKUP.includes('{#each ORGUE_ZOOM_LEVELS as z (z)}'), 'quatre crans issus de la couche d’adaptation');
  assert.ok(MARKUP.includes("z === 'global' ? windowBars >= axis : zoom === z"), 'état de « global » lu sur la fenêtre réelle');
  // ALC-429 : le geste est marqué (gel du rendu d'enveloppe) puis l'échelle change.
  assert.ok(MARKUP.includes("onclick={() => { markWaveGesture(); zoom = z === 'global' ? axis : z; }}"), '« global » = tout l’axe, jamais une valeur inventée');
  assert.ok(MARKUP.includes('data-testid="roll-scrubber"') && MARKUP.includes('data-testid="roll-overview"') && MARKUP.includes('data-testid="roll-scroll-thumb"'), 'mini-carte : piste, aperçu des zones actives, pouce');
  assert.ok(MARKUP.includes('data-testid="roll-scroll-thumb"') && ROLL.includes('onThumbDown') && ROLL.includes('onThumbMove'), 'pouce déplaçable au glisser');
  assert.ok(ROLL.includes('onTrackClick') && ROLL.includes('scrubByWheel') && ROLL.includes('onTrackKey'), 'clic, molette et clavier sur la piste');
  assert.ok(ROLL.includes('function stopFollow()') && ROLL.includes('orgueViewStart(paperBar, axis, windowBars, { follow, manualStart: viewStart })'), 'SUIVI : défilement CONTINU sous la barre de lecture, cédant à tout geste manuel');
  assert.ok(!ROLL.includes('rollFollowStart('), 'plus de suivi par saut de page : le rouleau suit en continu');
  // ALC-368 : le doublon ◎ SUIVI du bas a été RETIRÉ — un seul point de pilotage, dans la rangée 1
  // de la barre de l'Orgue (`bind:follow`), avec micro-LED d'état.
  assert.ok(!MARKUP.includes('data-testid="roll-follow"'), 'plus de doublon SUIVI au bas du Rouleau');
  assert.ok(MARKUP.includes('bind:follow') && ROLL.includes('follow = $bindable(true)'), 'le suivi reste lié (prop) : la vérité vient de l’Orgue');
  // Clavier de la vue : local à l'élément focalisé, donc sans conflit applicatif.
  for (const key of ["' '", "'Home'", "'f'", "'+'", "'-'", "'Escape'"]) {
    assert.ok(ROLL.includes(`e.key === ${key}`), `raccourci ${key} pris en charge localement`);
  }
  assert.ok(ROLL.includes('mixerStore.toggleArrangementPlayback()') && ROLL.includes('mixerStore.stopAndRewindToM1()'), 'Espace = lecture, Origine = ARRÊT M1 (mêmes actions que les touches)');
  assert.ok(ROLL.includes("const ZOOM_LADDER: (number | 'global')[] = ['global', 16, 8, 4];") && ROLL.includes('stepZoom(1)'), '+ / − parcourent les mêmes crans que les touches de zoom');
  assert.ok(!ROLL.includes("addEventListener('keydown'") , 'aucun écouteur clavier global');
});

test('ALC-361 : le rouleau défile devant une barre de lecture FIXE, sur l’horloge du moteur', () => {
  // 1) Le zoom devient la LARGEUR RÉELLE de la fenêtre, et le papier la porte.
  assert.ok(ROLL.includes('const windowBars = $derived(orgueVisibleBars(zoom, axis));'), 'le zoom dit combien de mesures tiennent dans la fenêtre');
  assert.ok(ROLL.includes('const pxPerBar = $derived(orguePxPerBar(axisW, windowBars));'), 'une seule unité de conversion');
  assert.ok(ROLL.includes('const paperW = $derived(orguePaperWidthPx(axis, pxPerBar));'), 'largeur du papier = axe × pxParMesure');
  assert.ok(ROLL.includes('const scrollable = $derived(paperW > axisW + 1);'), 'en ajustement global, rien ne défile');
  // 2) Le papier défile par `transform` ; la barre de lecture est FIXE (et voyage seulement si tout est visible).
  assert.ok(ROLL.includes('const paperShift = $derived(scrollable ? orguePaperTransform(viewStartEff, pxPerBar) : 0);'), 'défilement du papier en transform');
  // ALC-366 : en SUIVI la tête est TOUJOURS sous la barre fixe (le papier est calé sur elle) ; le
  // chemin sans suivi garde sa tête voyageante, et l'ajustement global son itinéraire libre.
  assert.ok(ROLL.includes('? follow\n        ? orgueReadLinePx(axisW)\n        : orgueReadLineAt(paperBar, pxPerBar, axisW)'), 'tête fixée sur la barre en SUIVI, voyageante sans suivi');
  assert.ok(MARKUP.includes('class="vz-roll-paper"') && ROLL.includes('style="--roll-shift:{shiftBinding}px;--roll-paper:{paperW}px"'), 'papier du rouleau (grille, bande, filtres) piloté par variables');
  // ALC-366 §2 : les quatre papiers lisent la MÊME variable, et `--roll-shift-direct` (écrite par la
  // boucle rAF directe) l'emporte quand le pilotage direct est actif — une écriture de style par trame.
  assert.equal((ROLL.match(/transform: translate3d\(var\(--roll-shift-direct, var\(--roll-shift, 0px\)\), 0, 0\)/g) ?? []).length, 4, 'les quatre papiers lisent la même variable (+ surcharge directe)');
  assert.ok(ROLL.includes('const shiftBinding = $derived(directActive ? 0 : paperShift);'), 'liaison réactive gelée pendant le pilotage direct');
  assert.equal((MARKUP.match(/class="vz-reg-paper"/g) ?? []).length, 1, 'une fabrique de papier de piste');
  assert.ok(ROLL.includes('will-change: transform'), 'défilement préparé pour le compositeur GPU');
  assert.ok(MARKUP.includes('class="vz-roll-ruler-paper"') && ROLL.includes('.vz-roll-ruler-paper {'), 'la règle défile avec le rouleau (même variable de décalage)');
  assert.ok(MARKUP.includes('<RollPlayhead x={readLinePos} lit={litKeys.size > 0} />'), 'barre de lecture fixe avec témoin d’allumage');
  // 3) La position vient de l'HORLOGE RÉELLE du lecteur, à chaque trame, par la loi du compteur.
  assert.ok(ROLL.includes('const p = mixerStore.getPlayer(id)?.position;'), 'lecture directe de l’horloge du lecteur');
  assert.ok(ROLL.includes('requestAnimationFrame(pump)') && ROLL.includes('cancelAnimationFrame(raf)'), 'boucle d’animation propre, arrêtée à la pause');
  // ALC-425 : même loi, même origine — et les secondes par mesure de LA PLATINE (celles de l'axe, calées
  // sur A, ne valent que pour A : les employer pour B faisait glisser sa courbe et sa lame).
  assert.ok(
    ROLL.includes('scorePositionBar(pos, clock.downbeatSeconds, clock.deckBarSeconds)'),
    'même loi, même origine et secondes de la platine mesurée'
  );
  assert.ok(
    MIXER.includes('get rollClock()') &&
      MIXER.includes("downbeatSeconds: id === 'A' ? this._arrDownbeatA : this._arrDownbeatB") &&
      MIXER.includes('deckBarSeconds: deckFileBarSeconds('),
    'origine et bar-seconds exposés en lecture seule, une seule source par platine'
  );
  assert.ok(ROLL.includes('mixerStore.isArrangementRunning'), 'pendant l’exécution, la valeur du store fait foi');
  // 4) ALLUMAGE : exactement les travées dont la durée du JSON contient la position.
  assert.ok(ROLL.includes('const litKeys = $derived(orgueLitEventKeys(lanes, paperBar));'), 'notes sous le trait');
  assert.ok(MARKUP.includes("data-lit={litKeys.has(seg.key) ? 'true' : 'false'}"), 'état d’allumage exposé sur chaque travée');
  assert.ok(ROLL.includes('.vz-perf.lit') && ROLL.includes('brightness(1.55)'), 'la travée sous le trait s’illumine');
  // 5) Le clic lit la mesure DU PAPIER (inverse exact du défilement).
  assert.ok(ROLL.includes('orgueBarAtViewportX(xViewport(e), viewStartEff, pxPerBar, axis)'), 'clic = inverse du défilement');
});
