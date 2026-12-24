// ALC-352 : passe de raffinement de la vue `03 • ORGUE` — plus de bandeau d'écart harmonique hors
// Camelot, barre supérieure en DEUX RAILS propres, et Rouleau transformé en véritable CARTON PERFORÉ
// d'orgue de barbarie à 8 registres (4 pistes par platine, séparateur laiton, état vide honnête).
// Lancement : node --import ./tests/loader.mjs --test tests/barrelOrganView.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  REGISTER_LEGEND,
  registerLegendText,
  scoreChapterBounds,
  scoreRegisterRows,
  scoreRegisterSegments,
  type RollCueLike,
} from '$lib/utils/rollDisplay';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const ORGAN = read('../src/lib/components/BarrelOrganView.svelte');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const CENTER = read('../src/lib/components/MixerCenter.svelte');
const VZKEY = read('../src/lib/components/VzKey.svelte');

const AA = ['drums', 'bass', 'other'];
const TIMELINE: RollCueLike[] = [
  { bar: 1, label: 'Intro instrumentale A', deckA: [...AA], deckB: [] },
  { bar: 9, label: 'Tour 1 — Voix A', deckA: ['vocals', ...AA], deckB: [] },
  { bar: 17, label: 'Réponse — Voix B', deckA: [...AA], deckB: ['vocals'] },
  { bar: 25, label: 'Outro', deckA: [], deckB: [] },
];
const BOUNDS = scoreChapterBounds(TIMELINE, { totalBars: 96 });

test('ALC-352 : plus aucun bandeau « ⚠ ÉCART HARMONIQUE IMPORTANT » hors de la vue 01 • CAMELOT', () => {
  assert.ok(!ORGAN.includes('ÉCART HARMONIQUE'), 'la vue Orgue ne porte aucun bandeau d’écart harmonique');
  assert.ok(!ORGAN.includes('verdictFrom'), 'la vue Orgue ne lit pas le verdict harmonique');
  // Le bandeau central ne montre le verdict QUE sur la Roue de Camelot…
  assert.ok(CENTER.includes("mixerStore.centerView === 'camelot' && verdict"), 'verdict conditionné à la vue Camelot');
  // …et disparaît entièrement quand il n'a plus rien à dire (hauteur rendue aux autres vues).
  assert.ok(CENTER.includes('{#if mixerStore.anyAnalyzing || loadedCount < 2 || (mixerStore.centerView === \'camelot\' && verdict)}'), 'bandeau masqué quand il est vide');
  assert.ok(CENTER.includes('data-testid="center-harmony-band"'), 'bandeau identifiable pour vérification');
});

test('ALC-368/389 : UNE barre, UNE rangée — transport, cylindre et édition côte à côte', () => {
  // ALC-365 : une seule barre de commandes. ALC-368 : cette barre porte désormais DEUX RANGÉES — le
  // Pilotage live au-dessus (ÉCOUTER principal, ARRÊT M1, SUIVI, compteur, ZOOM ÉDITEUR), la
  // préparation en dessous (CYLINDRE, IMPORTER, COLLER, GÉNÉRER PARTITION).
  assert.ok(ORGAN.includes('class="vz-organ-rail"'), 'barre unique');
  assert.equal((ORGAN.match(/class="vz-organ-rail/g) ?? []).length, 1, 'UNE seule barre, jamais deux');
  assert.ok(!ORGAN.includes('vz-organ-rail1') && !ORGAN.includes('vz-organ-rail2'), 'les deux anciens rails ont disparu');
  // ALC-389 : UNE seule rangée — cylindre ‖ transport ‖ édition. Deux lignes se disputaient la largeur.
  assert.equal((ORGAN.match(/class="vz-organ-line /g) ?? []).length, 1, 'une seule rangée dans la barre');
  const l1 = ORGAN.indexOf('aria-label="Transport et pilotage de la lecture (partition)"');
  const l2 = ORGAN.indexOf('aria-label="Partition, cylindre et fichiers"');
  const mid = ORGAN.indexOf('aria-label="Transport de la partition"');
  const left = ORGAN.indexOf('aria-label="Cylindre et chargement d’une partition"');
  const right = ORGAN.indexOf('aria-label="Partition — génération et édition"');
  // ALC-389 : une seule rangée — l'ordre se lit désormais par les trois blocs (cylindre ‖ transport ‖ édition).
  assert.ok(l1 > 0, 'barre présente');
  // ALC-389 : les trois blocs vivent dans la MÊME rangée. L'ordre repris est celui de l'ancienne
  // rangée 1 — transport d'abord (l'action la plus fréquente), puis chargement, puis édition.
  assert.ok(left > 0 && right > left, 'cylindre → édition, une seule rangée');
  assert.ok(mid > 0, 'transport présent dans la même rangée');
  const css = ORGAN.slice(ORGAN.indexOf('<style>'));
  assert.ok(/\.vz-organ-rail \{[\s\S]*?flex-direction: column;[\s\S]*?min-width: 0;[\s\S]*?overflow: hidden;/.test(css), 'barre bornée, rangées empilées');
  assert.ok(/\.vz-organ-line-1 \{ min-height: 34px; \}/.test(css), 'rangée unique de 34 px');
  assert.ok(!/\.vz-organ-line-2/.test(css), 'plus de seconde rangée dans le CSS');
  assert.ok(/\.vz-organ-main :global\(\.vz-key\) \{ min-width: 126px; \}/.test(css), 'largeur mini d’ÉCOUTER : CHARGEMENT… jamais tronqué');
  assert.ok(/\.vz-organ-end \{ margin-left: auto; \}/.test(css), 'blocs de droite poussés à l’extrémité');
  assert.ok(ORGAN.includes("tier={arrScore ? 'hero' : 'secondary'}"), 'ÉCOUTER promu Hero dès qu’une partition est chargée');
  assert.ok(ORGAN.includes("tier={arrScore ? 'secondary' : 'hero'}"), 'GÉNÉRER cède la vedette quand une partition est active');
  // ALC-389 : CYLINDRE est un MENU (puits sombre), IMPORTER est une ACTION (capot ivoire) — les deux
  // à la hauteur des touches (30 px). Plus aucune commande plate dans la barre.
  assert.ok(/\.vz-organ-select \{[\s\S]*?linear-gradient\(180deg, #2b231d 0%, #17120e 100%\)[\s\S]*?height: 30px;/.test(css), 'CYLINDRE : puits Venezia, hauteur de touche');
  assert.ok(/\.vz-organ-mini \{[\s\S]*?linear-gradient\(180deg, #f8eeda 0%/.test(css), 'IMPORTER : capot ivoire, plus un fond sombre');
  assert.ok(/\.vz-organ-block \{[\s\S]*?min-width: 0;/.test(css), 'les blocs cèdent la largeur, jamais un libellé');
  // Bloc gauche : cylindre, import JSON, collage.
  assert.ok(ORGAN.includes('listArrangementScores('), 'sélecteur de cylindre (catalogue)');
  assert.ok(ORGAN.includes('aria-label="Sélectionner une partition ou un cylindre pré-écrit"'), 'sélecteur accessible');
  assert.ok(/\.vz-organ-select \{[\s\S]*?min-width: 5rem;/.test(css) && /\.vz-organ-select \{[\s\S]*?max-width: 10rem;/.test(css), 'plancher et plafond de largeur du sélecteur (jamais « CYL… »)');
  assert.ok(ORGAN.includes('data-testid="organ-importer"') && ORGAN.includes('aria-label="Importer une partition JSON"'), 'IMPORTER JSON nommé');
  assert.ok(ORGAN.includes('accept=".json,application/json"') && ORGAN.includes('onchange={onPartitionFile}'), 'sélecteur .json branché sur la validation d’import');
  assert.ok(ORGAN.includes('COLLER PARTITION</span>'), 'COLLER accessible depuis la même barre');
  // Bloc central : transport, compteur, suivi.
  assert.ok(ORGAN.includes('{arrangementPlaybackLabel({'), 'bouton ÉCOUTER / PAUSE');
  assert.ok(ORGAN.includes("icon=\"stop\"") && ORGAN.includes('>ARRÊT M1</VzKey>') && ORGAN.includes('stopAndRewindToM1()'), 'STOP M1 à icône nette et non ambiguë');
  assert.ok(ORGAN.includes('data-testid="organ-counter"') && ORGAN.includes('M{rollMeasure} / M{rollAxis}'), 'compteur M<n> / M<total> (tabular-nums)');
  assert.ok(ORGAN.includes('data-testid="organ-follow"') && ORGAN.includes('aria-pressed={rollFollow}') && ORGAN.includes('bind:follow={rollFollow}'), 'interrupteur SUIVI annoncé et partagé avec le Rouleau');
  assert.ok(ORGAN.includes('class="vz-organ-counter font-mono tabular-nums"'), 'compteur en chiffres tabulaires');
  // Bloc droit : un seul point d'entrée par action.
  assert.ok(ORGAN.includes(": 'GÉNÉRER PARTITION'}</VzKey>") && ORGAN.includes("icon={isGeneratingArrangement ? 'progress_activity' : 'auto_awesome'}"), 'GÉNÉRER PARTITION (icône Material Symbols, aucun emoji)');
  assert.equal((ORGAN.match(/onclick=\{\(\) => void genererChef\(\)\}/g) ?? []).length, 1, 'un seul point d’entrée de génération');
  assert.ok(ORGAN.includes('>ÉDITER</VzKey>') && ORGAN.includes('icon="edit_note"') && ORGAN.includes('cap="ivory"'), 'ÉDITER secondaire (ivoire), jamais laiton');
  assert.ok(ORGAN.includes('onclick={() => (arrEditorOpen = true)}'), 'ÉDITER / ZOOM ouvre la modale');
  assert.ok(ORGAN.includes('onclick={() => void genererChef()}'), 'GÉNÉRER PARTITION déclenche la génération réelle');
  // Aucun emoji coloré dans les commandes.
  for (const emoji of ['✦', '🔍', '▶', '⏸', '⏹', '✎']) {
    assert.ok(!ORGAN.includes(emoji), `aucun emoji ${emoji} dans la barre (Material Symbols uniquement)`);
  }
  assert.ok(VZKEY.includes('white-space: nowrap;'), 'libellé jamais tronqué (VzKey)');
});

test('ALC-365 : pied de vue — titre de partition, SAUVER et EFFACER séparé', () => {
  assert.ok(ORGAN.includes('class="vz-organ-foot"'), 'pied de vue discret');
  assert.ok(ORGAN.includes('data-testid="organ-score-title"') && ORGAN.includes("arrScore ? arrScore.title : 'Aucune partition chargée'"), 'titre de la partition chargée (ou son absence, dite)');
  assert.ok(ORGAN.includes('onclick={() => void sauverPartition()}') && ORGAN.includes('</span>SAUVER'), 'SAUVER présent');
  assert.ok(ORGAN.includes('data-testid="organ-effacer"') && ORGAN.includes('clearArrangementScore()') && ORGAN.includes('aria-label="Effacer la partition chargée"'), 'EFFACER explicite (remplace le « ✕ » ambigu)');
  assert.ok(ORGAN.includes('.vz-organ-foot-sep'), 'un filet sépare EFFACER de SAUVER (pas de clic fatal)');
  assert.ok(ORGAN.includes('aria-pressed={!vocalOverlap}') && ORGAN.includes('ZÉRO CHEVAUCHEMENT'), 'témoin ZÉRO CHEVAUCHEMENT conservé (état annoncé)');
  // Aucune seconde rangée de commandes, aucun bandeau d'étapes numérotées.
  assert.ok(!ORGAN.includes('<MashupPathStrip'), 'bandeau d’étapes numérotées retiré');
  assert.ok(!ORGAN.includes('SÉPARER LES VOIX'), 'plus d’étape « 2 SÉPARER LES VOIX » au-dessus du rouleau');
  assert.ok(!ORGAN.includes('vz-organ-tune') && !ORGAN.includes('aria-label="Configurer l\'IA Chef d\'Orchestre"'), 'réglage IA isolé retiré (la configuration s’ouvre seule)');
  assert.ok(ORGAN.includes('openChefAiModal();'), 'la configuration de l’IA s’ouvre d’elle-même au premier lancement');
});

test('ALC-352/353/365 : conduite de section dans le Rouleau et libellés des huit registres', () => {
  // ALC-369 : la section active n'est plus affichée directement — la conduite montre la prochaine
  // bascule (« → M9 Couplet A »), le titre complet vit dans l'infobulle `conductTooltip`.
  assert.ok(ROLL.includes('data-testid="organ-section"') && ROLL.includes('M{nextSection.bar} {nextSection.title}'), 'prochaine bascule lisible avec son repère');
  assert.ok(!/\{'SECTION — '\}/.test(ROLL), 'plus de préfixe « SECTION — »');
  assert.ok(ROLL.includes('data-testid="roll-commentary"') && ROLL.includes('→'), 'la conduite garde sa flèche vers la transition suivante');
  assert.ok(ROLL.includes('title={conductTooltip}'), 'le titre de section et l\'état complet de la partition vivent dans l\'infobulle');
  assert.ok(ROLL.includes('const nowSection = $derived.by(') && ROLL.includes('const nextSection = $derived.by('), 'conduite calculée hors du markup');
  // ALC-365 : la légende des registres quitte la barre pour les PISTES du carton.
  assert.ok(!ORGAN.includes('data-testid="organ-register-legend"'), 'plus de légende de registres dans la barre');
  // ALC-368 : le nom du registre et le badge de platine sont deux éléments distincts (double codage),
  // plus un nom composé sur une seule chaîne.
  assert.ok(ROLL.includes('<span class="vz-reg-name-txt">{row.short}</span>') && ROLL.includes('>{row.deck}</span>'), 'libellés nets sur les huit pistes (VOIX + badge A/B)');
  assert.equal(registerLegendText(), 'VOIX · BATT · BASSE · INSTRU', 'légende claire, sans initiales cryptiques');
  assert.deepEqual(REGISTER_LEGEND.map((l) => l.stem), ['vocals', 'drums', 'bass', 'other'], 'ordre des registres du carton');
  for (const bad of ['>V<', '>BA<', '>I<']) assert.ok(!ORGAN.includes(bad), `plus d'initiale cryptique ${bad}`);
  assert.ok(!ORGAN.includes('vz-organ-star') && !ORGAN.includes('vz-organ-rate'), 'widget d’étoiles retiré');
  assert.ok(!ORGAN.includes('vz-organ-concept') && !ORGAN.includes('vz-organ-recipe'), 'pastille CONCEPT et badge MOTIF retirés');
});

test('ALC-352/365 : le Rouleau est un carton perforé à 8 registres écrits, en-têtes tactiles', () => {
  assert.ok(ROLL.includes('scoreRegisterRows(scoreBounds)'), 'pistes issues de la loi pure');
  assert.ok(ROLL.includes('data-testid="organ-register-stack"'), 'pile des registres');
  assert.ok(ROLL.includes('data-testid="organ-register-separator"'), 'séparateur laiton entre A et B');
  // ALC-368 : la piste porte en plus son état de MIXAGE — `mute` (muette) et `dim` (atténuée parce
  // qu'une autre piste de la même platine est en solo), valeurs exactes de la maquette.
  assert.ok(ROLL.includes("{laneState === 'muted' ? ' mute' : ''}{laneDimmed ? ' dim' : ''}"), 'états de piste `mute` / `dim` exposés');
  assert.ok(ROLL.includes('data-stem={row.stem}') && ROLL.includes('data-deck={row.deck}'), 'piste identifiable par registre et platine');
  // ALC-368 : DOUBLE CODAGE pour les daltoniens — pastille de couleur + badge de platine + icône de
  // type + nom écrit, et les commandes explicites `M` / `S` remplacent le cycle implicite.
  assert.ok(ROLL.includes('data-testid="organ-stem-control"'), 'groupe de registre sur la piste');
  assert.ok(ROLL.includes('<span class="vz-reg-name-txt">{row.short}</span>'), 'nom du registre écrit (VOIX / BATT / BASSE / INSTRU)');
  assert.ok(ROLL.includes('<span class="vz-reg-badge" aria-hidden="true">{row.deck}</span>'), 'badge de platine A / B');
  assert.ok(ROLL.includes('vz-reg-dot') && ROLL.includes('vz-reg-ico'), 'pastille de couleur et icône de type');
  const css = ROLL.slice(ROLL.indexOf('<style>'));
  assert.ok(/\.vz-reg-name-txt \{[\s\S]*?font-size: 12px;/.test(css), 'nom de registre à 12 px (arbitrage 1366×768)');
  // ALC-371 : la valeur en dB a une largeur RÉSERVÉE et le curseur ne peut plus la pousser dehors.
  // ALC-389 : le curseur ne disparaît plus (`width: 0`) — il garde 44 px et la valeur garde 3,7 em.
  assert.ok(ROLL.includes('min-width: 3.7em'), 'la valeur garde sa largeur réservée');
  assert.ok(ROLL.includes('.vz-reg-gain { flex: 1 1 0%; min-width: 44px; width: 44px;'), 'le curseur garde une cible visible de 44 px');
  assert.ok(/\.vz-reg-ctl \{[\s\S]*?white-space: nowrap;[\s\S]*?width: var\(--orgue-head-w\);/.test(css) && ROLL.includes('--orgue-head-w: 9.5rem;'), 'colonne de 152 px : identité, M/S à 24 px et dB complet');
  assert.ok(ROLL.includes('.vz-reg-ms:hover:not([aria-disabled=\'true\']) { filter: brightness(1.18); }'), 'enfoncement tactile sur les touches M / S');
  assert.ok(ROLL.includes('.vz-reg-ms:focus-visible { outline: 2px solid #edbf7a;'), 'focus clavier visible');
  assert.ok(ROLL.includes("inset 0 1px 0 rgba(237, 191, 122, 0.1)"), 'filet lumineux supérieur (relief biseauté)');
  // Picots et respiration conservés.
  assert.ok(ROLL.includes('vz-perf {seg.deck === \'A\' ? \'a\' : \'b\'}{seg.active ? \'\' : \' off\'}{seg.breath ? \' breath\' : \'\'}'), 'picot actif / creux / respiration');
  // Rail des filtres dédié, au-dessus des pistes, à hauteur lisible.
  assert.ok(ROLL.includes('data-testid="organ-filter-rail"') && ROLL.includes('{#each filterChips as f (f.key)}'), 'rail des filtres dédié');
  const railCss = ROLL.slice(ROLL.indexOf('.vz-reg-filters {'), ROLL.indexOf('.vz-reg-ctl {'));
  assert.ok(railCss.includes('height: 14px;'), 'rail borné (14 px)');
  // ALC-429 : le plancher typographique du projet est 11 px (ALC-385) — la garde suit le plancher.
  assert.ok(/\.vz-perf-filter \{[\s\S]*?font-size: 11px;/.test(ROLL), 'pastilles LPF / HPF à 11 px minimum');
  assert.ok(!ROLL.includes('vz-perf-filter {seg.deck ==='), 'aucune pastille logée dans une piste');
  const stack = css.slice(css.indexOf('.vz-reg-stack {'), css.indexOf('.vz-reg-sep {'));
  assert.ok(stack.includes('repeat(4, minmax(0, 1fr)) 3px repeat(4, minmax(0, 1fr))'), 'huit pistes égales + bande séparatrice');
  assert.ok(stack.includes('min-height: 0;'), 'aucun débordement vertical (h-screen overflow-hidden)');
  assert.ok(!ROLL.includes('vz-roll-block') && !ROLL.includes('computeBarEnergyMap'), 'plus de barres d’énergie trompeuses');
});

test('ALC-365 : état vide — grille graduée propre + UN SEUL cartouche, sans doublon d’action', () => {
  assert.ok(ROLL.includes('data-testid="organ-welcome"'), 'cartouche d’accueil');
  assert.ok(ROLL.includes('data-testid="organ-welcome-text">Aucune partition chargée'), 'message d’accueil unique');
  assert.ok(ROLL.includes('class="vz-reg-welcome-card"') && /\.vz-reg-welcome-card \{[\s\S]*?inset 0 1px 0 rgba\(237, 191, 122, 0\.14\)/.test(ROLL), 'cartouche central biseauté (filet lumineux)');
  // Aucune action dupliquée : GÉNÉRER PARTITION et ZOOM ÉDITEUR ne vivent que dans la barre de l'Orgue.
  assert.ok(!ROLL.includes('CRÉER UNE PARTITION IA') && !ROLL.includes("OUVRIR L'ÉDITEUR"), 'plus de boutons d’action dans le cartouche vide');
  assert.ok(!ROLL.includes("import VzKey"), 'le Rouleau ne porte plus de touche d’action');
  assert.ok(!ROLL.includes('onCreatePartition') && !ROLL.includes('onOpenEditor'), 'plus de props d’action dupliquée');
  // La grille graduée reste visible à vide.
  assert.ok(ROLL.includes('class="vz-reg-grid"') && ROLL.includes('class="vz-reg-gridline"'), 'grille graduée des mesures');
  assert.ok(ROLL.includes('{#each graduations as bar (bar)}'), 'graduations de la mesure réutilisées');
});

test('ALC-365 : clic et clavier déplacent la tête de lecture vers la mesure choisie', () => {
  assert.ok(ROLL.includes('onclick={onClickRoll}'), 'clic sur le rouleau');
  assert.ok(ROLL.includes('function onClickRoll(e: MouseEvent)') && ROLL.includes('seekToBar(m);'), 'le clic déplace la tête vers la mesure visée');
  assert.ok(ROLL.includes('onkeydown={onKeyRoll}') && ROLL.includes("e.key === 'ArrowLeft'") && ROLL.includes("e.key === 'ArrowRight'") && ROLL.includes("e.key === 'Enter'"), '← / → / Entrée gérés localement');
  assert.ok(ROLL.includes('role="slider"') && ROLL.includes('aria-valuenow={playMeasure}'), 'le corps du rouleau est annoncé comme un curseur borné');
});

test('ALC-352 : lois du carton — picots, creux et respiration conforme aux stems écrits', () => {
  const rows = scoreRegisterRows(BOUNDS);
  assert.equal(rows.length, 8, 'huit registres exactement');
  assert.deepEqual(rows.map((r) => `${r.deck}/${r.stem}`), [
    'A/vocals', 'A/drums', 'A/bass', 'A/other',
    'B/vocals', 'B/drums', 'B/bass', 'B/other',
  ], 'A au-dessus, B au-dessous, ordre du carton conservé');
  assert.deepEqual(rows.map((r) => r.short), ['VOIX', 'BATT', 'BASSE', 'INSTRU', 'VOIX', 'BATT', 'BASSE', 'INSTRU']);

  const vocalsA = rows[0].segments;
  assert.deepEqual(vocalsA.map((s) => s.bar), [1, 9, 17, 25], 'une travée par bloc de la partition');
  assert.deepEqual(vocalsA.map((s) => s.active), [false, true, false, false], 'ALC-352 : picot seulement là où `vocals` est écrit');
  const drumsA = rows[1].segments;
  assert.deepEqual(drumsA.map((s) => s.active), [true, true, true, false], 'batterie muette seulement sur l’outro');
  const vocalsB = rows[4].segments;
  assert.deepEqual(vocalsB.map((s) => s.active), [false, false, true, false], 'voix B : un seul bloc');
  // Respiration : bloc muet sur les DEUX platines (outro) — jamais confondu avec un stem actif.
  assert.deepEqual(vocalsA.map((s) => s.breath), [false, false, false, true]);
  assert.deepEqual(rows.map((r) => r.segments.filter((s) => s.breath).length), [1, 1, 1, 1, 1, 1, 1, 1], 'la respiration est visible sur chaque registre');
  // Géométrie : durée réelle, dernier bloc borné, filtres du bloc portés par leur platine.
  assert.deepEqual(vocalsA.map((s) => s.bars), [8, 8, 8, 8]);
  assert.deepEqual(vocalsA.map((s) => s.last), [false, false, false, true]);
  assert.equal(scoreRegisterSegments([], 'A', 'vocals').length, 0, 'aucune travée sans partition');
  assert.equal(scoreRegisterRows([]).length, 8, 'les 8 pistes existent même à vide (grille)');
});
