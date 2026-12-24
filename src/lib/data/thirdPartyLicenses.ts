/**
 * ALC-415 — Registre des composants TIERS embarqués ou téléchargés par AlcheMix II, avec leurs
 * licences et mentions obligatoires. Chaque entrée est un fait vérifiable : aucun crédit inventé,
 * aucune licence supposée — un composant absent de ce registre est un oubli à corriger, pas un
 * composant sans licence.
 */

export interface ThirdPartyLicense {
  /** Identifiant stable (slug). */
  id: string;
  /** Nom lisible du composant. */
  name: string;
  /** Licence déclarée par le projet amont (telle qu'elle doit être affichée). */
  license: string;
  /** Auteurs / projets d'origine. */
  authors: string;
  /** Nature de l'intégration dans AlcheMix II. */
  usage: string;
  /** Source officielle du composant. */
  source: string;
  /** Mention d'indépendance : jamais de laisser-croire officiel. */
  notice: string;
}

export const THIRD_PARTY_LICENSES: readonly ThirdPartyLicense[] = [
  {
    id: 'mdx-net-uvr',
    name: 'MDX-Net — UVR-MDX-NET-Voc_FT (modèle vocal, Mode STUDIO)',
    license: 'MIT',
    authors: 'KUIELab (MDX-Net) · Anjok07 / TRvlvr et la communauté UVR (Ultimate Vocal Remover)',
    usage:
      'Modèle ONNX optionnel téléchargé à la demande par l’utilisateur (~66,8 Mo) et exécuté LOCALEMENT par le Mode STUDIO : affinage vocal MDX-Net puis ensembling spectral pondéré avec HTDemucs. Aucun fichier du modèle n’est embarqué dans l’installateur.',
    source: 'https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx',
    notice:
      'AlcheMix II n’est ni développé, ni approuvé, ni sponsorisé par KUIELab, Anjok07, TRvlvr ou le projet Ultimate Vocal Remover. Le modèle est redistribué sous les termes de sa licence MIT, sans garantie d’aucune sorte.',
  },
];

/** Entrée unique du registre par identifiant (`null` si absente). */
export function thirdPartyLicenseById(id: string): ThirdPartyLicense | null {
  return THIRD_PARTY_LICENSES.find((e) => e.id === id) ?? null;
}
