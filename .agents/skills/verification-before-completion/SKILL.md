---
name: verification-before-completion
description: Discipline « Evidence over claims » pour AlcheMix II. À invoquer avant de déclarer un travail terminé — interdit de conclure sur simple lecture de code : une preuve d'exécution réelle adaptée au périmètre est requise. Élimine les faux positifs de validation.
---

# Preuve avant clôture (Evidence over claims)

**Règle :** il est **interdit** de déclarer un travail terminé sur la **simple lecture de code**.
Chaque validation exige une **preuve d'exécution réelle** du périmètre modifié.

## Preuves requises selon le périmètre
| Périmètre | Preuve d'exécution |
|---|---|
| Svelte / TypeScript / composants | `npm run check` → **0 erreur / 0 warning** |
| Refonte d'interface / correction de layout | `webapp-testing` (Playwright) : `npm run dev` + audit DOM `scrollHeight <= innerHeight` / `scrollWidth <= innerWidth` (`h-screen overflow-hidden`), captures de preuve **1366x768 & 1920x1080** (écrans Platines, Beatgrid, Librairie, Rack FX, Mix Live) |
| Backend Rust (audio, stems, library, IPC) | `cargo check` **0 erreur** + `cargo test --lib` **100 % verts** |
| Logique mashup / bridge / TDD TS | `node --test` (tests/mashupMatcher.test.ts) |
| Artefact généré (PNG, `.exe`, `.msi`, image) | **vérification physique** du fichier (taille non nulle, dimensions/ratio, présence) |

## Suite
1. Preuve exécutée et collée dans le bilan (commande + résultat, ex. « npm run check 0/0 »).
2. **Ensuite seulement** : déclarer le travail terminé, avec la liste des fichiers touchés.

## Rappels
- Ne jamais reporter une preuve non exécutée ; en cas d'impossibilité d'exécution (environnement
  bloqué), le dire explicitement et **ne pas** déclarer le travail terminé.
- Une porte verte ne prouve que ce qu'elle couvre : nommer ce qui reste non vérifié.
