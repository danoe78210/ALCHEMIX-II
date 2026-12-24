// ALC-354 : contrat des corrections de l'audit du 15 déc. 2026 (capture 58 s, 1772×1372, vue 03 • ORGUE).
// Chaque exigence de la mission est vérifiée sur le markup réel : libellés uniques, contrastes, grille
// centrale (repère de tête, détail au survol, registres par piste), état réactif unique, bandeau
// inférieur en blocs nommés. Aucun de ces tests ne remplace une vérification visuelle : ils fixent le
// contrat pour qu'une régression soit détectée.
// Lancement : node --import ./tests/loader.mjs --test tests/consoleWiring.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { UI_LABELS } from '$lib/utils/uiLabels';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const PAGE = read('../src/routes/+page.svelte');
const TELEMETRY = read('../src/lib/components/RhythmKeyTelemetry.svelte');
const CROSSFADER = read('../src/lib/components/CrossfaderBar.svelte');
const CENTER = read('../src/lib/components/MixerCenter.svelte');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const ORGAN = read('../src/lib/components/BarrelOrganView.svelte');
const STATE = read('../src/lib/stores/consoleState.svelte.ts');
const CSS = read('../src/app.css');

test('ALC-354 — exigence 1 : un seul texte par zone, en français', () => {
  // L'en-tête n'écrit plus ses libellés à la main : ils viennent du dictionnaire.
  assert.ok(PAGE.includes('{UI_LABELS.headerEngine}') && PAGE.includes('{UI_LABELS.headerSync}'), 'en-tête alimenté par le dictionnaire');
  assert.ok(!PAGE.includes('Master Clock Sync') && !PAGE.includes('Power Off'), 'plus de libellé anglais dans l’en-tête');
  assert.ok(PAGE.includes('{UI_LABELS.headerPower}') && PAGE.includes('{UI_LABELS.headerPowerTitle}'), 'bouton d’extinction en français, titre + aria-label');
  // La télémétrie ne porte plus sa table anglaise de clés : elle lit la loi française de la Roue.
  assert.ok(!TELEMETRY.includes("'8A': 'A minor'") && !TELEMETRY.includes('KEY_NAMES'), 'plus de table de clés en anglais');
  assert.ok(TELEMETRY.includes('camelotLabelFromKey'), 'libellé de clé français fourni par harmony.ts');
  assert.ok(TELEMETRY.includes('UI_LABELS.telemetryCellBpm') && TELEMETRY.includes('UI_LABELS.telemetryCellCamelot') && TELEMETRY.includes('UI_LABELS.telemetryCellKey'), 'intitulés de cellule centralisés');
  // Le dictionnaire est FRANÇAIS et porte les libellés mesurés.
  assert.equal(UI_LABELS.headerSync, 'HORLOGE MAÎTRE'); // ALC-434-5 : plus un mot d'anglais dans l'en-tête
  // ALC-368 : vocabulaire unifié — un seul mot pour quitter, plus d'« EXTINCTION » ni de « POWER OFF ».
  assert.equal(UI_LABELS.headerPower, 'QUITTER');
  assert.equal(UI_LABELS.rollRegister, 'REGISTRES');
  assert.equal(UI_LABELS.rollTrace, 'TRACE');
  assert.equal(UI_LABELS.mixStop, 'ARRÊT');
  assert.equal(UI_LABELS.mixAutoMixBars(16), '16 MESURES');
  for (const bad of ['MASTER CLOCK SYNC', 'POWER OFF', 'A minor']) {
    assert.ok(!Object.values(UI_LABELS).some((v) => typeof v === 'string' && v === bad), `aucun libellé anglais « ${bad} » dans le dictionnaire`);
  }
});

test('ALC-354 — exigence 1 : contraste des libellés secondaires', () => {
  assert.ok(CSS.includes('--vz-caption-strong: #b9a68c'), 'jeton de contraste renforcé défini');
  // Les libellés LUS (cellules, graduations, légendes) n'utilisent plus le ton décor `text-outline`.
  assert.ok(!TELEMETRY.includes('text-outline'), 'plus de caption au ton décor dans la télémétrie');
  assert.ok(TELEMETRY.includes('text-[#b9a68c]'), 'captions au ton contrasté');
  assert.ok(/\.vz-roll-tick-label \{[\s\S]*?color: var\(--vz-caption-strong/.test(ROLL), 'graduations du Rouleau au ton contrasté');
  // ALC-365 : le registre est un LIBELLÉ texte (10 px mini) à la couleur de sa platine.
  assert.ok(ROLL.includes('.vz-reg-ctl.a .vz-reg-name-txt { color: #6ee7b7; }') && ROLL.includes('.vz-reg-ctl.b .vz-reg-name-txt { color: #93c5fd; }'), 'libellés de registre à pleine opacité, un par platine');
  assert.ok(/\.vz-reg-name-txt \{[\s\S]*?font-size: 12px;/.test(ROLL), 'nom de registre à 12 px (arbitrage 1366×768)');
});

test('ALC-354 — exigence 1 : cibles de contrôle confortables et clavier', () => {
  // Bandes cliquables : hauteur ≥ 1,25 rem (20 px) et anneau de focus visible sur les nouveaux contrôles.
  // ALC-365 : la touche de registre est le libellé de la piste (toute la hauteur de la piste).
  assert.ok(/\.vz-reg-ctl \{[\s\S]*?bottom: 0;/.test(ROLL), 'colonne de registre = toute la hauteur de la piste (≥ 20 px)');
  assert.ok(ROLL.includes('.vz-reg-ms:focus-visible { outline: 2px solid #edbf7a;'), 'anneau de focus sur les registres');
  // ALC-359 : le widget d'étoiles a disparu — les cibles restantes gardent leur anneau de focus.
  assert.ok(ORGAN.includes('.vz-organ-save:focus-visible') && ORGAN.includes('.vz-organ-follow:focus-visible'), 'anneau de focus sur sauvegarde et suivi');
  assert.ok(!ORGAN.includes('.vz-organ-star'), 'plus de cible d’étoile (widget retiré)');
  assert.ok(/\.vz-organ-mini \{[\s\S]*?height: 1\.75rem;/.test(ORGAN), 'touche IMPORTER JSON ≥ 24 px de haut');
  assert.ok(CENTER.includes('focus-visible:outline') && CROSSFADER.includes('focus-visible:outline'), 'focus visible dans le bandeau inférieur');
});

test('ALC-354 — exigence 2 : grille centrale (repère de tête, détail au survol, une seule échelle)', () => {
  assert.ok(ROLL.includes('data-testid="roll-playhead-readout"'), 'repère de position près de la tête');
  // ALC-368 : le chronomètre du rouleau prend le format exact de la maquette — `mm:ss · M<n> · temps <t>`.
  assert.ok(ROLL.includes('UI_LABELS.rollPlayhead(Math.floor(Math.max(1, playMeasure)), clock, beat)'), 'repère = horloge + mesure + temps dans la mesure, formulé par le dictionnaire');
  assert.ok(ROLL.includes('clockFromSeconds(score ? seconds : null)'), 'horloge `--:--` quand rien n’est chargé');
  assert.ok(ROLL.includes('data-testid="roll-hover-info"') && ROLL.includes('let hoverInfo = $state'), 'créneau de détail au survol');
  // ALC-360 : l'inspection d'une travée RETENUE (clic) prend la place du résumé de survol.
  assert.ok(ROLL.includes('<EventTooltip rows={selectedDetail} selected />'), 'inspection persistante de la travée retenue');
  assert.ok(ROLL.includes('onmouseenter={() => setHover(laneHover(row).text, laneHover(row).title)}'), 'survol des pistes alimente le créneau');
  assert.ok(ROLL.includes('function segmentHover(') && ROLL.includes('segmentHover(row, seg)'), 'survol d’un picot alimente le créneau');
  assert.ok(!ROLL.includes('title={`${row.full} • Platine ${seg.deck}') && !ROLL.includes('title={`Registre ${row.full}'), 'plus d’infobulle native sur les picots ni les pistes');
  // ALC-360 : une seule échelle, mais DITE par la règle — les libellés ne sont plus masqués quand une
  // partition est chargée (mission §C) ; leur PAS est calculé sur la largeur réelle de l'axe, donc
  // aucun chevauchement, et la bande de structure ne porte plus de repère de mesure nu.
  assert.ok(ROLL.includes('class="vz-roll-tick-label"') && ROLL.includes('data-testid="ruler-label"'), 'la règle numérote les mesures');
  assert.ok(ROLL.includes('const labelStep = $derived.by(') && ROLL.includes('Math.max(120, axisW) / 34'), 'pas des libellés choisi sur la largeur mesurée');
  // ALC-355 : le créneau de détail est LISIBLE (il recevait 10–36 px) et l'archétype libère la place.
  assert.ok(
    /\.vz-roll-hover \{[\s\S]*?flex: 0 0 auto;[\s\S]*?max-width: 40%;/.test(ROLL),
    'le détail de survol ne cède plus (jamais compressé sous sa lecture)'
  );
  assert.ok(/\.vz-roll-conduct \{[\s\S]*?flex: 1 1 auto;/.test(ROLL), 'la conduite cède en dernier, jamais la première');
  assert.ok(
    /\.vz-roll-arche \{[\s\S]*?flex: 0 200 auto;[\s\S]*?min-width: 9rem;/.test(ROLL),
    'l’archétype a un plancher lisible (plus de « ✦ AP… »)'
  );
  // ALC-359 : la provenance s'affiche aussi quand seul le moteur de génération est connu.
  assert.ok(ROLL.includes('(mixerStore.arrangementArchetype || genSource) && !hoverInfo'), 'la provenance s’efface pendant le survol');
});

test('ALC-354/365 — exigence 2 : Solo / Mute / sélection par piste, état non ambigu', () => {
  // ALC-365 : les touches de registre ont quitté la seconde rangée de la barre pour devenir les
  // LIBELLÉS des huit pistes du Rouleau — même cycle déterministe, une seule surface de contrôle.
  const controls = ROLL.match(/data-testid="organ-stem-control"/g) ?? [];
  assert.equal(controls.length, 1, 'une seule fabrique de touche (les huit pistes en dérivent)');
  assert.ok(ROLL.includes('data-state={laneState}'), 'état exposé au DOM (audible / muted / solo)');
  // ALC-368 : deux boutons EXPLICITES et idempotents — `M` (muet) et `S` (solo) — remplacent le cycle.
  assert.ok(ROLL.includes("aria-pressed={laneState === 'muted'}") && ROLL.includes("aria-pressed={laneState === 'solo'}"), 'état annoncé aux technologies d’assistance');
  assert.ok(ROLL.includes('e.stopPropagation();'), 'le clic de registre ne déclenche pas le déplacement de la tête');
  assert.ok(ROLL.includes('consoleState.setStemMute(row.deck, row.stem, laneState !== \'muted\');') && ROLL.includes('consoleState.setStemSolo(row.deck, row.stem, laneState !== \'solo\');'), 'M / S branchés sur les actions directes du store');
  assert.ok(ROLL.includes('aria-disabled={!stemsOk || undefined}'), 'touche neutralisée quand la platine n’a pas de stems');
  assert.ok(ROLL.includes('aria-describedby={!stemsOk ? `roll-reg-reason-${row.deck}` : undefined}'), 'raison de la neutralisation liée (aria-describedby)');
  // ALC-368 : le nom complet vit sur le GROUPE du registre, et chaque commande dit ce qu'elle fait.
  assert.ok(ROLL.includes('aria-label={`${laneStem.label} — Platine ${row.deck} · ${consoleState.stemControlStateLabel(laneState)}`}'), 'nom complet et état sur le groupe du registre');
  assert.ok(ROLL.includes('aria-label={UI_LABELS.stemRowMute(') && ROLL.includes('aria-label={UI_LABELS.stemRowSolo(') && ROLL.includes('aria-label={UI_LABELS.stemRowGain('), 'nom accessible sur M, S et le volume');
  assert.ok(ROLL.includes('consoleState.stemControlStateLabel('), 'état annoncé sans répéter le nom du registre');
  assert.ok(ROLL.includes('.vz-reg-ctl.muted .vz-reg-name-txt {') && ROLL.includes('.vz-reg-ctl.solo {'), 'états visuellement distincts (barré / liseré or)');
  // Les trois actions passent par la SEULE voie autorisée du store (aucune écriture de gain de lecteur).
  assert.ok(STATE.includes('muteStemControl(d.stemMutes as StemMuteMap, stem, muted)') && STATE.includes('soloStemControl(d.stemMutes as StemMuteMap, stem, solo)') && STATE.includes('mixerStore.applyStemMutes(id)'), 'M / S / volume appliqués par applyStemMutes');
  assert.ok(!/setStemVolume|setStemGain\(/.test(STATE), 'l’interface ne touche jamais directement aux gains du lecteur');
});

test('ALC-354 — exigence 3 : état réactif unique exposant les champs demandés', () => {
  for (const field of ['isPlaying', 'currentTimeMs', 'bpmA', 'bpmB', 'keyA', 'keyB', 'vuLevelA', 'vuLevelB', 'audioStatus']) {
    assert.ok(new RegExp(`get ${field}\\b`).test(STATE), `consoleState expose ${field}`);
  }
  assert.ok(STATE.includes("'connected' | 'idle' | 'error'") === false && STATE.includes("audioStatusOf("), 'statut audio délégué à la loi pure');
  assert.ok(STATE.includes('mixerStore.rmsDbA') && STATE.includes('mixerStore.rmsDbB'), 'vu-mètres lus sur la source réelle');
  assert.ok(STATE.includes('get vuLevelA(): number | null') && STATE.includes('return mixerStore.deckA.filePath ? mixerStore.rmsDbA : null;'), 'vu-mètre indisponible = null, jamais une valeur figée');
  assert.ok(STATE.includes('deckSyncGap({ bpm: this.bpmA, key: this.keyA }, { bpm: this.bpmB, key: this.keyB })'), 'écart et harmonie depuis les lois pures');
  // Aucune logique audio n'est modifiée : le module ne fait que lire le store.
  assert.ok(!STATE.includes('setStemMode') && !STATE.includes('setStemVolume'), 'consoleState ne touche pas à la lecture');
});

test('ALC-354 — exigence 3 : écart de BPM nommé et compatibilité harmonique affichés', () => {
  assert.ok(CROSSFADER.includes('consoleState.syncGapLabel') && CROSSFADER.includes('data-testid="mix-gap"'), 'écart de tempo nommé dans la console');
  assert.ok(CROSSFADER.includes('consoleState.harmonyLabel') && CROSSFADER.includes('data-testid="mix-harmony"'), 'compatibilité harmonique affichée');
  assert.ok(CROSSFADER.includes('consoleState.syncGap.verdict?.cls'), 'couleur du verdict fournie par la Roue (texte inclus)');
  assert.ok(CROSSFADER.includes("data-dissonant={consoleState.syncGap.dissonant ? 'true' : 'false'}"), 'état de dissonance exposé');
  assert.ok(PAGE.includes('consoleState.syncGapLabel'), 'l’en-tête nomme lui aussi l’écart (A ↔ B)');
});

test('ALC-354 — exigence 4 : bandeau inférieur en blocs distincts et libellés explicites', () => {
  assert.ok(CROSSFADER.includes('data-testid="mix-block-deck-a"') && CROSSFADER.includes('data-testid="mix-block-balance"') && CROSSFADER.includes('data-testid="mix-block-deck-b"'), 'trois blocs nommés de la balance');
  assert.ok(CENTER.includes('data-testid="mix-block-automix"'), 'bloc AUTO-MIX nommé');
  // ALC-375 : le VOLUME d'une platine s'affiche en dB par la loi partagée — le nom n'est plus
  // répété (l'en-tête du bloc le porte) et le « % » a disparu de cette ligne. La BALANCE reste en %.
  assert.ok(CROSSFADER.includes('{volDbA}') && CROSSFADER.includes('{volDbB}'), 'volume en dB, sans répétition du nom');
  // ALC-516 : l'import porte aussi la loi « hors lecture » (écart muet quand rien ne joue).
  assert.ok(CROSSFADER.includes("import { deckVolumeDbText, ecartHorsLecture, ECART_HORS_LECTURE_LABEL } from '$lib/utils/consoleDisplay'"), 'loi partagée importée, jamais recomposée');
  assert.ok(!CROSSFADER.includes('{UI_LABELS.mixDeckA} · {pctA} %'), 'plus de volume en % dans le bandeau');
  // ALC-364 : la seule valeur vivante dit l'ORDRE (A … / B …) — plus d'ambiguïté sur ce que le nombre décrit.
  assert.ok(CROSSFADER.includes('{UI_LABELS.mixBalance} · A {100 - value} / B {value}'), 'balance étiquetée, ordre A/B explicite');
  assert.ok(CROSSFADER.includes('aria-valuetext={`${UI_LABELS.mixDeckA} ${pctA} % · ${UI_LABELS.mixDeckB} ${pctB} %`}'), 'valeur du fader annoncée en toutes lettres');
  // ALC-364 : les deux extrémités sont des REPÈRES DE CÔTÉ (« ◄ DECK A » / « DECK B ► ») et non deux
  // « 100 % » qui se lisaient comme deux positions contradictoires autour de la vraie valeur.
  assert.ok(CROSSFADER.includes('aria-label={UI_LABELS.mixCrossfaderAria}') && CROSSFADER.includes('{UI_LABELS.mixBalanceEndA}'), 'fader maître nommé et repères de butée explicites');
  assert.ok(!CROSSFADER.includes('100 % · DECK A') && !CROSSFADER.includes('100 % · DECK B'), 'plus de « 100 % » trompeur de part et d’autre du fader');
  // AUTO-MIX : sélection non ambiguë, STOP expliqué, progression honnête.
  assert.ok(CENTER.includes('aria-pressed={mixerStore.autoMixBars === 8}') && CENTER.includes('aria-label={UI_LABELS.mixAutoMixBars(8)}'), 'durées sélectionnées annoncées');
  assert.ok(CENTER.includes('inactif : aucun AUTO-MIX en cours') && CENTER.includes("'IDLE'"), 'STOP et progression expliqués quand le bloc est au repos');
});

test('ALC-365 — la barre de l’Orgue tient sur une ligne, sans pastille de trace débordante', () => {
  // La pastille de trace (ALC-354) a été retirée : la trace technique reste dans le store et dans
  // l'infobulle de provenance du Rouleau, plus sur la barre — c'est ce qui laisse la ligne tenir.
  assert.ok(!ORGAN.includes('data-testid="arrangement-trace"'), 'plus de pastille de trace dans la barre');
  assert.ok(ORGAN.includes('class="vz-organ-rail"') && /\.vz-organ-rail \{[\s\S]*?overflow: hidden;/.test(ORGAN), 'barre unique bornée (aucun débordement)');
  assert.ok(ORGAN.includes('.vz-organ-block {') && ORGAN.includes('min-width: 0;'), 'les blocs cèdent la largeur, jamais un libellé');
  assert.ok(!ORGAN.includes('max-w-[18rem]'), 'plus de largeur maximale figée qui poussait une commande hors de la rangée');
  assert.ok(ROLL.includes('data-testid="roll-provenance"') && ROLL.includes('genFallbackReason'), 'la provenance (moteur + repli) reste lisible dans le Rouleau');
});

// ALC-355 — LES DEUX DÉFAUTS QUE LES TESTS PRÉCÉDENTS NE POUVAIENT PAS VOIR.
// 1) Le bandeau inférieur corrigé par ALC-354 vivait dans `CrossfaderBar.svelte`, monté NULLE PART
//    depuis v0.2.0 : le test lisait le FICHIER et restait vert alors que l'écran ne montrait ni
//    DECK A / BALANCE / DECK B, ni l'écart de tempo, ni l'indicateur harmonique. Un contrat de
//    markup doit donc vérifier d'abord que le composant est RENDU.
// 2) L'en-tête annonçait un écart de tempo SANS aucune piste : `effectiveBpmA/B` retombent sur les
//    constantes de machine du store (122.5 / 126.0), qui ne sont pas des mesures.
test('ALC-355 — le bandeau corrigé est RÉELLEMENT rendu, et le tempo affiché est mesuré', () => {
  assert.ok(CENTER.includes("import CrossfaderBar from './CrossfaderBar.svelte'"), 'le bandeau est importé par la console');
  assert.ok(/<CrossfaderBar\s+value=\{mixerStore\.crossfader\}/.test(CENTER), 'le bandeau est rendu par la console, alimenté par le store');
  assert.ok(!CENTER.includes('100% CANAL A') && !CENTER.includes('50 / 50 ÉQUILIBRE'), 'plus de repères non nommés (100% CANAL A / 50 / 50 ÉQUILIBRE)');
  assert.ok(!/bind:value/.test(CROSSFADER) && CROSSFADER.includes('onChange?.(Math.round(clamp01(n / 100) * 100))'), 'le bandeau ne garde aucune copie de la valeur (elle remonte par onChange)');
  assert.ok(CROSSFADER.includes("onclick={() => setValue(0)}") && CROSSFADER.includes("onclick={() => setValue(100)}"), 'butées DECK A / B toujours atteignables au clic');
  // Les deux indicateurs sont affichés ENTIERS (mesuré à 1366×768 : `truncate` coupait chacun en plein mot).
  assert.ok(CROSSFADER.includes('whitespace-nowrap" title={consoleState.syncGapLabel}') && CROSSFADER.includes('consoleState.harmonyBadge'), 'écart et harmonie affichés sans ellipse sur l’écran');
  assert.ok(!/data-testid="mix-gap"[\s\S]{0,120}truncate/.test(CROSSFADER), 'plus d’ellipse sur l’écart de tempo');
  // Tempo : absent tant que la piste n'est pas chargée — aucune valeur de machine affichée comme mesure.
  assert.ok(STATE.includes('mixerStore.deckA.filePath ? mixerStore.effectiveBpmA : 0'), 'tempo A absent sans piste chargée');
  assert.ok(STATE.includes('mixerStore.deckB.filePath ? mixerStore.effectiveBpmB : 0'), 'tempo B absent sans piste chargée');
  // Clé : même garde — `camelotKey` vaut '4B'/'8B' au repos et produirait un verdict harmonique fictif.
  assert.ok(STATE.includes('mixerStore.deckA.filePath ? mixerStore.deckA.camelotKey') && STATE.includes('mixerStore.deckB.filePath ? mixerStore.deckB.camelotKey'), 'clés absentes sans piste chargée');
  assert.ok(PAGE.includes('UI_LABELS.headerSyncWaitingTrack'), 'l’en-tête a un état explicite « en attente de piste »');
});

// Garde générique : un correctif déposé dans un composant que personne ne rend est invisible à
// l'écran ET vert en test. Les composants listés ci-dessous sont des reliquats assumés (jamais
// importés) ; tout NOUVEAU composant orphelin fait échouer ce test.
test('ALC-355 — aucun composant orphelin hors reliquats listés', () => {
  // ALC-434-7 : `Deck.svelte` (jamais importé, surface 100 % anglaise) a été SUPPRIMÉ plutôt que
  // conservé en reliquat — un fichier mort ne doit pas rester indéfiniment dans la liste.
  const LEGACY = new Set(['BrassKnob.svelte', 'BridgeSuggester.svelte', 'HarmonyHeatmap.svelte']);
  const dir = fileURLToPath(new URL('../src/lib/components', import.meta.url));
  const src = fileURLToPath(new URL('../src', import.meta.url));
  const files: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = `${d}/${entry.name}`;
      if (entry.isDirectory()) walk(full);
      else if (/\.(svelte|ts)$/.test(entry.name)) files.push(full);
    }
  };
  walk(src);
  const sources = files.map((f) => readFileSync(f, 'utf8')).join('\n');
  const imported = new Set(
    [...sources.matchAll(/from\s+'[^']*\/([A-Za-z0-9_.-]+\.svelte)'/g)].map((m) => m[1])
  );
  const orphans = readdirSync(dir).filter((f) => f.endsWith('.svelte') && !imported.has(f) && !LEGACY.has(f));
  assert.deepEqual(orphans, [], `composant(s) jamais rendu(s) : ${orphans.join(', ')} — un correctif y serait invisible`);
});
