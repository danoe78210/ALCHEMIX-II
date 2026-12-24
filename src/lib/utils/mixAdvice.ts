/**
 * ALC-492 — RECOMMANDATIONS DE MIXAGE EXPLICABLES.
 *
 * Une suggestion sans justification est une opinion. Chaque recommandation porte donc :
 *   · ce qu'elle propose (une action concrète, chiffrée) ;
 *   · POURQUOI, avec la mesure qui la déclenche (le chiffre lu, pas une impression) ;
 *   · sa priorité, pour que l'écran puisse les ordonner.
 *
 * Toutes les valeurs viennent de signaux RÉELS du projet : `stemsMeta` (ratios HTDemucs), les tempos
 * effectifs des platines, les clés Camelot, l'état des stems. Aucune n'est inventée.
 *
 * Loi pure : testable sans DOM, sans audio, sans navigateur.
 */

/** Ce que la loi reçoit — un sous-ensemble lisible de l'état, pas le store entier. */
export interface MixAdviceInput {
  bpmA: number;
  bpmB: number;
  /** Clés Camelot (« 6A », « 9B »…) — null si la piste n'est pas analysée. */
  keyA: string | null;
  keyB: string | null;
  /** Ratios HTDemucs de la platine A (null si la télémétrie n'est pas disponible). */
  vocalActivityA: number | null;
  midCongestionA: number | null;
  vocalActivityB: number | null;
  midCongestionB: number | null;
  /** Les deux platines ont-elles leurs 4 stems séparés ? */
  stemsA: boolean;
  stemsB: boolean;
  /** La voix de chaque platine est-elle audible (couche efficace, ALC-472) ? */
  voixAudibleA: boolean;
  voixAudibleB: boolean;
}

export type AdviceKind = 'conflit_vocal' | 'congestion_medium' | 'ecart_tempo' | 'harmonie' | 'stems_absents';

export interface Advice {
  kind: AdviceKind;
  /** Priorité : 1 = à traiter d'abord. */
  priorite: 1 | 2 | 3;
  /** Le titre court, tel qu'il s'affiche. */
  titre: string;
  /** POURQUOI — la mesure qui déclenche la suggestion, chiffrée. */
  pourquoi: string;
  /** L'action proposée, chiffrée elle aussi. */
  action: string;
  /** Le paramètre visé par l'action (pour un futur « appliquer » ciblé). */
  cible: string;
}

const nombre = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/** Le rapport de tempo le plus simple entre deux tempos : « 3:2 », « 1:1 », « 2:1 »… ou null. */
export function tempoRatio(a: number, b: number): string | null {
  const x = nombre(a);
  const y = nombre(b);
  if (x === null || y === null || x <= 0 || y <= 0) return null;
  const grand = Math.max(x, y);
  const petit = Math.min(x, y);
  for (const [p, q] of [[1, 1], [3, 2], [2, 1], [3, 1], [4, 3], [5, 4]] as const) {
    if (Math.abs(grand / petit - p / q) < 0.02) return `${p}:${q}`;
  }
  return null;
}

/**
 * Les recommandations, ordonnées. Vide = rien à signaler, et c'est une réponse honnête :
 * on n'invente pas un conseil pour remplir un panneau.
 */
export function mixAdvice(input: MixAdviceInput): Advice[] {
  const out: Advice[] = [];

  // 1. CONFLIT VOCAL — les deux voix audibles en même temps : la règle d'or du mashup est violée.
  if (input.voixAudibleA && input.voixAudibleB) {
    out.push({
      kind: 'conflit_vocal',
      priorite: 1,
      titre: 'Deux voix principales se superposent',
      pourquoi: 'les voix des platines A et B sont toutes deux audibles — deux lignes mélodiques concurrentes',
      action: 'couper la voix d’une platine (outil MUET) ou baisser son dosage de −6 dB',
      cible: 'voix',
    });
  }

  // 2. CONGESTION DES MÉDIUMS — mesurée par HTDemucs, pas devinée.
  const congestion = Math.max(nombre(input.midCongestionA) ?? 0, nombre(input.midCongestionB) ?? 0);
  if (congestion >= 0.5) {
    out.push({
      kind: 'congestion_medium',
      priorite: 2,
      titre: 'Médiums encombrés',
      pourquoi: `l’indice de congestion médium atteint ${congestion.toFixed(2)} (seuil 0,50)`,
      action: 'ducking de −3.5 dB à 1800 Hz sur l’instrumental, ou passe-bas à 6 kHz sur la voix',
      cible: 'eq_medium',
    });
  }

  // 3. ÉCART DE TEMPO — le rapport musical d'abord : 3:2 se règle, un écart quelconque s'annonce.
  const ratio = tempoRatio(input.bpmA, input.bpmB);
  const ecart = nombre(input.bpmA) && nombre(input.bpmB) && input.bpmA > 0 && input.bpmB > 0
    ? Math.abs(input.bpmA / input.bpmB - 1) * 100
    : null;
  if (ecart !== null && ecart > 3) {
    out.push({
      kind: 'ecart_tempo',
      priorite: ratio ? 2 : 1,
      titre: ratio ? `Écart de tempo réglable (${ratio})` : 'Écart de tempo fort',
      pourquoi: `${input.bpmA.toFixed(1)} contre ${input.bpmB.toFixed(1)} BPM, soit ${ecart.toFixed(1)} % d’écart${ratio ? ` — rapport ${ratio}` : ''}`,
      action: ratio ? 'aligner le tempo et la phase (ALIGNER), ou ÷2 / ×2 sur la platine la plus rapide' : '÷2 ou ×2, ou stretch explicite : aucun rapport simple ne relie ces tempos',
      cible: 'tempo',
    });
  }

  // 4. HARMONIE — deux clés connues, on dit l'intervalle.
  const a = input.keyA;
  const b = input.keyB;
  if (a && b) {
    const chiffreA = Number.parseInt(a, 10);
    const chiffreB = Number.parseInt(b, 10);
    if (Number.isFinite(chiffreA) && Number.isFinite(chiffreB)) {
      const ecartQuintes = Math.min((chiffreA - chiffreB + 12) % 12, (chiffreB - chiffreA + 12) % 12);
      if (ecartQuintes >= 3) {
        out.push({
          kind: 'harmonie',
          priorite: 3,
          titre: 'Clés éloignées',
          pourquoi: `${a} contre ${b}, soit ${ecartQuintes} quintes d’écart (seuil 3)`,
          action: 'préférer un partenaire à ±1 quinte ou relatif, ou n’exposer que la batterie et la basse',
          cible: 'harmonie',
        });
      }
    }
  }

  // 5. STEMS ABSENTS — sans séparation, les gestes par registre sont impossibles : on le dit.
  if (!input.stemsA || !input.stemsB) {
    const manquants = [!input.stemsA ? 'A' : null, !input.stemsB ? 'B' : null].filter(Boolean).join(' et ');
    out.push({
      kind: 'stems_absents',
      priorite: 3,
      titre: `Stems non séparés (platine ${manquants})`,
      pourquoi: 'la séparation 4 registres n’est pas disponible sur cette platine : les gestes par registre et la pré-écoute par stem restent indisponibles',
      action: 'lancer ⚡ EXTRAIRE STEMS sur la platine concernée (extraction locale, cache disque)',
      cible: 'stems',
    });
  }

  return out.sort((x, y) => x.priorite - y.priorite);
}

/**
 * ALC-492 — PRÉ-ÉCOUTE DE RACCORD : la fenêtre courte autour d'une borne, en secondes.
 * 2 s avant et 2 s après par défaut, bornée à la durée du morceau et jamais négative.
 */
export function prelistenWindow(
  borneSecondes: number,
  dureeSecondes: number,
  avant = 2,
  apres = 2,
): { from: number; to: number; duree: number } {
  const duree = Math.max(0, nombre(dureeSecondes) ?? 0);
  const b = Math.max(0, Math.min(duree, nombre(borneSecondes) ?? 0));
  const from = Math.max(0, b - Math.max(0, avant));
  const to = Math.min(duree, b + Math.max(0, apres));
  return { from, to, duree: Math.max(0, to - from) };
}
