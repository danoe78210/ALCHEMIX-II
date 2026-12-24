# 26 — Règle Métier — Breakbeat / Trip-Hop × Voix Funk-Soul Rythmique (92–102 BPM, mineur)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `breakbeat-french-funk-soul-groove` (spécialité IA Chef d'Orchestre, ALC-402). Cette fiche documente
> la règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions de mixage
> vivent dans `src/lib/audio/stemMix.ts` (`BREAKBEAT_FUNK_RULE`,
> `evaluateBreakbeatFunkCompatibility`, `computeBreakbeatFunkPlan`) ; l'automate de lecture est
> `startBreakbeatFunkMashup` (`src/lib/stores/mixer.svelte.ts`) et la partition de référence est
> `tests/fixtures/breakbeat-funk-score.json` (embarquée dans `bootstrap_scores.json`).

Groove organique syncopé tenu par des **micro-breaks percussifs secs** de 4 mesures et un **pont
aéré sans basse**, sous une voix Funk-Soul très rythmique.

## 1. Rôles

- **Platine A = socle Breakbeat / Hip-Hop organique** : `drums` + `bass` + `other` ; le stem `vocals`
  de A **n'est jamais ouvert**.
- **Platine B = voix Funk-Soul rythmique et expressive** : `vocals` seul (ses `drums`/`bass`/`other`
  restent fermés), présente sur les trois cycles et le refrain final.

## 2. Compatibilité — condition d'entrée de la règle

- **Harmonie mineure stricte** : socle en mode **mineur** (`*A`) et même clé (0 pas) ou relative
  (`A ↔ B`). Clé STRICTE : une clé illisible ne retombe pas sur le repli `1B` de `parseCamelot`.
- **Tempo** : **92–102 BPM** des deux côtés, écart **≤ 4 %**, **Key Lock `preservesPitch = true`**.
- Une voix côté B (`vocalActivityRatio ≥ 0,25`).
- Routage : spécialité **`breakbeat-french-funk-soul-groove`**, creux associé **1 900 Hz**.

⚠️ **Précédence** : la branche est évaluée **avant l'ambient-drop** (ALC-394, 98–108 BPM, mineure
elle aussi). Dans le recouvrement **98–102 BPM**, la règle breakbeat prend donc la main — et les deux
règles conservent leur propre partition de référence (97 BPM ici, 104,5 BPM pour l'ambient-drop).
C'est vérifié par test dans les deux sens.

## 3. Égalisation — Vocal Pocket Funk

- **Passe-haut `115 Hz`** sur le stem `vocals` de la platine B.
- **Creux `−3,0 dB` à `1 900 Hz` (`Q = 1,2`)** sur **`A.other` pendant les couplets et refrains**
  (`duckWindows` : cycles 1, 2, 3 et refrain final climax) : préserver la clarté du **phrasé
  syncopé**. Aucun creux à l'intro, dans les micro-breaks, le pont aéré ni l'outro.

## 4. Dramaturgie (grille 4 temps, partition de référence M1–M96)

| Mesure | Deck A (socle) | Deck B (voix) | Intention |
| --- | --- | --- | --- |
| 1 | `drums, bass, other` | — | Intro breakbeat, percussions & scratchs (8 mes) |
| 9 | `drums, bass, other` | `vocals` | Couplet 1 & refrain 1 (24 mes) |
| 33 | `drums, bass` | — | **Micro-break percussif sec 1** (4 mes, sans voix) |
| 37 | `drums, bass, other` | `vocals` | Couplet 2 & refrain 2 (20 mes) |
| 57 | `drums, bass` | — | **Micro-break percussif sec 2** (4 mes, sans voix) |
| 61 | `drums, bass, other` | `vocals` | Couplet 3 & refrain 3 — montée (12 mes) |
| 73 | `drums, other` (`filterA` **HPF 220 Hz**, rampe 4 temps) | — | **Pont aéré** piano & groove léger — **sans basse** (8 mes) |
| 81 | `drums, bass, other` (filtre à plat) | `vocals` | **Refrain final climax** — scat & soul (8 mes) |
| 89 | `drums, bass, other` (`filterA` LPF 1 400 Hz, rampe 16 temps) | — | Outro groove & piano (8 mes) |

Total : **96 mesures**. Deux micro-breaks identiques (4 mes, batterie + basse seuls) encadrent le
second cycle ; le pont aéré est le seul endroit où la **basse disparaît**.

## 5. Automate de lecture

`startBreakbeatFunkMashup` (60 fps sur `A.elapsedSeconds`) : chaque section impose ses stems de socle,
son filtre (`filterA`), la voix et le creux. La voix est pré-cuée au **temps 1 de M9** ; la Platine A
ne chante jamais. Arrêt propre dès qu'un transport s'arrête ; le geste manuel du DJ reste souverain.

## 6. Partition de référence

`tests/fixtures/breakbeat-funk-score.json` — *Ensemble — 9A*, **97,0 BPM**, `archetype
breakbeat-french-funk-soul-groove`, 9 repères (M1/M9/M33/M37/M57/M61/M73/M81/M89),
`deckB.entryBar = 9`. Embarquée telle quelle dans `bootstrap_scores.json` (entrée
`breakbeat-french-funk-soul-groove`). Toutes les rampes (4 temps au pont, 16 temps à l'outro) sont
dans le contrat (0,25..16).

Télémétrie : clé `9A` des deux côtés et tempo maître `97,0` porté par le socle A ; genres pris aux
libellés de la règle ; `vocalActivity` / `drumsEnergy` non mesurés et restent absents.

## 7. Contrats

- `tests/breakbeatFunk.test.ts` — 19 cas : mineur strict (majeur refusé), fenêtre 92–102, écart 4 %,
  repli sans NaN, jalons M9/M33/M57/M73/M81/M89 et format 96 mesures, trois cycles 24/20/12,
  **deux micro-breaks secs batterie + basse sans voix**, pont aéré **sans basse** + HPF 220 Hz,
  refrain final à filtre plat, outro LPF 1 400 Hz, intro sans voix, contiguïté, creux aligné sur les
  quatre sections chantées, Vocal Pocket Funk.
- `tests/breakbeatFunkSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (parseur canonique, micro-breaks et pont conformes), entrée d'amorçage identique à la
  référence, câblage Rust/export (branche **avant** l'ambient-drop).
- Miroir Rust : `chef_llm.rs::detect_specialty` (voix B ≥ 0,25, mineur strict, 0 pas ou relatif,
  92–102 BPM, écart ≤ 4 %, **avant** la branche ambient-drop), `deck_roles` → `rhythmic-bed` /
  `vocal-lead`, `archetype_for` → `club-blend`, `entry_bar = 9`.