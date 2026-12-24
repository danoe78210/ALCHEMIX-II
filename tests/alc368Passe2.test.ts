// ALC-368 — PASSE 2 : contrôles de stems explicites, aimantation, et recalage sur la maquette
// `sources/AlchemixII · Rouleau (maquette).html`.
// Lancement : node --import ./tests/loader.mjs --test tests/alc368Passe2.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = (p: string) =>
  readFileSync(fileURLToPath(new URL(`../src/lib/${p}`, import.meta.url)), 'utf8');
const ROLL = src('components/ArrangementRoll.svelte');
const STATE = src('stores/consoleState.svelte.ts');
const DISPLAY = src('utils/consoleDisplay.ts');
const DECK_B = src('components/DeckB.svelte');

test('ALC-368 §3.2 — M / S / volume : lois pures idempotentes, encodées dans la seule carte des mutes', async () => {
  const { mutedStemMap, muteStemControl, soloStemControl, stemGainFromDb, stemGainDb, stemGainDbText, STEM_GAIN_DB_MIN, STEM_GAIN_DB_MAX } =
    await import('$lib/utils/consoleDisplay');

  // M : idempotent, et sans effet sur les autres registres.
  const m1 = muteStemControl(mutedStemMap(), 'vocals', true);
  assert.equal(m1.vocals, true, 'M coupe le registre visé');
  assert.deepEqual(muteStemControl(m1, 'vocals', true), m1, 'poser deux fois le même mute ne change rien');
  assert.equal(muteStemControl(mutedStemMap(), 'drums', true).vocals, false, 'M ne touche pas les autres');

  // S : « lui seul audible » — le solo est encodé dans la carte des mutes, aucun état parallèle.
  const s1 = soloStemControl(mutedStemMap(), 'bass', true);
  assert.deepEqual(s1, { vocals: true, drums: true, bass: false, other: true }, 'S isole le registre');
  assert.deepEqual(soloStemControl(s1, 'bass', false), mutedStemMap(), 'relâcher S remet tout le monde audible');

  // Volume : dB ↔ linéaire, borné, jamais -Infinity.
  assert.equal(stemGainFromDb(0).toFixed(4), '1.0000', '0 dB = unité');
  assert.equal(stemGainDb(1), 0, '1 = 0 dB');
  assert.equal(stemGainDb(0), STEM_GAIN_DB_MIN, 'gain nul → plancher, jamais -Infinity');
  assert.equal(stemGainFromDb(1000), stemGainFromDb(STEM_GAIN_DB_MAX), 'borne haute');
  assert.equal(stemGainFromDb(-1000), stemGainFromDb(STEM_GAIN_DB_MIN), 'borne basse');
  assert.equal(stemGainDb(stemGainFromDb(-6)).toFixed(1), '-6.0', 'aller-retour à −6 dB');
  assert.equal(stemGainDbText(0), '+0,0 dB', 'affichage français signé');
  assert.equal(stemGainDbText(-6), '−6,0 dB', 'signe moins typographique');

  // Les trois actions passent par la SEULE voie du store, avec la rampe par défaut de 15 ms.
  assert.ok(STATE.includes('muteStemControl(d.stemMutes as StemMuteMap, stem, muted)'), 'M passe par la loi');
  assert.ok(STATE.includes('soloStemControl(d.stemMutes as StemMuteMap, stem, solo)'), 'S passe par la loi');
  assert.ok(STATE.includes('stemGainFromDb(db)'), 'le volume est converti en multiplicateur linéaire');
  assert.equal((STATE.match(/mixerStore\.applyStemMutes\(id\)/g) ?? []).length >= 3, true, 'les trois actions appliquent par applyStemMutes');
  assert.ok(!/setStemVolume|setStemGain\(/.test(STATE), 'aucune écriture directe de gain de lecteur depuis l’interface');
  assert.ok(DISPLAY.includes('export const STEM_GAIN_DB_MIN = -24;') && DISPLAY.includes('export const STEM_GAIN_DB_MAX = 6;'), 'bornes publiées par la loi');
});

test('ALC-368 §3.2 — la colonne du registre porte le double codage et les trois commandes', () => {
  assert.ok(ROLL.includes('data-testid="organ-stem-mute"') && ROLL.includes('data-testid="organ-stem-solo"'), 'boutons M et S explicites');
  assert.ok(ROLL.includes('data-testid="organ-stem-gain"'), 'contrôle de volume par registre');
  assert.ok(ROLL.includes('consoleState.setStemMute(row.deck, row.stem, laneState !== \'muted\')') && ROLL.includes('consoleState.setStemSolo(row.deck, row.stem, laneState !== \'solo\')'), 'M / S branchés sur les actions directes');
  assert.ok(ROLL.includes('consoleState.setStemGainDb(row.deck, row.stem, Number('), 'le volume pilote réellement le gain du registre');
  assert.ok(ROLL.includes('class="vz-reg-dot"') && ROLL.includes('class="vz-reg-badge"') && ROLL.includes('{laneStem.symbol}'), 'pastille + badge + icône de type (double codage daltoniens)');
  assert.ok(ROLL.includes('min="-24"') && ROLL.includes('max="6"'), 'bornes du volume en dB');
  // Valeurs exactes de la maquette pour les deux touches.
  const msCss = ROLL.slice(ROLL.indexOf('.vz-reg-ms {'), ROLL.indexOf(".vz-reg-ms[aria-pressed='true']"));
  // ALC-389 : M et S deviennent des cibles de 24 px (WCAG 2.2 AA) — le padding de 2/6 px les
  // laissait à ~18 px de haut, sous le seuil tactile.
  assert.ok(msCss.includes('width: 24px;') && msCss.includes('height: 24px;'), 'M / S : cible de 24 px');
  assert.ok(msCss.includes('font-size: 11px;'), 'M / S : corps 11 px conservé');
  assert.ok(ROLL.includes(".vz-reg-ms[aria-pressed='true'] { background: #8c6a2f; color: #0e0b09;"), 'état actif laiton sur fond sombre');
});

test('ALC-368 §4 — aimantation par défaut, désactivée par Maj', async () => {
  const { snapBar } = await import('$lib/components/orgue/orgueAdapter');
  // Zoom serré (4 et 8 mesures) : la position se cale au TEMPS (quart de mesure).
  assert.equal(snapBar(17.13, 4), 17.25, 'zoom 4 mes → quart de mesure');
  assert.equal(snapBar(17.6, 8), 17.5, 'zoom 8 mes → quart de mesure');
  assert.equal(snapBar(17.13, 4, true), 17.13, 'Maj maintenue → position exacte');
  // Zoom large (16 mesures, global) : la position se cale à la MESURE.
  assert.equal(snapBar(17.6, 16), 18, 'zoom 16 mes → mesure entière');
  assert.equal(snapBar(17.6, 96), 18, 'vue globale → mesure entière');
  assert.equal(snapBar(0.2, 4), 1, 'jamais avant M1');
  assert.equal(snapBar(Number.NaN, 4), 1, 'valeur non finie → M1');
  // Le geste de la règle applique bien l’aimantation, et Maj la court-circuite.
  assert.ok(ROLL.includes('bar = snapBar(bar, windowBars, free);'), 'le seek passe par la loi d’aimantation');
  assert.ok(ROLL.includes('seekToBar(viewStart + Math.floor((windowBars - 1) / 2), e.shiftKey);'), 'Maj est lue au clic');
});

test('ALC-368 §1 — recalage sur les valeurs exactes de la maquette', () => {
  // Conteneur rouleau (`.roll`).
  // Le dégradé de courbure est déclaré AVANT le bloc du conteneur : on borne la tranche par sa longueur.
  const stackCss = ROLL.slice(ROLL.indexOf('.vz-reg-stack {'), ROLL.indexOf('.vz-reg-stack {') + 700);
  assert.ok(stackCss.includes('border: 1px solid var(--vz-gold-deep, #8c6a2f);') && stackCss.includes('border-radius: 10px;') && stackCss.includes('background: var(--vz-paper, #241d16);') && stackCss.includes('box-shadow: inset 0 0 60px #000;'), 'bordure, rayon 10 px, papier #241d16, ombre intérieure');
  // Dégradé de courbure (`.shade`) — valeurs de la maquette, borné à droite de la colonne d'en-tête.
  const shadeCss = ROLL.slice(ROLL.indexOf('.vz-reg-stack::after'), ROLL.indexOf('.vz-reg-stack::after') + 600);
  assert.ok(shadeCss.includes('left: var(--orgue-head-w);') && shadeCss.includes('rgba(0, 0, 0, 0.55),') && shadeCss.includes('transparent 5%,') && shadeCss.includes('transparent 95%,'), 'dégradé 5 % / 95 % du cylindre');
  // Perforation (`.blk`).
  assert.ok(ROLL.includes('border-radius: 15px;'), 'fente arrondie de 15 px');
  assert.ok(ROLL.includes('linear-gradient(90deg, rgba(14, 11, 9, 0.62) var(--p), transparent var(--p))'), 'assombrissement de la part déjà lue (--p)');
  assert.ok(ROLL.includes('linear-gradient(180deg, rgba(255, 255, 255, 0.35), transparent 45%, rgba(0, 0, 0, 0.35))'), 'relief clair/sombre de la perforation');
  assert.ok(ROLL.includes('box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.4), 0 2px 6px rgba(0, 0, 0, 0.6);'), 'anneau intérieur et ombre portée');
  assert.ok(ROLL.includes('.vz-perf:hover { filter: brightness(1.15); }'), 'survol éclairci');
  assert.ok(ROLL.includes('.vz-reg-lane.mute .vz-perf { filter: grayscale(1) brightness(0.6); opacity: 0.5; }'), 'piste muette grisée');
  assert.ok(ROLL.includes('.vz-reg-lane.dim { opacity: 0.3; }'), 'piste atténuée par un solo');
  // Tête de lecture (`.ph`) et chronomètre — valeurs exactes de la maquette.
  const phCss = ROLL.slice(ROLL.indexOf('.vz-roll-head-mark {'), ROLL.indexOf('.vz-roll-head-mark {') + 400);
  assert.ok(phCss.includes('width: 2px;') && phCss.includes('background: var(--vz-gold, #c9a24a);') && phCss.includes('box-shadow: 0 0 10px var(--vz-gold, #c9a24a);'), 'tête de 2 px, or #C9A24A, halo');
  const LABELS = src('utils/uiLabels.ts');
  assert.ok(LABELS.includes('rollPlayhead: (bar: number, clock: string, beat: number) => `${clock} · M${bar} · temps ${beat}`'), 'chronomètre `mm:ss · M<n> · temps <t>`');
  // Palette exacte de la maquette.
  for (const v of ['--vz-bg: #0e0b09;', '--vz-paper: #241d16;', '--vz-gold: #c9a24a;', '--vz-gold-deep: #8c6a2f;', '--vz-ivory: #eadbb8;', '--vz-muted: #9c8c70;', '--vz-a: #3fb58a;', '--vz-b: #3e8fc4;', '--vz-alert: #b5483a;']) {
    assert.ok(ROLL.includes(v), `palette : ${v}`);
  }
});

test('ALC-368 §2.2 — le chrono de la Platine B ne peut plus se tronquer', () => {
  assert.ok(DECK_B.includes('class="rounded-lg min-w-0 shrink-0 whitespace-nowrap tabular-nums'), 'conteneur borné, insécable, chiffres tabulaires');
  // ALC-375 : le volume passe par la loi PARTAGÉE (même unité, même signe, même virgule partout).
  // ALC-428 : le volume se règle au POTENTIOMÈTRE et s'écrit toujours par la loi unique ALC-375 —
  // `deckVolumeDbText` est passée au composant, aucune vue ne reformate « +3.0 dB » à la main.
  assert.ok(DECK_B.includes('valueText={deckVolumeDbText}'), 'volume exprimé en dB par la loi unique');
  assert.ok(!/volumeDb\.toFixed\(1\)/.test(DECK_B), 'aucun format de volume recopié dans la vue');
  // Le BPM effectif n’est plus répété sur la façade : il reste sur la pastille, le pitch garde son infobulle.
  // Le BPM effectif reste sur la pastille de façade ; la rangée de PITCH n'en porte plus aucun, et la
  // seule autre occurrence est l'étiquette de tag ID3 (donnée de source, pas un afficheur).
  assert.ok(!/pitchPercent >= 0 \? '\+' : ''\}\{deck\.pitchPercent\}% \(\{effectiveBpm/.test(DECK_B), 'la rangée de pitch ne répète plus le BPM');
  // Exactement DEUX sites, tous deux assumés : la pastille de façade et l'infobulle du potentiomètre
  // de cadence (ALC-428). La rangée de réglage elle-même n'écrit plus jamais le BPM.
  assert.equal((DECK_B.match(/effectiveBpm\.toFixed\(1\)\} BPM/g) ?? []).length, 2, 'pastille + infobulle du pot, aucune autre');
  // ALC-428 : la chaîne base → effectif n'est pas perdue — elle est l'infobulle du potentiomètre de
  // cadence, et c'est le composant partagé qui la rend (`title={hint}`).
  assert.match(DECK_B, /hint=\{deck\.filePath[\s\S]{0,220}?\$\{deck\.baseBpm\.toFixed\(1\)\} → \$\{effectiveBpm\.toFixed\(1\)\} BPM/, 'la chaîne base → effectif reste accessible');
  assert.ok(src('components/VzPot.svelte').includes('title={hint}'), 'l’infobulle est rendue par le composant');
});
