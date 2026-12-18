// ALC-330 : normalisation et affichage PURS des tags (ID3 / métadonnées de fichier) des platines.
//
// L'extraction ID3 vit côté Rust (`src-tauri/src/library.rs`) et n'est pas modifiable dans cette
// passe : le rôle de ce module est de rendre l'affichage FIABLE et propre malgré des tags ABSENTS ou
// PARTIELS — un titre dérivé du nom de fichier plutôt qu'un champ vide, des replis explicites et
// lisibles pour les autres champs, un signalement discret des champs manquants, et une ligne de
// résumé prête pour un `title` (l'information complète reste accessible SANS ajouter de hauteur).

export type TagField = 'title' | 'artist' | 'album' | 'genre' | 'year';

export interface RawTrackTags {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  genre?: string | null;
  year?: string | number | null;
  filePath?: string | null;
}

export interface NormalizedTrackTags {
  title: string;
  artist: string;
  album: string;
  genre: string;
  year: string;
  /** Le titre affiché vient-il du NOM DE FICHIER (tag absent) ? */
  titleFromFile: boolean;
  /** Champs réellement absents dans les tags (avant repli) — sert au signalement « tags partiels ». */
  missing: TagField[];
  /** Titre **et** artiste viennent des tags (identité complète, aucun repli). */
  hasCore: boolean;
}

/** Replis explicites : jamais une chaîne vide, jamais un tiret muet. */
export const TAG_FALLBACKS: Record<TagField, string> = {
  title: 'Titre inconnu',
  artist: 'Artiste inconnu',
  album: 'Album non renseigné',
  genre: 'Genre non renseigné',
  year: 'Année inconnue',
};

const clean = (v: string | number | null | undefined): string => {
  if (v == null) return '';
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s;
};

/**
 * ALC-330 : titre de repli dérivé du NOM DE FICHIER — retire le dossier et l'extension, les
 * séparateurs `_`/`%20`, un éventuel préfixe de numéro de piste (« 01 - », « 03. », « 07_ ») et les
 * espaces parasites. Rend une chaîne vide si rien d'exploitable (le repli final s'applique alors).
 */
export function fallbackTitleFromPath(filePath?: string | null): string {
  const p = clean(filePath);
  if (!p) return '';
  const base = p.split(/[\\/]/).pop() ?? '';
  const stem = base.replace(/\.[a-z0-9]{1,5}$/i, ''); // extension retirée
  let s = stem;
  try {
    s = decodeURIComponent(stem);
  } catch {
    s = stem;
  }
  s = s.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Numéro de piste en tête (« 01 - », « 01. », « 07) », « 03 Street Spirit » après conversion des
  // underscores) — jamais un titre. Borné à 3 chiffres pour ne pas manger un titre comme « 1999 ».
  s = s.replace(/^\d{1,3}\s*(?:[-.)\]]\s*|\s+)/, '').trim();
  if (!s) s = stem.replace(/[_]+/g, ' ').trim();
  return s;
}

/** ALC-330 : normalise les tags d'une platine — replis propres, aucun champ vide, année validée. */
export function normalizeTrackTags(raw: RawTrackTags | null | undefined): NormalizedTrackTags {
  const r = raw ?? {};
  const title = clean(r.title);
  const artist = clean(r.artist);
  const album = clean(r.album);
  const genre = clean(r.genre);
  const yearRaw = clean(r.year);
  // Une année de tag peut arriver « 1997 », « 1997-03-12 » ou « 97 » : on ne garde QUE 4 chiffres,
  // et seulement s'ils forment une année PLAUSIBLE (`0000` / `0999` sont des déchets, pas des années).
  const y4 = /^(\d{4})/.exec(yearRaw)?.[1] ?? '';
  const year = /^\d{4}$/.test(yearRaw) && Number(yearRaw) >= 1000 ? yearRaw : Number(y4) >= 1000 ? y4 : '';
  const fromFile = title ? '' : fallbackTitleFromPath(r.filePath);
  const missing: TagField[] = [];
  if (!title) missing.push('title');
  if (!artist) missing.push('artist');
  if (!album) missing.push('album');
  if (!genre) missing.push('genre');
  if (!year) missing.push('year');
  return {
    title: title || fromFile || TAG_FALLBACKS.title,
    artist: artist || TAG_FALLBACKS.artist,
    album: album || TAG_FALLBACKS.album,
    genre: genre || TAG_FALLBACKS.genre,
    year: year || TAG_FALLBACKS.year,
    titleFromFile: !title && !!fromFile,
    missing,
    hasCore: !!title && !!artist,
  };
}

/** ALC-330 : lignes d'affichage prêtes à rendre (mêmes libellés que le tiroir, aucun champ vide). */
export function formatTagRows(t: NormalizedTrackTags): { label: string; value: string; known: boolean }[] {
  return [
    { label: 'Artiste', value: t.artist, known: !t.missing.includes('artist') },
    { label: 'Album', value: t.album, known: !t.missing.includes('album') },
    { label: 'Genre', value: t.genre, known: !t.missing.includes('genre') },
    { label: 'Année', value: t.year, known: !t.missing.includes('year') },
  ];
}

/**
 * ALC-332 — DÉTECTION DU TAG « (vocal only) » : une piste qui n'est QUE de la voix n'a rien à
 * séparer (l'extraction HTDemucs produirait trois stems vides au prix d'un calcul long). On la
 * reconnaît sur ses **tags ET ses libellés** (titre, album, genre, commentaire, nom de fichier),
 * insensible à la casse, aux accents, aux crochets et aux parenthèses (`(vocal only)`, `[Vocal Only]`,
 * `VOCAL ONLY`, `a cappella`, `voix seule`…). Un champ qui porte AUSSI un marqueur instrumental
 * (`instrumental`, `karaoke`, `playback`…) est déclaré **ambigu** et n'active pas le court-circuit :
 * dans le doute on garde la séparation, qui reste la voie sûre (elle n'est jamais nuisible).
 */
export const VOCAL_ONLY_MARKERS = [
  'vocal only',
  'vocals only',
  'only vocals',
  'acapella',
  'a capella',
  'a cappella',
  'voix seule',
  'voix seules',
] as const;

/** ALC-332 : marqueurs qui, présents dans le MÊME champ, rendent le marqueur vocal ambigu. */
export const INSTRUMENTAL_MARKERS = ['instrumental', 'instrumentale', 'karaoke', 'playback', 'backing', 'instru'] as const;

const flattenTag = (v: string | null | undefined): string => {
  if (v == null) return '';
  return String(v)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

export interface VocalOnlyVerdict {
  /** La piste est-elle « voix seule » (aucune séparation à lancer) ? */
  vocalOnly: boolean;
  /** Marqueur reconnu (`null` si aucun). */
  matched: string | null;
  /** Champ où il a été trouvé (`title` | `album` | `genre` | `comment` | `filename` | `null`). */
  field: string | null;
  reason: string;
}

/**
 * ALC-332 — `detectVocalOnlyTag` (PUR) : cherche un marqueur vocal-seule dans les tags puis, à
 * défaut, dans le nom de fichier. Rend la décision + le motif, jamais un simple booléen.
 */
export function detectVocalOnlyTag(meta: {
  title?: string | null;
  album?: string | null;
  genre?: string | null;
  comment?: string | null;
  filePath?: string | null;
}): VocalOnlyVerdict {
  const candidates: [string, string][] = [
    ['title', flattenTag(meta.title)],
    ['album', flattenTag(meta.album)],
    ['genre', flattenTag(meta.genre)],
    ['comment', flattenTag(meta.comment)],
    ['filename', flattenTag(fallbackTitleFromPath(meta.filePath))],
  ];
  for (const [field, flat] of candidates) {
    if (!flat) continue;
    const hit = VOCAL_ONLY_MARKERS.find((m) => flat.includes(m));
    if (!hit) continue;
    const ambiguous = INSTRUMENTAL_MARKERS.find((m) => flat.includes(m));
    if (ambiguous) {
      return {
        vocalOnly: false,
        matched: hit,
        field,
        reason: `marqueur « ${hit} » ambigu dans ${field} (« ${ambiguous} » présent) — séparation conservée`,
      };
    }
    return { vocalOnly: true, matched: hit, field, reason: `« (${hit}) » détecté dans ${field} — piste voix seule` };
  }
  return { vocalOnly: false, matched: null, field: null, reason: 'aucun marqueur « vocal only »' };
}

/**
 * ALC-332 — LOI PURE DU COURT-CIRCUIT : faut-il SAUTER la séparation de stems pour cette piste ?
 * Le store (`extractDeckStems`) et le pré-roulage de lancement l'appellent — ils ne décident pas
 * eux-mêmes, si bien que « aucune séparation n'est déclenchée » est vérifiable par test.
 */
export function shouldSkipStemSeparation(meta: {
  title?: string | null;
  album?: string | null;
  genre?: string | null;
  comment?: string | null;
  filePath?: string | null;
}): { skip: boolean; reason: string; verdict: VocalOnlyVerdict } {
  const verdict = detectVocalOnlyTag(meta);
  return {
    skip: verdict.vocalOnly,
    reason: verdict.vocalOnly ? `séparation sautée — ${verdict.reason}` : `séparation normale — ${verdict.reason}`,
    verdict,
  };
}

/**
 * ALC-332 — LOI PURE D'AFFICHAGE : quelles bandes de stems afficher pour cette piste ? Sur une piste
 * « (vocal only) » il n'y a AUCUN stem séparé : seule `vocals` (VOIX) est rendue — ni BATT, ni BASSE,
 * ni INST./AUTRE — et aucun bouton d'extraction (les vues s'appuient sur cette même liste).
 */
export function stemKeysToDisplay(
  meta: { title?: string | null; album?: string | null; genre?: string | null; comment?: string | null; filePath?: string | null },
  allStems: readonly string[]
): string[] {
  return detectVocalOnlyTag(meta).vocalOnly ? allStems.filter((s) => s === 'vocals') : [...allStems];
}

export function tagSummary(t: NormalizedTrackTags): string {
  const parts = [t.title, t.artist, t.album, t.genre, t.year].filter(Boolean);
  if (t.titleFromFile) parts.push('titre déduit du nom de fichier');
  if (t.missing.length) parts.push(`tags partiels : ${t.missing.join(', ')}`);
  return parts.join(' • ');
}
