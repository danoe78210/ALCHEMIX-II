# 13 — Règle Métier — Megamix Pop-Rock Mid-Tempo à Relais Vocaux & Appel-Réponse

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `megamix-poprock-vocal-relay` (archétype IA Chef d'Orchestre validé par analyse audio, ALC-287 —
> modèle *Hanson — MMMBop* × *Lady Gaga — Alejandro*, **105,0 BPM / clés `11B` / `11A`**). Cette
> fiche documente la règle métier ; seul le JSON embarqué alimente l'IA (Rust `include_str!`).

Lorsque une platine porte une piste **Pop-Rock / Teen-Pop / Funk-Pop** (mid-tempo 100–112 BPM) et
l'autre une piste **Pop / Electropop / Rock** à forte densité vocale (`vocalActivity ≥ 0,30`), l'IA
Chef d'Orchestre bascule sur la spécialité **MEGAMIX POP-ROCK RELAIS VOCAUX** selon ces **quatre
invariants** :

## 1. Rôles — Socle Rythmique & Harmonique continu vs voix principale
- La piste **Pop-Rock / Funk-Pop (100–112 BPM)** est assignée en **Socle Rythmique et Harmonique
  continu** : stems **`drums` + `bass` + `other`** actifs, jamais mutés.
- La seconde piste (Pop/Electropop/Rock) porte la **voix principale** (`vocals` seul) — tout en
  **exploitant les hooks vocaux / chops** de la platine rythmique lors des relais et du climax.
- Désignation automatique par genre (`isPopRockMidTempoGenreHint`) + télémétrie
  (`vocalActivity` / `drumsEnergy`).

## 2. Calage rythmique & tonal
- **Tempo maître = groove Pop-Rock (100–112 BPM)**, **Key Lock** (`preservesPitch = true`).
- **Compatibilité harmonique stricte** : intervalle Camelot `<= 1` quinte ou relatif majeur/mineur
  `A <-> B` (ex. `11B` / `11A`).

## 3. Égalisation — Vocal Pocket
- **Passe-haut `115 Hz`** sur les **stems `vocals`**.
- **Creux médium `−3,0 dB` à `2 050 Hz` (`Q = 1,2`)** sur le stem **`other` rythmique** pendant les
  couplets et refrains (`duckTarget "A.other"`, `duckFreqHz 2050`, `duckGainDb -3.0`, `duckQ 1.2`,
  `blockBars 8`).

## 4. Dramaturgie — relais vocaux alternés, break rythmique, climax appel-réponse
- **Intro atmosphérique (8 mes, M1–M8)** : `deckA` silencieux, monologue/voix atmosphérique de B
  (`other` + `vocals`).
- **Installation du groove Pop-Rock seul (8 mes, M9–M16)** : socle complet sans voix.
- **Relais vocaux alternés de 8 à 16 mesures** : relais vocal/chop 1 sur la **Platine A**
  (`M17`, `deckA` + `vocals`) → pré-refrain & refrain 1 de la **Platine B** (`M25`, 16 mes) →
  relais vocal 2 & pont sur la **Platine A** (`M41`, 30 mes).
- **Break rythmique sans chant principal (8–16 mes, M71–M86)** : scratch/chop sur le socle seul.
- **Climax final en appel-réponse (M87, 16 mes)** : hooks vocaux de **A** + refrain de **B**
  combinés, puis **outro rythmique** (`M103`).

## Implémentation de référence
- Règle IA : `resources/default_mashup_rules.json` (spécialité `megamix-poprock-vocal-relay`,
  revision 1).
- Partition de référence : `resources/bootstrap_scores.json` — `deckB.entryBar = 1`, timeline
  `1 / 9 / 17 / 25 / 41 / 71 / 87 / 103` ; `eq` 2050 Hz / −3,0 dB / Q 1,2 / HPF 115 Hz ; paire
  d'entraînement `deckA` (Pop-Rock/Teen-Pop, 105,0 BPM, `11B`, vocal 0,42, drums 0,88) × `deckB`
  (Electropop/Dance-Pop, 99,0 BPM, `11A`, vocal 0,76, drums 0,82).
- IA : `chef_llm.rs` — `detect_specialty` retourne `megamix-poprock-vocal-relay` (prioritaire sur
  `pop-rock` pour le conflit paire Pop-Rock × Pop) ; `deck_roles` → `rhythmic-bed` / `vocal-lead` ;
  `entry_bar = 1` ; `build_deterministic_score` reconstruit la structure intro/groove/relais/break/
  climax appel-réponse.
- Tests : `cargo test --lib -- --test-threads=1` (règles SQLite = 13, partitions d'amorçage = 15).