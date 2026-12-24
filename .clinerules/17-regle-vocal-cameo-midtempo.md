# 17 — Règle Métier — Genre-Flip Mid-Tempo × Pont Caméo Vocal (100–115 BPM)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `vocal-cameo-midtempo` (spécialité IA Chef d'Orchestre, ALC-393). Cette fiche documente la règle
> métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions de mixage
> vivent dans `src/lib/audio/stemMix.ts` : `VOCAL_CAMEO_RULE`,
> `evaluateVocalCameoCompatibility`, `computeVocalCameoPlan` ; l'automate de lecture est
> `startVocalCameoMashup` (`src/lib/stores/mixer.svelte.ts`).

Deux platines **chantées**, mid-tempo, tonalement proches : l'une devient le **socle**, l'autre la
**voix principale**, et le **pont change de chanteur** (Bridge Vocal Swap).

## 1. Rôles

- **Platine A = socle rythmique et harmonique complet** : `drums` + `bass` + `other` actifs sur toute
  la timeline (jamais coupés — le groove ne s'arrête pas).
- **Platine B = voix principale exclusive** : `vocals` seul sur les couplets et les refrains ;
  ses `drums`/`bass`/`other` restent muets (recette `instA_vocB` forcée).
- **Pont caméo** : `B.vocals` est totalement coupée et **`A.vocals`** (stem vocal du socle) assure le
  pont contrasté. **Zéro chevauchement** : aucune mesure où les deux voix chantent.

## 2. Compatibilité — condition d'entrée de la règle

- **Clé Camelot** : même clé (0 pas sur la roue) **ou** relative (`A ↔ B`, ex. `8A` × `8B`). Toute
  autre relation disqualifie la règle (`evaluateVocalCameoCompatibility`).
- Clé STRICTE : une clé absente ou illisible ne retombe jamais sur le repli silencieux `1B` de
  `parseCamelot` — la règle est alors inapplicable.
- **Tempo** : les deux platines dans la fenêtre **100–115 BPM** et un **écart ≤ 4 %** autour du tempo
  maître (Platine A). Borne à 4,00 % exactement acceptée.
- **Key Lock `preservesPitch = true`** : la voix B est pliée de moins de 4 %, le timbre reste intact.
- Routage : spécialité **`vocal-cameo-midtempo`** quand les **deux** platines chantent
  (`vocalActivityRatio ≥ 0,25`) ; le creux médium associé est **1 850 Hz**.

## 3. Égalisation — Vocal Pocket

- **Passe-haut `115 Hz`** sur le stem `vocals` de la platine B.
- **Ducking `−3,5 dB` à `1 850 Hz` (`Q = 1,2`)** sur **`A.other`**, armé **uniquement pendant les
  refrains denses en cordes/cuivres** (`duckWindows`), relâché à la sortie du refrain. Aucun creux
  sur les couplets, la transition, le pont ni l'outro.

## 4. Dramaturgie — Bridge Vocal Swap (grille 4 temps)

| Mesure | Deck A (socle) | Deck B (voix) | Intention |
| --- | --- | --- | --- |
| 1 | `drums, bass, other` | — | Intro instrumentale (M1–M8) |
| 9 | `drums, bass, other` | `vocals` | Couplet 1 — voix B, 16 mes |
| 25 | `drums, bass, other` (+ ducking) | `vocals` | Refrain 1 — 8 mes |
| 33 | `drums, bass, other` | `vocals` | Couplet 2 — 16 mes |
| 49 | `drums, bass, other` (+ ducking) | `vocals` | Refrain 2 — 8 mes (fin M56) |
| 57 | `drums, bass, other` | `vocals` | Transition — demi-couplet voix B (8 mes) |
| 65 | `drums, bass, other, vocals` (+ `filterA` HPF 260 Hz, rampe 2 temps) | — | **Pont caméo — voix A seule** (16 mes) |
| 81 | `drums, bass, other` (+ ducking, `filterA` remis à plat) | `vocals` | Double refrain climax — 16 mes |
| 97 | `drums, bass, other` | — | Outro instrumentale (8–10 mes) |

Total : 96 mesures avant l'outro, outro bornée à la durée réelle du socle.

## 5. Automate de lecture

`startVocalCameoMashup` (60 fps sur `A.elapsedSeconds`) : pré-cue de `B.vocals` au **temps 1 de M9**,
ducking activé/relâché sur les seules fenêtres de refrain, à **M65** `B.vocals` coupée **puis**
`A.vocals` ouverte (l'ordre garantit le zéro chevauchement), à **M81** retour de `B.vocals` (climax),
à **M97** sortie de voix et relâchement du creux. Tout arrêt de transport stoppe l'automate
proprement ; le geste manuel du DJ reste souverain.

## 6. Partition de référence

`tests/fixtures/vocal-cameo-midtempo-score.json` — *It's No Good × Lullaby — 5A*, **108,5 BPM**,
`archetype genre-flip-bridge-swap`, 9 repères (M1/M9/M25/M33/M49/M57/M65/M81/M97), `filterA`
HPF **260 Hz / 2 temps** au pont puis `none` (16 kHz / 1 temps) au climax. Elle est embarquée telle
quelle dans `bootstrap_scores.json` (entrée `vocal-cameo-midtempo`) et sert de jeu d'amorçage à la
chaîne d'export d'entraînement. Télémétrie : clé `5A` des deux côtés et tempo maître `108,5` porté
par le socle A ; `vocalActivity` / `drumsEnergy` ne sont pas mesurés et restent absents (jamais
inventés).

## 7. Contrats

- `tests/vocalCameo.test.ts` — 17 cas : compatibilité (même clé, relative, écart, fenêtre, borne
  4 %, repli sans NaN), routage de spécialité, jalons M9/M57/M65/M81/M97, zéro chevauchement,
  filtres du pont, fenêtres de ducking, paramètres Vocal Pocket.
- `tests/vocalCameoSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (validée par le parseur canonique, zéro chevauchement vocal), entrée d'amorçage
  identique à la référence, câblage de la chaîne d'export.
- Le parseur canonique (`parseAndValidateArrangementScore`) connaît désormais les rôles
  `rhythmic-bed` / `vocal-lead` émis par le Chef d'Orchestre (ils étaient silencieusement perdus).
- Miroir Rust : `chef_llm.rs::detect_specialty` (deux voix, 100–115 BPM, écart ≤ 4 %, roue 0 pas),
  `deck_roles` → `rhythmic-bed` / `vocal-lead`, `archetype_for` → `genre-flip`, `entry_bar = 9`.