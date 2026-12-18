# 15 — Règle Métier — Pop-Rock 80s × Funk-Pop 80s (Duet en Appel-Réponse & Solo Instrumental Croisé)

> **Source de vérité embarquée** : `src-tauri/resources/default_mashup_rules.json` — règle
> `poprock80s-funk80s-movie-duet` (archétype IA Chef d'Orchestre validé par analyse audio, ALC-289 —
> modèle *Ray Parker Jr. — Ghostbusters* × *Huey Lewis & The News — The Power of Love*, **120,0 BPM /
> clé `5A`**). Cette fiche documente la règle métier ; seul le JSON embarqué alimente l'IA
> (Rust `include_str!`).

Lorsque une platine porte une piste **Funk / Funk-Pop / Dance-Pop 80s** (groove binaire marqué et
hooks vocaux courts : `drumsEnergy ≥ 0,78`, `vocal ≥ 0,25`, 114–122 BPM) et l'autre une piste
**Pop-Rock / Arena Rock / Soundtrack 80s** (`vocal ≥ 0,35`, 114–124 BPM), l'IA Chef d'Orchestre
bascule sur la spécialité **POPROCK80S-FUNK80S-MOVIE-DUET** selon ces **quatre invariants** :

## 1. Rôles — Socle Funk-Pop 80s vs Voix principale Pop-Rock (duet)
- La piste **Funk-Pop 80s (114–122 BPM)** est assignée en **socle rythmique continu**
  (`drums + bass + other`) avec **activations ponctuelles de son stem `vocals`** sur les refrains et
  breaks de hooks.
- La piste **Pop-Rock 80s** est assignée en **voix principale** (`vocals`) avec **réactivation de son
  stem `other` lors du solo instrumental**.
- Désignation automatique par genre + télémétrie (`vocalActivity` / `drumsEnergy`).

## 2. Calage rythmique & tonal
- **Tempo maître autour de 116–122 BPM**, **Key Lock** (`preservesPitch = true`).
- **Compatibilité harmonique stricte** : intervalle Camelot `<= 1` quinte ou relatif majeur/mineur
  `A <-> B` (ex. `5A` / `5A`).

## 3. Égalisation — Vocal Pocket
- **Passe-haut `115 Hz`** sur les **stems `vocals`**.
- **Creux médium `−3,0 dB` à `1 900 Hz` (`Q = 1,2`)** sur le stem **`other` rythmique** pendant les
  couplets chantés (`duckTarget "A.other"`, `duckFreqHz 1900`, `duckGainDb -3.0`, `duckQ 1.2`,
  `blockBars 8`).

## 4. Dramaturgie — duet en appel-réponse & solo instrumental croisé
- **Intro groove (M1–M8)** : hook vocal A en fin de phrase.
- **Couplet 1 B seul (M9–M24)** : voix principale (Pop-Rock) sur le groove A.
- **Break hooks vocaux A sans B (M25–M32)** : 8 mesures.
- **Couplet 2 / Refrains en appel-réponse `A.vocals` + `B.vocals`**.
- **Pont Solo Instrumental `B.other`** sur le groove A (8 à 16 mes).
- **Climax en appel-réponse complet** et **outro instrumentale de 8 mesures**.

## Implémentation de référence
- Règle IA : `resources/default_mashup_rules.json` (spécialité `poprock80s-funk80s-movie-duet`,
  revision 1).
- Partition de référence : `resources/bootstrap_scores.json` — `deckB.entryBar = 9`, timeline
  `1 / 9 / 25 / 33 / 65 / 81 / 105` ; `eq` 1900 Hz / −3,0 dB / Q 1,2 / HPF 115 Hz ; paire
  d'entraînement `deckA` (Funk / Funk-Pop 80s, 115,5 BPM, `5A`, vocal 0,62, drums 0,89) × `deckB`
  (Pop-Rock / Soundtrack 80s, 119,0 BPM, `5A`, vocal 0,76, drums 0,84).
- IA : `chef_llm.rs` — `detect_specialty` retourne `poprock80s-funk80s-movie-duet` (prioritaire sur
  indiepop/disco70/megamix pour le conflit Funk-Pop × Pop-Rock) ; `deck_roles` → `rhythmic-bed` /
  `vocal-lead` ; `entry_bar = 9` ; `build_deterministic_score` reconstruit la structure
  intro/couplet/break hooks/appel-réponse/solo croisé/climax/outro.
- Tests : `cargo test --lib -- --test-threads=1` (règles SQLite = 13, partitions d'amorçage = 15).