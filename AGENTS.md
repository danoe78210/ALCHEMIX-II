# AGENTS.md — AlcheMix II

Point d'entrée des agents qui travaillent sur ce dépôt. **Lire ce fichier avant toute édition**, puis
les règles complètes dans `.clinerules/`.

## Ce qu'est le projet

AlcheMix II — console DJ / mashup. **Tauri 2 + Rust** (`src-tauri/`) et **SvelteKit / Svelte 5 runes +
TypeScript** (`src/`), charte **Venezia 1889**, contrainte `h-screen overflow-hidden`.

**Aucun suivi de tickets dans le dépôt** : ni Kanban, ni `tasks.json`, ni `journals.json`, ni
`board.html`. L'archive de l'ancien suivi vit hors dépôt (`../_archive-alchemix-tracker/`, lecture
seule). Le travail se décrit par le code livré, `docs/SPECIFICATIONS.md` et le bilan de fin de passe.

## Contrat de travail (court)

    Périmètre      src/, src-tauri/, tests/, scripts/, docs/, .clinerules/
    Gelé           BeatgridView.svelte · SampleEditorModal.svelte · models/ · caches de stems
    Rust           src-tauri/ en LECTURE SEULE par défaut ; dérogation explicite par passe
    Historique     jamais de réécriture Git (pas de filter-repo, pas de rebase destructif)
    Versionnement  aucun commit ni push sans demande explicite

    Invariants UI     h-screen overflow-hidden · tabular-nums · whitespace-nowrap · Venezia 1889
                      Material Symbols 16 px / currentColor · prefers-reduced-motion
                      zéro box-shadow animée à 60 fps · zéro data-skeuo="off" non justifié
    Invariants audio  chaîne WebAudio par platine : MediaElementAudioSourceNode → lowshelf →
                      highshelf → GainNode → AnalyserNode → destination · un seul tempo par
                      platine (loi pure `tempo.ts`) · un bouton, une vérité (jamais l'union
                      de deux sources)
    Caches stems      %LOCALAPPDATA%\AlcheMixII\stems-v7 (STANDARD) et stems-studio (STUDIO),
                      clé = sha256 des octets du fichier source · jamais de sonde mutate=true
                      sur un cache réel · diagnostic : node scripts/stems-cache-probe.mjs "<fichier>"

    Validation        npm run check                                   → 0 erreur / 0 warning
                      node --import ./tests/loader.mjs --test tests/   → 100 % vert
                      npm run build                                   → ✔
                      cargo check --manifest-path src-tauri/Cargo.toml (si src-tauri/ touché)
                      cargo test --manifest-path src-tauri/Cargo.toml --lib -- --test-threads=1

## Routage — déterministe, à trancher AVANT d'écrire

| Cas | Profil | Modèle | Effort | Parallélisme |
|---|---|---|---|---|
| Gouvernance / docs / micro-correctif 1–2 fichiers (`LOW`) | Éco | `z-ai/glm-5.3` ou `deepseek/deepseek-v4.1-flash` | `low` / `quick` | mono-agent |
| Front ciblé / tests / runes bornées (`MED`) | Éco/Ciblé | `deepseek/deepseek-v4.1-flash` | `medium` | mono-agent |
| Front multi-fichiers / Atelier / Wave Studio / UI critique (`HIGH`) | Escalade | `openai/gpt-6.2-sol` (ou Frontier configuré) | `high` | mono-agent + relecture **Architecte** |
| Back Rust `src-tauri/src/`, IPC, DSP/stems (`LOW`/`MED`) | Éco | `deepseek/deepseek-v4.1-flash` | `low` / `medium` | mono-agent, **lecture seule** |
| Back critique `chef_llm.rs`, contrats IPC (`HIGH`) | Escalade | `deepseek/deepseek-v4-pro-0813` ou Frontier | `high` | mono-agent |
| Transverse / DAG | selon la voie | — | — | `/dag-ulw` **seulement** si fichiers strictement disjoints, sinon mono-agent séquentiel |

**Escalade automatique** vers `high` après **2 échecs de test consécutifs** ou **dépassement de
périmètre** ; si elle ne suffit pas, la passe s'arrête sur un **rapport de blocage**.

**Fichiers figés** : `BeatgridView.svelte` et `SampleEditorModal.svelte` — jamais sans mandat explicite.

Détail complet : `.clinerules/00-routage-agents-et-llm.md`.

## Réglages LLM (`src-tauri/src/chef_llm.rs`)

    response_format    { "type": "json_object" }
    temperature        0.2 – 0.3
    reasoning.effort   "low"
    max_tokens         6000
    SYSTEM_PROMPT      STATIQUE · aucune interpolation · prompt caching
    clé API            jamais journalisée ni recopiée

## Discipline budgétaire (résumé — détail dans `.clinerules/00-routage-agents-et-llm.md` § 5)

    Profil Éco OBLIGATOIRE (`deepseek/deepseek-v4.1-flash` ou `glm-5.3`, `low`/`quick`, mono-agent)
    pour : tests/ · docs/ · .clinerules/ · finition UI/CSS bornée.
    Premium (`openai/gpt-6.2-sol`, `deep`, `high`) INTERDIT sur ces périmètres.
    Maximum 1 sous-agent premium ACTIF à la fois ; jamais deux gpt-6.2-sol en parallèle.
    Devis avant délégation ; repli Éco si devis > 0,50 $ ou > 50 % du crédit restant.
    max_tokens <= 8000 sur un fichier de test ou un correctif ciblé.
    Sur HTTP 402 : arrêt immédiat des sous-agents, zéro relance en `deep`, repli mono-agent Éco.
    Vérifier le plafond de la CLÉ (`/api/v1/key`, `limit_remaining`), pas seulement le crédit du compte.

## Visibilité du plan (résumé — détail dans `.clinerules/00-routage-agents-et-llm.md` § 6)

    Mono-agent (0 sous-agent) : l'onglet Plans ne reçoit AUCUNE carte. On déclare donc les étapes
    séquentielles dès le premier tour (`omh_todo` si disponible, sinon bloc court en tête de réponse).
    Mise à jour au fil de l'eau : [x] fait · [~] en cours · [ ] à faire, à chaque jalon.
    INTERDIT : lancer un sous-agent pour faire apparaître une carte dans Plans — le § 5 prime.

## Garde-fous non négociables

1. **`src-tauri/` est en lecture seule** par défaut ; dérogation explicite par passe, avec
   `cargo check` (0 erreur / 0 warning) et `cargo test --lib -- --test-threads=1` rejoués.
2. **`BeatgridView.svelte` et `SampleEditorModal.svelte` ne sont pas touchés** (figés).
3. **Charte** : `h-screen overflow-hidden`, `tabular-nums`, `whitespace-nowrap`, Material Symbols
   (16 px / `currentColor`), `prefers-reduced-motion`, Venezia 1889, zéro `box-shadow` animée à 60 fps,
   zéro `data-skeuo="off"` non déclaré dans `ECHAPPATOIRES_JUSTIFIEES`.
4. **`models/` est exclu** de tout archivage / nettoyage.
5. **Les caches de stems ne se touchent pas** : `%LOCALAPPDATA%\AlcheMixII\stems-v7` (STANDARD) et
   `stems-studio` (STUDIO), clé = **sha256 des octets** du fichier source. Jamais de sonde
   `mutate=true` sur un cache réel. Diagnostic : `node scripts/stems-cache-probe.mjs "<fichier>"`.
6. **Preuve avant déclaration** : un travail n'est « fait » qu'après exécution réelle des portes
   ci-dessus — une lecture de code ne vaut pas vérification.

## Portes de sortie

    npm run check                                   → 0 erreur / 0 warning
    node --import ./tests/loader.mjs --test tests/   → 100 % vert
    npm run build                                   → ✔

(Si `src-tauri/` a été modifié : `cargo check` puis `cargo test --lib -- --test-threads=1`.)

## Où regarder

| Sujet | Fichier |
|---|---|
| Routage agents, LLM, disques & caches | `.clinerules/00-routage-agents-et-llm.md` |
| Architecte technique | `.clinerules/01-architecte-technique.md` |
| UI/UX, charte, dépôt | `.clinerules/03-ui-ux-et-depot.md` |
| Spécifications vivantes | `docs/SPECIFICATIONS.md` |
