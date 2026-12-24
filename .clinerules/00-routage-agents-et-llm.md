# Routage autonome des agents, réglages LLM et garde-fous de disque

> Règle active (ALC-506). Elle dit QUI fait QUOI et AVEC QUEL MODÈLE, avant toute édition.

## 1. Matrice de routage — déterministe, à trancher AVANT d'écrire une ligne

Toute demande est classée sur deux axes : **la voie** (`FRONT` · `BACK` · `TRANSVERSE`) et **la
complexité** (`LOW` · `MED` · `HIGH`). Le tableau ne laisse aucune place à l'interprétation.

| Cas | Périmètre typique | Profil | Modèle | Effort | Parallélisme |
|---|---|---|---|---|---|
| **1. Gouvernance** `LOW` | docs, `AGENTS.md`, `.clinerules/`, JSON tracker, micro-correctif 1–2 fichiers | **Éco** | `z-ai/glm-5.3` **ou** `deepseek/deepseek-v4.1-flash` | `low` / `quick` | **mono-agent** (ni `/dag-ulw`, ni sous-agents) |
| **2. Front ciblé** `MED` | un composant, tests, runes bornées | **Éco/Ciblé** | `deepseek/deepseek-v4.1-flash` | `medium` | **mono-agent** |
| **3. Front étendu** `HIGH` | multi-fichiers, Atelier, Wave Studio, UI critique | **Escalade** — voir § 5.1 et § 5.6 : jamais sur `tests/`, `docs/`, la gouvernance ou une finition CSS bornée | `openai/gpt-6.2-sol` (ou Frontier configuré), **1 seul à la fois** | `high` | mono-agent + **relecture Architecte** |
| **4. Back Rust** `LOW`/`MED` | `src-tauri/src/`, IPC, DSP/stems | **Éco** | `deepseek/deepseek-v4.1-flash` | `low` / `medium` | mono-agent, **lecture seule par défaut** |
| **4bis. Back critique** `HIGH` | `chef_llm.rs`, contrats IPC | **Escalade** | `deepseek/deepseek-v4-pro-0813` **ou** Frontier `high` | `high` | mono-agent |
| **5. Transverse / DAG** | plusieurs voies | selon la voie de chaque étape | — | — | `/dag-ulw` **seulement** si fichiers strictement disjoints, sinon **retour automatique en mono-agent séquentiel** |

**Cas 3 — fichiers figés** : `BeatgridView.svelte` et `SampleEditorModal.svelte` ne sont **jamais**
touchés sans mandat explicite du ticket.

**Cas 4 — `src-tauri/` est en lecture seule par défaut.** Une passe Rust n'est autorisée que sur
dérogation explicite pour CE ticket (jamais en bloc), avec `cargo check` 0 erreur / 0 warning et
`cargo test --lib -- --test-threads=1` 100 % vert rejoués dans la même passe.

**Cas 5 — un même fichier = un seul écrivain, en série.** Les ancres de patch cassent dès que deux
écrivains se croisent : c'est la raison du retour automatique en mono-agent.

## 2. Réglages LLM, escalade et garde-fous

- **Profil par défaut — Éco** : `deepseek/deepseek-v4.1-flash` (ou `z-ai/glm-5.3`), effort `low`/`quick`
  ou `medium` selon le cas 1 / 2. C'est le profil de toutes les passes courantes.
- **Escalade automatique vers `high`** quand, et seulement quand :
  - **2 échecs de test consécutifs** dans la même passe ; ou
  - **dépassement de périmètre** (le correctif touche plus de fichiers que le ticket ne l'annonçait, ou
    franchit une frontière Front/Back).
  L'escalade change le **modèle et l'effort**, pas le périmètre ; si elle ne suffit pas, la passe
  s'arrête sur un **rapport de blocage** — jamais une suite de tentatives silencieuses.
- **Interdits permanents** : Chromium headless, réécriture de l'historique Git, clé API journalisée.

### Paramètres API `src-tauri/src/chef_llm.rs` (à ne pas perdre)

    response_format    { "type": "json_object" }
    temperature        0.2 – 0.3
    reasoning.effort   "low"
    max_tokens         6000
    SYSTEM_PROMPT      STATIQUE — aucune interpolation, aucune valeur de session (prompt caching)
    clé API            jamais journalisée, jamais recopiée dans un fichier ou un test

Toute donnée de session (titre, BPM, contraintes) vit dans le **prompt user**, jamais dans le
`SYSTEM_PROMPT`.

## 3. Disques, caches et nettoyage

    `models/` est EXCLU de tout archivage et de tout nettoyage : ce sont les poids du moteur local,
    volumineux et non reproductibles sans re-téléchargement.

    Les caches de stems sont SACRÉS : `stems-v7` et `stems-studio`, dans
    `%LOCALAPPDATA%\AlcheMixII\`, indexés par le **sha256 des octets** du fichier source — jamais par
    son nom. Re-séparer un titre coûte plusieurs minutes de GPU : un cache ne se supprime pas « pour
    repartir propre ».

    INTERDICTION ABSOLUE de lancer une sonde `mutate=true` de `ensure_stems_meta` contre un cache
    réel : elle réécrit les `stems_meta.json` de l'utilisateur contre une référence circulaire. Toute
    vérification se fait sur une COPIE du dossier (4 WAV + meta), avant/après par sha256.

    Diagnostic en LECTURE SEULE : `scripts/stems-cache-probe.mjs` (sha256 des octets vs dossiers de
    cache). Il ne supprime rien, ne réécrit rien, et dit simplement ce qui est présent ou absent.

## 4. Règles de travail qui ne changent pas

    Un seul écrivain par fichier : deux passes ne touchent jamais le même fichier en parallèle,
    et un lot se termine avant qu'un autre n'ouvre l'un de ses fichiers.

    `src-tauri/` reste en LECTURE SEULE, sauf dérogation accordée par passe et par ticket (jamais en
    bloc) ; toute passe Rust qui en bénéficie rejoue `cargo check` et `cargo test --lib`.

    Fichiers figés : `BeatgridView.svelte` et `SampleEditorModal.svelte` ne sont pas modifiés.

    Portes de sortie : `npm run check` 0 erreur / 0 warning, suite Node 100 % verte, `npm run build` ✔.

## 5. Discipline budgétaire, plafond de tokens et anti-HTTP 402

Cette section a été écrite après un échec réel : deux sous-agents `openai/gpt-6.2-sol` lancés en
parallèle, dont l'un a échoué en `HTTP 402` (« you requested up to 38211 tokens, but can only afford
35284 ») alors que la clé n'avait plus que **0,18 $** sur un plafond mensuel de **70 $**. Le travail
n'était pas trop gros : il était mal routé.

### 5.1 Modèle économique par défaut — interdiction de router le trivial vers le premium

**Profil Éco obligatoire** (`deepseek/deepseek-v4.1-flash` ou `glm-5.3`, effort `low`/`quick`,
mono-agent) pour :

    tests/            tout contrat, toute correction d'assertion
    docs/             spécifications, notes, journaux
    gouvernance       .clinerules/, AGENTS.md, docs/
    UI/CSS bornée     1 à 3 fichiers, une correction de layout ou de libellé

Un modèle premium (`openai/gpt-6.2-sol`, option `deep`, effort `high`) est **interdit** sur ces
périmètres, quelle que soit la formulation de la demande.

### 5.2 Plafond de parallélisme

    maximum 1 sous-agent `deep` / Frontier ACTIF à la fois
    interdiction absolue de deux sous-agents `openai/gpt-6.2-sol` en parallèle
    deux lots en parallèle : uniquement sur fichiers STRICTEMENT disjoints,
      et avec au moins un des deux lots en profil Éco

### 5.3 Devis avant délégation (obligatoire, et non une formalité)

Avant de dispatcher, calculer une borne haute :

    devis ≈ (tokens_entrée_estimés + max_tokens_sortie) × tarif_sans_cache
            sur les SEULS fichiers du lot

Repli immédiat sur un modèle Éco si :

    devis > 0,50 $ par lot
    OU devis > 50 % du crédit restant
    OU solde bas (vérifier : curl https://openrouter.ai/api/v1/credits)

Borner la sortie : `max_tokens <= 8000` pour un fichier de test ou un correctif de code ciblé.

### 5.4 Conduite sur HTTP 402 ou alerte de crédit

    1. arrêt IMMÉDIAT de tous les sous-agents en cours
    2. zéro relance automatique en `deep` (l'échec est facturé, pas résolu)
    3. repli en mono-agent Éco avec max_tokens <= 8000
    4. si le blocage est logique ou IPC après DEUX essais : rapport de blocage, pas de boucle
    5. vérifier le plafond de la CLÉ, pas seulement le crédit du compte :
         curl -s -H "Authorization: Bearer $OPENROUTER_API_KEY" https://openrouter.ai/api/v1/key
       (`limit_remaining` peut être à zéro alors que `total_credits - total_usage` est confortable)

### 5.5 Économie d'appels et de lectures

    aucune exploration redondante d'un chemin déjà connu (pas de list_files / search_files en boucle)
    lectures par plages de lignes ciblées, jamais le fichier entier quand 40 lignes suffisent
    correctifs en diffs minimaux, jamais de réécriture complète d'un fichier lu en partie

### 5.6 Escalade premium : second niveau seulement

Un modèle Frontier n'est autorisé que si l'une de ces conditions est **écrite** :

    échec documenté du profil Éco (deux tentatives, avec la sortie d'erreur)
    OU ticket explicitement marqué `HIGH` avec budget validé par l'utilisateur

## 6. Visibilité du plan en mono-agent

Un run mono-agent (0 sous-agent) n'alimente **pas** l'onglet `Plans` : la carte n'existe pas, et le
travail devient invisible alors qu'il avance. Ce n'est pas une raison pour déléguer — c'est une raison
pour **écrire le plan**.

### 6.1 Déclarer les étapes AVANT d'agir

Dès le premier tour d'un travail en plusieurs étapes, déclarer la liste séquentielle :

    via `omh_todo` si l'outil est disponible (il alimente un plan lisible) ;
    sinon dans un bloc court EN TÊTE de réponse, avant tout appel d'outil.

Le plan doit être assez court pour tenir en une lecture : 3 à 7 étapes, une ligne chacune.

### 6.2 Mettre à jour au fil de l'eau, pas à la fin

À chaque jalon important — un fichier écrit, une porte franchie, une étape terminée — réécrire l'état :

    [x]  fait
    [~]  en cours
    [ ]  à faire

Ne jamais attendre la fin du ticket pour révéler ce qui a été fait : un plan mis à jour à la fin n'est
qu'un compte rendu déguisé.

### 6.3 Zéro délégation artificielle

**Interdit** : lancer un sous-agent uniquement pour faire apparaître une carte dans `Plans`.
Le § 5 (discipline budgétaire et anti-HTTP 402) prime : un sous-agent se justifie par un périmètre
disjoint et un besoin de contexte isolé, jamais par un effet d'affichage.
