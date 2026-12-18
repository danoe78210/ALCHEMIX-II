// ALC-357 : contrat du mini-ruban panoramique, des blocs en capsule et des familles de commandes.
// Vérifié sur le markup réel : une régression (ruban sans aperçu, suivi non désactivable, bloc redevenu
// carré, commande sortie de sa famille) casse ce fichier.
// Lancement : node --import ./tests/loader.mjs --test tests/rollScrubber.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { UI_LABELS } from '$lib/utils/uiLabels';

// Sources écrites en CRLF sous Windows : normaliser pour que les assertions multi-lignes tiennent.
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
const ROLL = read('../src/lib/components/ArrangementRoll.svelte');
const ORGAN = read('../src/lib/components/BarrelOrganView.svelte');
const CENTER = read('../src/lib/components/MixerCenter.svelte');

test('ALC-357 — ruban : piste = axe entier, aperçu réel, tête marquée, pouce en %', () => {
  assert.ok(ROLL.includes('data-testid="roll-scrubber"') && ROLL.includes('data-testid="roll-scrollbar"'), 'ruban et piste présents');
  assert.ok(ROLL.includes('role="scrollbar"') && ROLL.includes('aria-controls="roll-body"'), 'piste annoncée comme barre de défilement, liée au corps du Rouleau');
  assert.ok(ROLL.includes('aria-valuemin={1}') && ROLL.includes('aria-valuemax={Math.max(1, axis - windowBars + 1)}') && ROLL.includes('aria-valuenow={Math.round(viewStartOv)}'), 'position RÉELLE de la fenêtre annoncée (en suivi, la valeur vient du défilement, plus d’une variable de geste)');
  assert.ok(ROLL.includes('aria-valuetext={`${windowText} — '), 'valeur lisible en toutes lettres');
  assert.ok(ROLL.includes('data-testid="roll-overview"') && ROLL.includes('rollOverviewSpans(registerRows, axis)'), 'aperçu des zones actives calculé par la loi pure');
  assert.ok(ROLL.includes('--ov:{sp.intensity}'), 'densité réelle portée par la travée d’aperçu (aucune barre décorative)');
  assert.ok(ROLL.includes('data-testid="roll-scroll-thumb"') && ROLL.includes('left:{thumb.leftPct}%;width:{thumb.widthPct}%'), 'pouce en % de l’axe (aucun pixel figé)');
  assert.ok(ROLL.includes('data-testid="roll-scrub-window"'), 'fenêtre courante affichée (M…–M…)');
});

test('ALC-357 — ruban : glisser, cliquer, molette et clavier déplacent la fenêtre', () => {
  assert.ok(ROLL.includes('onpointerdown={onThumbDown}') && ROLL.includes('onpointermove={onThumbMove}') && ROLL.includes('onpointerup={onThumbUp}'), 'glisser-déposer du pouce');
  assert.ok(ROLL.includes('setPointerCapture?.(e.pointerId)'), 'capture du pointeur (le glisser ne se perd pas hors du pouce)');
  // ALC-368 : le clic applique l'AIMANTATION de la grille courante, sauf si Maj est maintenue.
  assert.ok(ROLL.includes('onclick={onTrackClick}') && ROLL.includes('seekToBar(viewStart + Math.floor((windowBars - 1) / 2), e.shiftKey)'), 'clic sur la piste : fenêtre centrée + platine maître au centre');
  assert.ok(ROLL.includes('onwheel={scrubByWheel}') && ROLL.includes('rollWheelStart(viewStart'), 'molette : déplacement de la fenêtre');
  assert.ok(ROLL.includes('onwheel={scrubByWheel}') && ROLL.match(/onwheel=\{scrubByWheel\}/g)!.length >= 2, 'molette active aussi sur le corps de la grille');
  assert.ok(ROLL.includes('onkeydown={onTrackKey}') && ROLL.includes("Home: -axis, End: axis"), 'clavier : flèches, Page et origine');
  assert.ok(ROLL.includes('touch-action: none'), 'gestes tactiles maîtrisés sur le pouce');
});

test('ALC-357 — suivi : actif par défaut, coupé par tout geste manuel, rétabli par sa touche', () => {
  assert.ok(ROLL.includes('follow = $bindable(true)'), 'le suivi est lié au rail TRANSPORT');
  assert.ok(ROLL.includes('function stopFollow()') && ROLL.includes('follow = false;\n      viewStart = viewStartOv;'), 'un geste manuel coupe le suivi et recale le départ manuel sur la fenêtre RÉELLE (une seule fois)');
  const stops = ROLL.match(/stopFollow\(\);/g) ?? [];
  assert.ok(stops.length >= 4, `pouce, piste, molette et clavier coupent tous le suivi (${stops.length} appels)`);
  // ALC-361 : le suivi pose la barre de lecture sur la position — défilement continu, sans saut de page.
  assert.ok(ROLL.includes('orgueViewStart(paperBar, axis, windowBars, { follow, manualStart: viewStart })'), 'le suivi défile en continu sous la barre de lecture');
  // ALC-368 : la touche SUIVI du bas est retirée ; l'état est porté par la rangée 1 de l'Orgue.
  assert.ok(!ROLL.includes('data-testid="roll-follow"'), 'aucun doublon SUIVI dans le Rouleau');
  // ALC-368 : les libellés de suivi sont désormais portés par la rangée 1 de l'Orgue.
  assert.ok(ORGAN.includes('UI_LABELS.rollFollow') && ORGAN.includes('UI_LABELS.rollFollowOn') && ORGAN.includes('UI_LABELS.rollFollowOff'), 'libellés de suivi dans le dictionnaire (rail TRANSPORT)');
  // Le rail TRANSPORT de l'Orgue pilote le même état (aucun doublon de logique).
  assert.ok(ORGAN.includes('bind:follow={rollFollow}') && ORGAN.includes('let rollFollow = $state(true)'), 'suivi partagé Orgue ↔ Rouleau');
  assert.ok(ORGAN.includes('data-testid="organ-follow"') && ORGAN.includes('aria-pressed={rollFollow}'), 'touche de suivi dans la famille TRANSPORT');
});

test('ALC-357 — blocs : capsules arrondies, motif intérieur, contraste des inactifs réduit', () => {
  // Capsule du bloc : coins généreux, dégradé, liseré, et variante effacée hors lecture.
  assert.ok(/\.vz-roll-chapter \{[\s\S]*?border-radius: 10px;/.test(ROLL), 'bloc en capsule');
  assert.ok(/\.vz-roll-chapter \{[\s\S]*?box-shadow: inset 0 0 0 1px/.test(ROLL), 'liseré du bloc');
  assert.ok(/\.vz-roll-chapter:not\(\.on\) \{/.test(ROLL), 'bloc inactif atténué');
  // Picot : capsule + micro-ondulation intérieure sur les registres réellement posés.
  // ALC-368 : la maquette « Venezia sombre » veut une FENTE arrondie (rayon 15 px), plus la capsule.
  assert.ok(/\.vz-perf \{[\s\S]*?border-radius: 15px;/.test(ROLL), 'perforation en fente arrondie (rayon 15 px)');
  // ALC-368 : valeurs exactes de la maquette (`.blk`) — anneau intérieur + ombre portée.
  assert.ok(ROLL.includes('box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.4), 0 2px 6px rgba(0, 0, 0, 0.6);'), 'relief et ombre de la perforation');
  assert.ok(ROLL.includes('linear-gradient(90deg, rgba(14, 11, 9, 0.62) var(--p), transparent var(--p))'), 'la part déjà lue assombrit la perforation (variable --p)');
  assert.ok(ROLL.includes('.vz-perf.a::after, .vz-perf.b::after') && ROLL.includes('repeating-linear-gradient'), 'motif intérieur du picot');
  assert.ok(ROLL.includes('.vz-perf.a.off::after, .vz-perf.b.off::after, .vz-perf.breath::after { opacity: 0; }'), 'aucun motif sur un registre muet');
  // ALC-368 : la couleur de platine passe par `--c` (maquette : `.blk{--c:var(--a)}` / `.blk.B{--c:var(--b)}`).
  assert.ok(/\.vz-perf \{[\s\S]*?--c: var\(--vz-a, #3fb58a\);/.test(ROLL) && ROLL.includes('.vz-perf.b { --c: var(--vz-b, #3e8fc4); }'), 'couleur de platine par variable --c');
  assert.ok(/\.vz-perf-filter \{[\s\S]*?border-radius: 999px;/.test(ROLL), 'pastille de filtre en capsule');
  assert.ok(ROLL.includes('.vz-reg-lane.empty.a') && ROLL.includes('.vz-reg-lane.empty.b'), 'registres sans picot effacés');
});

test('ALC-365 — barre haute épurée : UNE barre, aucun libellé de catégorie, aucun orphelin', () => {
  // 1. Suppression des libellés de catégorie et des éléments peu pertinents.
  assert.equal((ORGAN.match(/data-testid="organ-fam-/g) ?? []).length, 0, 'plus aucun libellé de famille (TRANSPORT, ÉDITION & IA, IA, SAUVEGARDE & ÉTAT…)');
  assert.ok(!ORGAN.includes('vz-organ-fam') && !ORGAN.includes('vz-organ-fam-sep'), 'aucune trace de filet ou de pastille de famille');
  assert.ok(!ORGAN.includes('vz-organ-star') && !ORGAN.includes('vz-organ-rate'), 'widget d’étoiles retiré');
  assert.ok(!ORGAN.includes('vz-organ-recipe') && !ORGAN.includes("'MOTIF ACTIF'"), 'badge MOTIF ACTIF retiré');
  assert.ok(!ORGAN.includes('vz-organ-concept') && !ORGAN.includes('data-testid="organ-concept"'), 'pastille CONCEPT retirée');
  assert.ok(!ORGAN.includes('vz-organ-conduct') && !ORGAN.includes('data-testid="organ-commentary"'), 'ligne de conduite supprimée du rail');
  // Le « ✕ » ambigu est remplacé par une action explicite.
  assert.ok(ORGAN.includes('data-testid="organ-effacer"') && ORGAN.includes('aria-label="Effacer la partition chargée"'), 'EFFACER nommé et annoncé');
  assert.ok(!/<span class="material-symbols-outlined" aria-hidden="true">close<\/span>/.test(ORGAN), 'plus de croix nue comme seule étiquette');
  // 2. ALC-365 : une barre unique + un pied discret (les deux rails ont disparu).
  assert.equal((ORGAN.match(/class="vz-organ-rail"/g) ?? []).length, 1, 'une seule barre');
  assert.equal((ORGAN.match(/class="vz-organ-foot"/g) ?? []).length, 1, 'un seul pied de vue');
  assert.ok(!ORGAN.includes('vz-organ-rail1') && !ORGAN.includes('vz-organ-rail2'), 'aucun des deux anciens rails');
  assert.equal((ORGAN.match(/data-testid="organ-counter"/g) ?? []).length, 1, 'compteur M<n> / M<axe> conservé (axe de la partition)');
  // 3. Import JSON : bouton nommé + sélecteur de fichier natif, sur le même chemin de validation.
  assert.ok(ORGAN.includes('data-testid="organ-importer"'), 'bouton IMPORTER JSON présent');
  assert.ok(ORGAN.includes('IMPORTER JSON</span>'), 'libellé IMPORTER JSON affiché');
  assert.ok(ORGAN.includes('type="file"') && ORGAN.includes('accept=".json,application/json"'), 'sélecteur de fichier .json');
  assert.ok(ORGAN.includes('aria-label="Importer une partition JSON"'), 'sélecteur annoncé');
  assert.ok(ORGAN.includes('onchange={onPartitionFile}'), 'fichier validé par la même loi que le collage');
  assert.ok(ORGAN.includes('importArrangementScoreText(') && ORGAN.includes('arrPasteError'), 'erreur d’import non bloquante (message + nom de fichier)');
  // 4. Aucun repli imprimé : les longues actions ont une forme courte, les touches critiques un capot fixe.
  assert.ok(ORGAN.includes('.vz-organ-wide') && ORGAN.includes('.vz-organ-compact'), 'formes longue / courte sous 52 rem');
  assert.ok(ORGAN.includes('.vz-organ-fix { display: flex; flex: 0 0 auto; }'), 'les touches critiques ne se compriment pas');
  assert.ok(!/@container \(max-width: 48rem\) \{[\s\S]{0,400}?\.vz-organ-fam/.test(ORGAN), 'plus aucune règle de famille dans les requêtes de conteneur');
});

test('ALC-357 — mixage : balance et AUTO-MIX réunis dans un bloc nommé', () => {
  assert.ok(CENTER.includes('data-testid="mix-block"') && CENTER.includes('data-testid="mix-block-title"'), 'bloc de mixage nommé');
  assert.ok(CENTER.includes('aria-label={UI_LABELS.mixBlockTitle}'), 'bloc annoncé par son intitulé');
  assert.ok(CENTER.includes('{UI_LABELS.mixBlockTitle}'), 'intitulé affiché');
  assert.ok(CENTER.includes('<CrossfaderBar'), 'balance dans le bloc');
  assert.ok(CENTER.includes('data-testid="mix-block-automix"'), 'AUTO-MIX dans le même bloc');
  assert.equal(UI_LABELS.mixBlockTitle, 'MIXAGE — BALANCE & AUTO-MIX');
  assert.equal(UI_LABELS.rollScrollbar, 'RUBAN');
  assert.equal(UI_LABELS.rollFollow, 'SUIVI');
});
