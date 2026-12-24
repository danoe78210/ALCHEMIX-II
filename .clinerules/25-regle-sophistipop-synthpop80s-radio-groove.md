# 25 — Règle Métier — Sophisti-Pop / Soul 80s × Synth-Pop Dance Radio Groove (114–120 BPM)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `sophistipop-synthpop80s-radio-groove` (spécialité IA Chef d'Orchestre, ALC-401). Cette fiche
> documente la règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions
> de mixage vivent dans `src/lib/audio/stemMix.ts` (`SOPHISTIPOP_RADIO_RULE`,
> `evaluateSophistipopRadioCompatibility`, `computeSophistipopRadioPlan`) ; l'automate de lecture est
> `startSophistipopRadioMashup` (`src/lib/stores/mixer.svelte.ts`) et la partition de référence est
> `tests/fixtures/sophistipop-radio-score.json` (embarquée dans `bootstrap_scores.json`).

Format **radio tendu** : le groove synth-pop 80s ne s'arrête jamais, la voix soul/sophisti-pop se
pose dessus, et le seul break du morceau est un retrait de **voix**, pas de socle.

## 1. Rôles

- **Platine A = socle Synth-Pop / Dance-Pop 80s continu** : `drums` + `bass` + `other` — **aucun stem
  n'est jamais retiré** (ni pendant l'intro, ni pendant le break, ni dans la finale) ; `vocals` de A
  jamais ouverte.
- **Platine B = voix Soul / Sophisti-Pop veloutée** : `vocals` seul, muet à l'intro et dans le break,
  présent jusqu'à la sortie douce.

## 2. Compatibilité — condition d'entrée de la règle

- **Harmonie privilégiée** : **même clé** (0 pas) **ou contraste relatif majeur/mineur** (`A ↔ B`) —
  **aucune exigence de mode** sur le socle : le contraste est précisément ce que la règle recherche
  (partition de référence : socle `7B` majeur × voix `7A` mineure).
- Clé STRICTE : une clé illisible ne retombe pas sur le repli `1B` de `parseCamelot`.
- **Tempo** : **114–120 BPM** des deux côtés, écart **≤ 4 %**, **Key Lock `preservesPitch = true`**.
- Une voix côté B (`vocalActivityRatio ≥ 0,25`).
- Routage : spécialité **`sophistipop-synthpop80s-radio-groove`**, creux associé **2 050 Hz**.

⚠️ **Précédence** : la branche est évaluée **après** le deep-layering (ALC-400, 116–124 BPM, socle
**mineur** exigé). Conséquence assumée : dans le recouvrement 116–120 BPM, un duo **à socle mineur**
part en deep-layering, tandis qu'un duo **à socle majeur** (le contraste relatif de cette règle) part
ici — c'est exactement la forme de la partition de référence. Vérifié par test dans les deux sens.

## 3. Égalisation — Vocal Pocket

- **Passe-haut `115 Hz`** sur le stem `vocals` de la platine B.
- **Creux modéré `−3,0 dB` à `2 050 Hz` (`Q = 1,2`)** sur **`A.other` pendant les sections chantées**
  (`duckWindows` : cycle 1 M9–M48, cycle 2 M57–M80, pont M81–M88, finale M89–M104) : garder la
  brillance des synthés sans écraser le timbre vocal. Aucun creux à l'intro ni dans le break.

## 4. Dramaturgie (grille 4 temps, partition de référence M1–M104)

| Mesure | Deck A (socle) | Deck B (voix) | Intention |
| --- | --- | --- | --- |
| 1 | `drums, bass, other` | — | Intro synth-pop 80s, courte (8 mes) |
| 9 | `drums, bass, other` | `vocals` | Couplet 1 + pré-refrain + refrain 1 — voix B continue (40 mes) |
| 49 | `drums, bass, other` | — | **Break hook synthé 80s, sans voix** (8 mes, unique) |
| 57 | `drums, bass, other` | `vocals` | Couplet 2 & refrain 2 (24 mes) |
| 81 | `drums, bass, other` | `vocals` | Pont & relance vocale (8 mes) |
| 89 | `drums, bass, other` (`filterA` LPF 1 600 Hz, rampe 16 temps) | `vocals` | Double refrain final & sortie douce (16 mes) |

Total : **104 mesures**, **un seul** break (M49–M56), groove ininterrompu de M1 à M104.

## 5. Automate de lecture

`startSophistipopRadioMashup` (60 fps sur `A.elapsedSeconds`) : chaque section réaffirme le socle
complet (les trois stems) et n'agit que sur la voix B, le filtre de finale et le creux. La voix est
pré-cuée au **temps 1 de M9**. Arrêt propre dès qu'un transport s'arrête ; le geste manuel du DJ
reste souverain.

## 6. Partition de référence

`tests/fixtures/sophistipop-radio-score.json` — *Smooth Operator — 7A/7B*, **116,5 BPM**,
`archetype sophistipop-synthpop80s-radio-groove`, 6 repères (M1/M9/M49/M57/M81/M89),
`deckB.entryBar = 9`. Embarquée telle quelle dans `bootstrap_scores.json` (entrée
`sophistipop-synthpop80s-radio-groove`). La rampe de finale (1 600 Hz) est de **16 temps**, dans le
contrat (0,25..16).

Télémétrie : clés `7B` (socle) / `7A` (voix) — le contraste relatif annoncé par le titre — et tempo
maître `116,5` porté par le socle A ; genres pris aux libellés de la règle ; `vocalActivity` /
`drumsEnergy` non mesurés et restent absents.

## 7. Contrats

- `tests/sophistipopRadio.test.ts` — 19 cas : même clé et contraste relatif acceptés (aucune exigence
  de mode), clé à 1 pas refusée, fenêtre 114–120, écart 4 %, repli sans NaN, **routage du cas de
  référence (socle majeur × voix mineure)** et **précédence avec le deep-layering** (socle mineur
  116–120 → deep ; 114–116 → radio), jalons M9/M49/M89 et format 104 mesures, intro courte, débit
  chanté de 40 mes, **break unique** de 8 mes sans voix, cycle 2 et pont, finale en fondu,
  **groove continu (aucun stem retiré)**, creux strictement aligné sur les sections chantées,
  Vocal Pocket.
- `tests/sophistipopRadioSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (parseur canonique, socle complet partout, un seul repère muet hors intro : M49),
  entrée d'amorçage identique à la référence, câblage Rust/export (`entry_bar = 9`, ordre des
  branches).
- Miroir Rust : `chef_llm.rs::detect_specialty` (voix B ≥ 0,25, **0 pas — même clé ou relatif**,
  114–120 BPM, écart ≤ 4 %, **après** la branche deep-layering), `deck_roles` → `rhythmic-bed` /
  `vocal-lead`, `archetype_for` → `club-blend`, `entry_bar = 9`.