# 18 — Règle Métier — Ambient-to-Drop & Breaks Instrumentaux Sombres (98–108 BPM)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `ambient-downtempo-dub-breaks` (spécialité IA Chef d'Orchestre, ALC-394). Cette fiche documente la
> règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions de mixage
> vivent dans `src/lib/audio/stemMix.ts` (`AMBIENT_DROP_RULE`, `evaluateAmbientDropCompatibility`,
> `computeAmbientDropPlan`) ; l'automate de lecture est `startAmbientDropMashup`
> (`src/lib/stores/mixer.svelte.ts`) et la partition de référence est
> `tests/fixtures/ambient-drop-score.json` (embarquée dans `bootstrap_scores.json`).

Une voix aérienne (Dream-Pop / Indie) posée sur un socle Electro-Rock / Synthwave atmosphérique :
la dramaturgie est faite d'**ambiance filtrée puis de drops et de breaks instrumentaux**.

## 1. Rôles

- **Platine A = socle Electro-Rock / Synthwave atmosphérique** : `drums` + `bass` + `other` ; le stem
  `vocals` de A **n'est jamais ouvert** (le socle ne chante sur aucune mesure).
- **Platine B = voix éthérée / Dream-Pop / Indie** : `vocals` seul sur les couplets, muet au
  prologue, dans les interludes, le grand break et l'outro.

## 2. Compatibilité — condition d'entrée de la règle

- **Harmonie mineure stricte** : même clé Camelot (0 pas sur la roue) **ou** relative (`A ↔ B`), ET
  le socle en mode **mineur** (`*A`) — une paire en majeur est refusée même à clé identique.
- Clé STRICTE : une clé absente ou illisible ne retombe jamais sur le repli silencieux `1B` de
  `parseCamelot`.
- **Tempo** : les deux platines dans **98–108 BPM** avec un écart **≤ 4 %** autour du tempo maître
  (Platine A) ; **Key Lock `preservesPitch = true`**.
- Une voix aérienne côté B (`vocalActivityRatio ≥ 0,25`). Routage : spécialité
  **`ambient-downtempo-dub-breaks`**, creux médium associé **2 100 Hz**.

## 3. Égalisation — Vocal Pocket & Espace

- **Passe-haut `120 Hz`** sur le stem `vocals` de la platine B.
- **Creux `−4,0 dB` à `2 100 Hz` (`Q = 1,3`)** sur **`A.other` pendant les couplets uniquement**
  (`duckWindows`) : les médiums se dégagent sans assécher la réverbération vocale ; aucun creux au
  prologue, dans les interludes, le break ni l'outro.

## 4. Dramaturgie (grille 4 temps, partition de référence M1–M104)

| Mesure | Deck A (socle) | Deck B (voix) | Intention |
| --- | --- | --- | --- |
| 1 | `other` (`filterA` LPF 1 200 Hz, rampe 16 temps) | — | Prologue ambient filtré, **sans batterie** (8 mes) |
| 9 | `drums, bass, other` (filtre rendu à plat) | `vocals` | **Drop simultané** beat + voix — couplet 1 (12 mes) |
| 21 | `drums, bass` | — | Interlude groove basse/batterie (8 mes) |
| 29 | `drums, bass, other` | `vocals` | Couplet 2 — voix B sur tapis aéré (12 mes) |
| 41 | `drums, bass, other` | — | **Grand break instrumental** à pleine puissance, sans texte (16 mes, M41–M56) |
| 57 | `drums, bass, other` | `vocals` | Couplet 3 — retour intimiste (12 mes) |
| 69 | `drums, bass` | — | Respiration rythmique (8 mes) |
| 77 | `drums, bass, other` | `vocals` | Couplet final — apesanteur (12 mes) |
| 89 | `drums, bass, other` (`filterA` LPF 900 Hz, rampe 16 temps) | — | **Outro instrumentale filtrée de 16 mesures** |

Contraintes de forme : interludes de **8 mesures** entre les couplets, grand break de **16 mesures**
au milieu, outro **≤ 16 mesures** (plafond dur **24**) — jamais davantage.

## 5. Automate de lecture

`startAmbientDropMashup` (60 fps sur `A.elapsedSeconds`) : la partition est appliquée **section par
section** (stems de socle ouverts, `filterA`, voix B, ducking), la voix B étant pré-cuée au **temps 1
de M9** — le prologue se joue donc `other` seul, batterie muette, LPF 1 200 Hz. Arrêt propre dès
qu'un transport s'arrête ; le geste manuel du DJ reste souverain.

## 6. Partition de référence

`tests/fixtures/ambient-drop-score.json` — *Into the Black — 8A*, **104,5 BPM**,
`archetype ambient-downtempo-dub-breaks`, 9 repères (M1/M9/M21/M29/M41/M57/M69/M77/M89). Elle est
embarquée telle quelle dans `bootstrap_scores.json` (entrée `ambient-downtempo-dub-breaks`).

⚠️ **Écart au contrat signalé et normalisé** : la partition de référence demande au repère M89 une
rampe de **32 temps** (`filterA: lpf 900 Hz, rampBeats 32`). Le format MashupArrangementScore borne
`rampBeats` à **0,25..16** (parseur TS : `Math.min(16, …)` ; validateur Rust `validate_filter`) : la
fixture et l'entrée embarquée portent donc **16 temps**, et les deux bornes sont verrouillées par des
tests (`validate_arrangement_json_bounds_filters` côté Rust, `ambientDropSpecialty` côté TS).

Télémétrie : clé `8A` des deux côtés et tempo maître `104,5` porté par le socle A ; genres pris aux
libellés de la règle ; `vocalActivity` / `drumsEnergy` ne sont pas mesurés et restent absents.

## 7. Contrats

- `tests/ambientDrop.test.ts` — 17 cas : harmonie mineure stricte (majeur refusé), fenêtre 98–108,
  écart 4 % exact, repli sans NaN, priorité du pont caméo quand les deux platines chantent, jalons
  M9/M41/M89, prologue sans batterie, interludes, quatre couplets, break sans texte, outro bornée,
  ducking par couplet, Vocal Pocket & Espace.
- `tests/ambientDropSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (parseur canonique, aucune voix de socle, filtre d'outro normalisé), entrée d'amorçage
  identique à la référence, câblage Rust/export.
- Miroir Rust : `chef_llm.rs::detect_specialty` (voix B, mineur strict, 98–108 BPM, écart ≤ 4 %),
  `deck_roles` → `rhythmic-bed` / `vocal-lead`, `archetype_for` → `club-blend`, `entry_bar = 9`.