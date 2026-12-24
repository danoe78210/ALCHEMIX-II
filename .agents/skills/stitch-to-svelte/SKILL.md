---
name: stitch-to-svelte
description: Use when porting a design (Stitch, maquette) vers un composant Svelte 5 d'AlcheMix II.
---

# Stitch → Svelte (AlcheMix II)

Porter une maquette vers un composant Svelte 5 (Runes) sans perdre la charte **Venezia 1889** :
`h-screen overflow-hidden`, `tabular-nums`, `whitespace-nowrap`, Material Symbols, `prefers-reduced-motion`.

## Règles de portage

- Une maquette ne se traduit pas en `<div>` : elle se traduit en **contrôles du socle** (voir la règle
  ci-dessous). Un écran qui « ressemble » mais dont les contrôles sont plats est un échec de portage.
- Les couleurs viennent des jetons de la charte (émeraude A `#10b981`, bleu B `#00A3FF`, or `#edbf7a`),
  jamais d'un hex inventé au passage.
- Les états (actif, pressé, désactivé, chargement) sont portés par le composant, pas par la page.


## Skeuomorphisme obligatoire sur tout contrôle (règle absolue — ALC-481)

Tout objet de contrôle interactif — bouton, toggle, fader, slider, crossfader, cue, loop, sélecteur,
tiroir, pad — est **skeuomorphique** : il porte un relief, une matière et un état VISIBLES.

- **Socle unique** : `VzKey` (capot ivoire / laiton / cuir, LED d'état), rails encastrés, capots rainurés.
  Un `<button>` nu, un `<input type="range">` natif ou un toggle sans relief ni LED sont **interdits**
  dans les vues actives.
- **L'état se lit SUR le contrôle** : LED allumée = actif, capot enfoncé = pressé, rail creusé = valeur.
  Un état seulement écrit à côté du contrôle ne compte pas.
- **Relief par couches** : `transform`, `opacity`, `background-image`, pseudo-éléments. **Jamais** une
  `box-shadow` animée à 60 fps.
- **`prefers-reduced-motion`** coupe les transitions — le contrôle reste lisible sans elles.
- **Désactivé = raison écrite** (infobulle), jamais un gris muet.
- **Garde-fou** : `tests/alc481Skeuo.test.ts` compte les contrôles plats par composant et refuse toute
  augmentation. Le compte ne peut que descendre.
