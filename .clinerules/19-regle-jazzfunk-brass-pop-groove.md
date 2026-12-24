# 19 — Règle Métier — Jazz-Funk Cuivré × Pop-Rock 80s (100–108 BPM, mode majeur)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `jazzfunk-brass-pop-groove` (spécialité IA Chef d'Orchestre, ALC-395). Cette fiche documente la
> règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions de mixage
> vivent dans `src/lib/audio/stemMix.ts` (`JAZZFUNK_BRASS_RULE`, `evaluateJazzfunkBrassCompatibility`,
> `computeJazzfunkBrassPlan`) ; l'automate de lecture est `startJazzfunkBrassMashup`
> (`src/lib/stores/mixer.svelte.ts`) et la partition de référence est
> `tests/fixtures/jazzfunk-brass-score.json` (embarquée dans `bootstrap_scores.json`).

Un socle **Jazz-Funk / Acid-Jazz organique** sous une **voix Pop-Rock chorale**, dramaturgie
« Sparse Verse & Brass Breaks » : couplets épurés, breaks cuivres sans voix.

## 1. Rôles

- **Platine A = socle Jazz-Funk / Acid-Jazz organique** : `drums` + `bass` + `other` (Rhodes,
  cuivres, flûte) ; le stem `vocals` de A **n'est jamais ouvert**.
- **Platine B = voix Pop-Rock rythmée et chorale** : `vocals` seul sur les cycles couplet/refrain et
  le climax ; muet à l'intro, dans les interludes cuivres et l'outro.

## 2. Compatibilité — condition d'entrée de la règle

- **Harmonie MAJEURE stricte** : même clé Camelot (0 pas sur la roue) **ou** relative (`A ↔ B`), ET
  le socle en mode **majeur** (`*B`) — une paire en mineur est refusée même à clé identique.
- Clé STRICTE : une clé absente ou illisible ne retombe jamais sur le repli silencieux `1B` de
  `parseCamelot`.
- **Tempo** : les deux platines dans **100–108 BPM** avec un écart **≤ 4 %** autour du tempo maître
  (Platine A) ; **Key Lock `preservesPitch = true`**.
- Une voix côté B (`vocalActivityRatio ≥ 0,25`). Routage : spécialité
  **`jazzfunk-brass-pop-groove`**, creux médium associé **2 200 Hz**.

## 3. Égalisation — Vocal Pocket Cuivres

- **Passe-haut `120 Hz`** sur le stem `vocals` de la platine B.
- **Creux `−3,5 dB` à `2 200 Hz` (`Q = 1,3`)** sur **`A.other` pendant les couplets**
  (`duckWindows`) : l'éclat des cuivres est dompté et les chœurs respirent ; aucun creux à l'intro,
  dans les interludes ni dans l'outro.

## 4. Dramaturgie (grille 4 temps, partition de référence M1–M96)

| Mesure | Deck A (socle) | Deck B (voix) | Intention |
| --- | --- | --- | --- |
| 1 | `drums, bass` | — | Intro percussive & basse funk (4 mes) |
| 5 | `drums, bass, other` | — | Entrée Rhodes & cuivres (4 mes) |
| 9 | `drums, bass, other` | `vocals` | Cycle 1 — couplet 1 & refrain 1, voix B (16 mes, M9–M24) |
| 25 | `drums, bass, other` | — | **Interlude 1** — flûte & cuivres **sans voix** (8 mes) |
| 33 | `drums, bass, other` | `vocals` | Cycle 2 — couplet 2 & refrain 2, voix B & chœurs (16 mes, M33–M48) |
| 49 | `drums, bass, other` | — | **Interlude 2** — break saxophone & fanfare cuivres (8 mes) |
| 57 | `drums, bass, other` | `vocals` | **Couplet 3 + double refrain climax cuivré** (24 mes, M57–M80) |
| 81 | `drums, bass, other` (`filterA` LPF 1 400 Hz, rampe 16 temps) | — | **Outro jam cuivres** resserrée (16 mes, M81–M96) |

Contraintes de forme : intro de groove **progressif** (batterie + basse puis `other`), deux cycles de
**16 mesures** encadrant des interludes **sans voix** de 8 mesures, climax de **24 mesures**, outro
**≤ 16 mesures** avec une rampe **≤ 16 temps** (contrat de partition : `rampBeats` ∈ 0,25..16).

## 5. Automate de lecture

`startJazzfunkBrassMashup` (60 fps sur `A.elapsedSeconds`) : la partition est appliquée **section par
section** (stems de socle ouverts, `filterA`, voix B, ducking), la voix B étant pré-cuée au **temps 1
de M9**. La voix A n'est jamais ouverte, et l'automate s'arrête proprement dès qu'un transport
s'arrête ; le geste manuel du DJ reste souverain.

## 6. Partition de référence

`tests/fixtures/jazzfunk-brass-score.json` — *Walk Like an Egyptian — 1B*, **103,5 BPM**,
`archetype jazzfunk-brass-pop-groove`, 8 repères (M1/M5/M9/M25/M33/M49/M57/M81). Elle est embarquée
telle quelle dans `bootstrap_scores.json` (entrée `jazzfunk-brass-pop-groove`). Sa rampe d'outro est
de **16 temps**, déjà conforme au contrat (aucune normalisation nécessaire, contrairement à ALC-394).

Télémétrie : clé `1B` des deux côtés et tempo maître `103,5` porté par le socle A ; genres pris aux
libellés de la règle ; `vocalActivity` / `drumsEnergy` ne sont pas mesurés et restent absents.

## 7. Contrats

- `tests/jazzfunkBrass.test.ts` — 18 cas : harmonie majeure stricte (mineur refusé), fenêtre
  100–108, écart 4 % exact, repli sans NaN, priorité du pont caméo quand les deux platines chantent,
  jalons M9/M57/M81, intro progressive 4+4, cycles 16, interludes sans voix, climax 24, outro 16
  bornée, ducking sur les trois sections chantées, Vocal Pocket Cuivres.
- `tests/jazzfunkBrassSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (parseur canonique, aucune voix de socle, rampe ≤ 16), entrée d'amorçage identique à la
  référence, câblage Rust/export.
- Miroir Rust : `chef_llm.rs::detect_specialty` (voix B, majeur strict, 100–108 BPM, écart ≤ 4 %),
  `deck_roles` → `rhythmic-bed` / `vocal-lead`, `archetype_for` → `club-blend`, `entry_bar = 9`.