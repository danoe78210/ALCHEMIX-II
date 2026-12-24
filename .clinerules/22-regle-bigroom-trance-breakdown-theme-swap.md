# 22 — Règle Métier — Big Room / Electro × Trance Breakdown Theme-Swap (124–132 BPM, instrumental)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `bigroom-trance-breakdown-theme-swap` (spécialité IA Chef d'Orchestre, ALC-398). Cette fiche
> documente la règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions
> de mixage vivent dans `src/lib/audio/stemMix.ts` (`BIGROOM_TRANCE_RULE`,
> `evaluateBigroomTranceCompatibility`, `computeBigroomTrancePlan`) ; l'automate de lecture est
> `startBigroomTranceMashup` (`src/lib/stores/mixer.svelte.ts`) et la partition de référence est
> `tests/fixtures/bigroom-trance-score.json` (embarquée dans `bootstrap_scores.json`).

**Règle instrumentale** : aucune platine ne porte de lead vocal — la Platine B apporte un **thème
mélodique** (`other` seul) injecté dans les breakdowns, à la place de la batterie du socle.

## 1. Rôles

- **Platine A = socle Club / Big Room** : `drums` + `bass` + `other` — présent à l'intro, sur les
  **drops** et à l'outro.
- **Platine B = thème mélodique de breakdown** : `other` seul, `drums`/`bass`/`vocals` **mutés en
  permanence** (preset `theme`). B n'est audible que dans les deux breakdowns.
- Présidence : détection réservée aux duos **sans voix dominante** (`vocalActivityRatio < 0,12` des
  deux côtés) — dès qu'une voix est présente, les règles vocales reprennent la main.

## 2. Compatibilité — condition d'entrée de la règle

- **Harmonie mineure stricte** : socle en mode **mineur** (`*A`) et intervalle **0 pas** (même clé, ou
  relative `A ↔ B`) **ou ±1 quinte** — la tolérance la plus large du jeu de règles avec l'écart 7 %.
- Clé STRICTE : une clé absente ou illisible ne retombe jamais sur le repli silencieux `1B` de
  `parseCamelot`.
- **Tempo** : les deux platines dans **124–132 BPM** avec un écart **≤ 7 %** autour du tempo maître
  (Platine A) ; **Key Lock `preservesPitch = true`**.
- Routage : spécialité **`bigroom-trance-breakdown-theme-swap`**, creux médium associé **1 800 Hz**.

## 3. Égalisation

- **Passe-haut `140 Hz` sur `B.other`** : élimine tout grave résiduel du thème pendant les breakdowns
  (armé sur le stem, donc actif chaque fois que le thème est audible).
- **Creux `−3,0 dB` à `1 800 Hz` (`Q = 1,2`)** sur **`A.other` lorsque `B.other` est actif** —
  c'est-à-dire exactement pendant les deux breakdowns (`duckWindows` = fenêtres du thème).

## 4. Dramaturgie (grille 4 temps, partition de référence M1–M96)

| Mesure | Deck A (socle club) | Deck B (thème) | Intention |
| --- | --- | --- | --- |
| 1 | `drums, bass, other` | — | Intro club Big Room (16 mes) |
| 17 | `other` (`filterA` LPF 1 200 Hz, rampe 16 temps) | `other` | **Breakdown 1 & build-up** — batterie et basse du socle coupées, thème B en montée (16 mes) |
| 33 | `drums, bass, other` (filtre à plat) | — | **Drop 1** — impact pur A, thème coupé net (16 mes) |
| 49 | `other` (LPF 1 200 Hz, rampe 16 temps) | `other` | **Breakdown 2 & build-up** — retour du thème (16 mes) |
| 65 | `drums, bass, other` | — | **Drop 2** — climax A (16 mes) |
| 81 | `drums, bass, other` | — | Outro club DJ (16 mes) |

Le rythme est régulier : **six blocs de 16 mesures** (128 temps), theme-swap aux frontières M17, M33,
M49, M65, M81. Aucune mesure ne superpose les deux socles percussifs : pendant les breakdowns le
socle se réduit à `other`.

## 5. Automate de lecture

`startBigroomTranceMashup` (60 fps sur `A.elapsedSeconds`) : chaque section impose les stems du socle,
le filtre (`filterA`), l'ouverture du thème B et le creux. Le thème démarre au **temps 1 de M17**, la
Platine B gardant `drums`/`bass`/`vocals` fermés en permanence. Arrêt propre dès qu'un transport
s'arrête ; le geste manuel du DJ reste souverain.

## 6. Partition de référence

`tests/fixtures/bigroom-trance-score.json` — *Animals × Children — 4A*, **128,0 BPM**,
`archetype bigroom-trance-breakdown-theme-swap`, 6 repères (M1/M17/M33/M49/M65/M81), `deckB.role`
= **`theme`**. Embarquée telle quelle dans `bootstrap_scores.json` (entrée
`bigroom-trance-breakdown-theme-swap`). Les rampes de montée sont de **16 temps** (contrat respecté).

Télémétrie : clé `4A` des deux côtés et tempo maître `128,0` porté par le socle A ; genres pris aux
libellés de la règle ; `vocalActivity` / `drumsEnergy` non mesurés et restent absents.

## 7. Contrats

- `tests/bigroomTrance.test.ts` — 18 cas : mineur strict, intervalle 0 **ou** ±1 quinte (2 pas
  refusés), fenêtre 124–132, écart 7 %, repli sans NaN, routage **instrumental uniquement** (une voix
  côté B écarte la règle), jalons M17/M33/M65/M81, intro club, breakdown (coupe batterie + basse,
  LPF ≤ 16 temps), drops (thème coupé net, filtre à plat), outro, six blocs de 16 mesures, fenêtres
  thème/creux identiques, égalisation.
- `tests/bigroomTranceSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (parseur canonique, `role: theme`, aucune voix), entrée d'amorçage identique à la
  référence, câblage Rust/export (`entry_bar = 17`).
- Miroir Rust : `chef_llm.rs::detect_specialty` (aucune voix dominante, mineur strict, 0 ou ±1 quinte,
  124–132 BPM, écart ≤ 7 %), `deck_roles` → `rhythmic-bed` / **`theme`**, `archetype_for` →
  `club-blend`, `entry_bar = 17`.