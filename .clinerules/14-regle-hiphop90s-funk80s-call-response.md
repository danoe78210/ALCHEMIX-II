# 14 — Règle Métier — Hip-Hop / Funk-Rap 90s × Funk-Pop 80s (Appel-Réponse & Couplets Rap)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `hiphop90s-funk80s-call-response` (archétype IA Chef d'Orchestre validé par analyse audio,
> ALC-288 — modèle *Will Smith — Men in Black* × *Ray Parker Jr. — Ghostbusters*, **108,0 BPM /
> clé `4A`**). Cette fiche documente la règle métier ; seul le JSON embarqué alimente l'IA
> (Rust `include_str!`).

Lorsque une platine porte une piste **Hip-Hop / Rap / Funk-Rap 90s** (batterie marquée + couplets
vocaux : `drumsEnergy ≥ 0,75`, `vocalActivity ≥ 0,35`, 96–114 BPM) et l'autre une piste
**Funk / Pop / Dance-Pop 80s** d'accroche (`vocalActivity ≥ 0,30`), l'IA Chef d'Orchestre bascule
sur la spécialité **HIPHOP90S-FUNK80S-CALL-RESPONSE** selon ces **quatre invariants** :

## 1. Rôles — Socle Rythmique + Couplets Rap vs Voix d'accroche
- La piste **Hip-Hop / Funk-Rap 90s** est assignée en **socle rythmique, harmonique et couplets
  rap** : stems **`drums` + `bass` + `other` + `vocals`** actifs (jamais mutés).
- La piste **Funk/Pop 80s** est assignée en **voix d'accroche et appel-réponse** : stem
  **`vocals` seul**.
- Désignation automatique par genre + télémétrie (`vocalActivity` / `drumsEnergy`).

## 2. Calage rythmique & tonal
- **Tempo maître = groove Hip-Hop (96–114 BPM)**, **Key Lock** (`preservesPitch = true`).
- **Compatibilité harmonique stricte** : intervalle Camelot `<= 1` quinte ou relatif majeur/mineur
  `A <-> B` (ex. `4A` / `4A`).

## 3. Égalisation — Vocal Pocket
- **Passe-haut `115 Hz`** sur les **stems `vocals`**.
- **Creux médium `−3,0 dB` à `2 000 Hz` (`Q = 1,2`)** sur le stem **`other` rythmique** pendant les
  **refrains croisés** (`duckTarget "A.other"`, `duckFreqHz 2000`, `duckGainDb -3.0`, `duckQ 1.2`,
  `blockBars 8`).

## 4. Dramaturgie — groove, refrain croisé, couplets rap, break, coda
- **Installation groove (M1–M8)** : socle complet sans voix.
- **Refrain croisé Appel-Réponse B + A (M9–M24, 16 mes)** : `deckB` + `deckA` vocaux répondent.
- **Couplets rap de la Platine A seuls (M25–M64, 40 mes)** : le vocal B est **coupé** pour garantir
  l'intelligibilité du rap.
- **Pont vocal croisé (8 mes)** puis **break rythmique / danse (8 mes)**.
- **Refrain final en appel-réponse + coda rythmique**.

## Implémentation de référence
- Règle IA : `resources/default_mashup_rules.json` (spécialité `hiphop90s-funk80s-call-response`,
  revision 1).
- Partition de référence : `resources/bootstrap_scores.json` — `deckB.entryBar = 9`, timeline
  `1 / 9 / 25 / 65 / 73 / 81` ; `eq` 2000 Hz / −3,0 dB / Q 1,2 / HPF 115 Hz ; paire d'entraînement
  `deckA` (Hip-Hop/Funk-Rap 90s, 108,0 BPM, `4A`, vocal 0,68, drums 0,90) × `deckB` (Funk/Pop 80s,
  115,5 BPM, `4A`, vocal 0,78, drums 0,84).
- IA : `chef_llm.rs` — `detect_specialty` retourne `hiphop90s-funk80s-call-response` (placée avant
  `genre-flip-rock-hiphop` pour le conflit Hip-Hop × Pop/Funk) ; `deck_roles` → `rhythmic-bed` /
  `vocal-lead` ; `entry_bar = 9` ; `build_deterministic_score` reconstruit la structure
  groove/appel-réponse/couplets rap/break/coda.
- Tests : `cargo test --lib -- --test-threads=1` (règles SQLite = 13, partitions d'amorçage = 15).