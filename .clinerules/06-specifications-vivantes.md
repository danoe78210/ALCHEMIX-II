# Règle : Spécifications Vivantes (docs/SPECIFICATIONS.md)

Les spécifications d'AlcheMix II sont **vivantes** : elles décrivent ce qui est réellement livré
dans le code, et sont mises à jour **dans la même passe** que le code qu'elles décrivent.

## 1. Mise à jour

1. **Lis** `docs/SPECIFICATIONS.md` — lecture ciblée des sections concernées uniquement.
2. **Mets à jour** la section dédiée par une édition ciblée (jamais une réécriture entière) :
   une phrase ajustée dans la section fonctionnelle ou technique concernée.
3. Pas de ligne d'historique, pas d'identifiant de lot dans les titres : la spec décrit l'état
   livré, pas la chronologie des passes.

## 2. Zéro redondance & pédagogie

- Chaque fonctionnalité, règle métier ou composant technique est décrit **à un seul endroit**.
- Le document reste lisible par tout informaticien débutant : chaque terme technique ou musical
  est expliqué à sa première apparition (IPC, WebAudio, STFT, Clé Camelot, BPM, Runes `$state`, …).

## 3. Cohérence après modification

- les références croisées internes (« section 3.3 », etc.) restent valides si l'on renumérote ;
- `npm run check` / `cargo check` restent à 0 erreur si du code a accompagné la spec.
