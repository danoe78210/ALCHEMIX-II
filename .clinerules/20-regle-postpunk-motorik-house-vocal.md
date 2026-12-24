# 20 — Règle Métier — Post-Punk Motorik × Voix House / Pop Mélancolique (126–134 BPM, mineur)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `postpunk-motorik-house-vocal` (spécialité IA Chef d'Orchestre, ALC-396). Cette fiche documente la
> règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`). Les décisions de mixage
> vivent dans `src/lib/audio/stemMix.ts` (`POSTPUNK_MOTORIK_RULE`,
> `evaluatePostpunkMotorikCompatibility`, `computePostpunkMotorikPlan`) ; l'automate de lecture est
> `startPostpunkMotorikMashup` (`src/lib/stores/mixer.svelte.ts`) et la partition de référence est
> `tests/fixtures/postpunk-motorik-score.json` (embarquée dans `bootstrap_scores.json`).

Ostinato post-punk/coldwave **ininterrompu** portant une voix mélancolique continue, puis sortie par
soustraction : moteur (« motorik ») du début à la fin, sauf en fin d'outro.

## 1. Rôles

- **Platine A = socle Post-Punk / Coldwave hypnotique** : `drums` + `bass` + `other` (guitare,
  nappes) ; le stem `vocals` de A **n'est jamais ouvert**.
- **Platine B = voix House / Indie-Pop mélancolique continue** : `vocals` seul sur les couplets et
  refrains, muet au prologue, à la mise en place rythmique et dans l'outro.

## 2. Compatibilité — condition d'entrée de la règle

- **Harmonie MINEURE stricte** : même clé Camelot (0 pas sur la roue) **ou** relative (`A ↔ B`), ET
  le socle en mode **mineur** (`*A`).
- Clé STRICTE : une clé absente ou illisible ne retombe jamais sur le repli silencieux `1B` de
  `parseCamelot`.
- **Tempo** : les deux platines dans **126–134 BPM** avec un écart **≤ 5 %** autour du tempo maître
  (Platine A) — tolérance plus large que les autres règles (4 %) ; **Key Lock `preservesPitch = true`**.
- Une voix côté B (`vocalActivityRatio ≥ 0,25`). Routage : spécialité
  **`postpunk-motorik-house-vocal`**, creux médium associé **2 000 Hz**.

## 3. Égalisation — Vocal Pocket

- **Passe-haut `120 Hz`** sur le stem `vocals` de la platine B.
- **Creux léger `−3,0 dB` à `2 000 Hz` (`Q = 1,2`)** sur **`A.other` pendant TOUT le chant** — les
  trois blocs chantés, sans exception : garder le mordant de la guitare sans couvrir le timbre vocal.
  Aucun creux au prologue, à la mise en place rythmique ni dans l'outro.

## 4. Dramaturgie (grille 4 temps, partition de référence M1–M112)

| Mesure | Deck A (socle) | Deck B (voix) | Intention |
| --- | --- | --- | --- |
| 1 | `other` (`filterA` LPF 1 400 Hz, rampe 16 temps) | — | Prologue drone & guitare coldwave, **sans batterie** (8 mes) |
| 9 | `drums, bass, other` (filtre rendu à plat, rampe 4 temps) | — | Installation ostinato post-punk (8 mes) |
| 17 | `drums, bass, other` | `vocals` | Couplet 1 & refrain 1 — voix B continue (24 mes) |
| 41 | `drums, bass, other` | `vocals` | Couplet 2 & refrain 2 — tension hypnotique (24 mes) |
| 65 | `drums, bass, other` | `vocals` | Couplet 3, refrain 3 & climax vocal (32 mes, jusqu'à M96) |
| 97 | `drums, bass, other` | — | **Outro 1** — riff guitare pleine puissance, sans voix (8 mes) |
| 105 | `bass` | — | **Outro 2** — strip-down, **ligne de basse seule** (8 mes) |

Contrainte structurante : entre M17 et M96, **la batterie n'est jamais coupée** — aucune respiration
instrumentale, aucun break ; c'est le moteur du morceau. L'outro procède par **soustraction** (voix,
puis batterie et guitare, jusqu'à la basse seule).

## 5. Automate de lecture

`startPostpunkMotorikMashup` (60 fps sur `A.elapsedSeconds`) : la partition est appliquée **section
par section** (stems de socle ouverts, `filterA`, voix B, ducking), la voix B étant pré-cuée au
**temps 1 de M17**. La voix A n'est jamais ouverte ; l'automate s'arrête proprement dès qu'un
transport s'arrête, le geste manuel du DJ restant souverain.

## 6. Partition de référence

`tests/fixtures/postpunk-motorik-score.json` — *A Forest × Missing — 8A*, **130,0 BPM**,
`archetype postpunk-motorik-house-vocal`, 7 repères (M1/M9/M17/M41/M65/M97/M105). Embarquée telle
quelle dans `bootstrap_scores.json` (entrée `postpunk-motorik-house-vocal`). Sa rampe de prologue est
de **16 temps**, dans le contrat de partition (0,25..16) : aucune normalisation nécessaire.

Télémétrie : clé `8A` des deux côtés et tempo maître `130,0` porté par le socle A ; genres pris aux
libellés de la règle ; `vocalActivity` / `drumsEnergy` ne sont pas mesurés et restent absents.

## 7. Contrats

- `tests/postpunkMotorik.test.ts` — 16 cas : harmonie mineure stricte (majeur refusé), fenêtre
  126–134, écart **5 %** exact accepté / 5,5 % refusé, repli sans NaN, jalons M17/M97/M105, prologue
  filtré puis installation, continuité 24 + 24 + 32 sans coupure de batterie, outro plein puis basse
  seule, ducking sur tout le chant, Vocal Pocket.
- `tests/postpunkMotorikSpecialty.test.ts` — 5 cas : règle embarquée, conditions/DSP, partition de
  référence (parseur canonique), entrée d'amorçage identique à la référence, câblage Rust/export
  (`entry_bar = 17`).
- Miroir Rust : `chef_llm.rs::detect_specialty` (voix B, mineur strict, 126–134 BPM, écart ≤ 5 %),
  `deck_roles` → `rhythmic-bed` / `vocal-lead`, `archetype_for` → `club-blend`, `entry_bar = 17`.