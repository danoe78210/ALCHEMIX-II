/**
 * ALC-354 : DICTIONNAIRE UNIQUE DES LIBELLÉS — une seule entrée par texte visible de l'interface.
 *
 * Raison d'être : l'audit du 15 déc. 2026 (capture 1772×1372, vue 03 • ORGUE) a montré du FR et de
 * l'EN dans la MÊME zone — « MASTER CLOCK SYNC » (devenu « HORLOGE MAÎTRE ») à côté de « MOTEUR AUDIO · PRÊT », « CLÉ A minor »
 * à côté de « CLÉ CAMELOT 8A · Mineur », « POWER OFF », et une trace technique « playStream OK ·
 * rate=0.5 ». Toute chaîne visible ajoutée ou modifiée passe par ici : changer une formulation ne
 * demande alors qu'une édition, et aucun composant ne réinvente sa propre variante.
 *
 * Convention : libellés EN MAJUSCULES pour les intitulés de bloc (le CSS les met en capitales de
 * toute façon), phrases en casse normale pour les états et messages.
 */
export const UI_LABELS = {
  // ── Bandeau supérieur ────────────────────────────────────────────────────────────────────────
  headerClock: 'HEURE VENEZIA',
  headerGuide: 'GUIDE MASHUP',
  headerEngine: 'MOTEUR AUDIO',
  headerEngineReady: '48 KHZ · PRÊT',
  headerEngineAnalyzing: 'ANALYSE MIR EN COURS',
  headerSync: 'HORLOGE MAÎTRE',
  headerSyncAnalyzing: 'CALAGE HORLOGE EN COURS…',
  headerSyncLocked: 'TEMPOS ALIGNÉS ✓',
  headerSyncWaitingTrack: 'EN ATTENTE DE PISTE',
  headerSyncMasterA: (bpm: number) => `MAÎTRE : PLATINE A (${bpm.toFixed(1)} BPM)`,
  headerSyncMasterB: (bpm: number) => `MAÎTRE : PLATINE B (${bpm.toFixed(1)} BPM)`,
  headerPower: 'QUITTER',
  headerPowerTitle: "Quitter AlcheMix II — coupe l'alimentation et vide le cache",

  // ── Télémétrie rythme & clé (par platine) ────────────────────────────────────────────────────
  telemetryTitle: 'TÉLÉMÉTRIE RYTHME & CLÉ',
  telemetryCellBpm: 'BPM',
  telemetryAnalyzingCaption: 'Analyse spectrale',
  telemetryCellCamelot: 'CLÉ CAMELOT',
  telemetryCellKey: 'CLÉ',
  keyModeMajor: 'Majeur',
  keyModeMinor: 'Mineur',
  telemetrySourceDsp: 'DSP',
  telemetrySourceConsensus: 'DSP+API ✓',
  telemetrySourceArbitred: 'ARBITRÉ',

  // ── Carton / Rouleau de la vue Orgue ─────────────────────────────────────────────────────────
  rollTitle: 'ROULEAU',
  rollTitleFull: 'Rouleau de partition • vue panoramique',
  rollRegister: 'REGISTRES',
  // ── ALC-357 : mini-ruban panoramique du Rouleau et familles de commandes de l'Orgue ────────────
  rollScrollbar: 'RUBAN',
  rollScrollbarAria: (axis: number, windowBars: number) =>
    `Ruban panoramique — fenêtre de ${windowBars} mesures sur un axe de ${axis}. Flèches ou molette : déplacer la fenêtre ; glisser le pouce ; cliquer la piste pour y centrer la vue.`,
  rollWindow: (start: number, end: number) => `M${start}–M${end}`,
  rollOverview: 'APERÇU',
  rollOverviewAria: (count: number) =>
    count > 0 ? `Aperçu des zones actives — ${count} bloc(s) portent au moins un registre` : 'Aperçu des zones actives — aucun registre posé',
  rollFollow: 'SUIVI',
  rollFollowOn: 'SUIVI ACTIF — la fenêtre suit la tête de lecture (cliquer pour figer la vue)',
  rollFollowOff: 'SUIVI COUPÉ — la fenêtre reste où elle est : déplacer le ruban ne la fait plus bouger',
  rollZoomGroupAria: 'Zoom de la fenêtre du ruban — 4, 8 ou 16 mesures',
  rollZoomKeyAria: (bars: number) => `Fenêtre du ruban sur ${bars} mesures`,
  rollZoomKeyTitle: (bars: number, axis: number) =>
    `FENÊTRE ${bars} M — la fenêtre du ruban couvre ${bars} mesures sur l'axe de ${axis}`,
  rollCylinder: 'CYLINDRE',
  organFamTransport: 'TRANSPORT',
  organFamEditIa: 'ÉDITION & IA',
  organFamState: 'ÉTAT',
  organFamIa: 'IA',
  organFamSave: 'SAUVEGARDE & ÉTAT',
  organFamRegisters: 'REGISTRES A · B',
  mixBlockTitle: 'MIXAGE — BALANCE & AUTO-MIX',
  organFollowAria: 'Suivi de lecture — la fenêtre du ruban suit la tête de lecture',
  rollRegionStems: 'un stem et un seul',
  rollHeadNow: (title: string) => `SECTION — ${title}`,
  rollHeadNext: (bar: number, title: string) => `M${bar} • ${title}`,
  rollHeadEnd: 'fin de partition',
  rollHeadIdle: 'Rouleau prêt — cliquez pour vous déplacer dans la partition',
  rollHeadEmpty: 'Aucune partition chargée — créez le mashup IA pour orchestrer',
  /** ALC-368 : format exact de la maquette — `mm:ss · M<n> · temps <t>` (t = temps dans la mesure). */
  rollPlayhead: (bar: number, clock: string, beat: number) => `${clock} · M${bar} · temps ${beat}`,
  rollHoverEmpty: 'Survolez un bloc ou une piste pour lire son détail',
  rollTrace: 'TRACE',
  rollTraceEmpty: 'aucune activité enregistrée',
  organStemGroupAria: (deck: string) => `Registres de la platine ${deck} — cliquer pour couper (muet), mettre en solo ou rétablir`,
  rollWelcomeTitle: 'Aucune partition sur le cylindre',
  rollWelcomeDeck: (deck: string) => `Platine ${deck} chargée — composer, coller ou ouvrir l’éditeur`,
  rollWelcomeNoDeck: 'Charger les platines A et B pour composer une partition',
  rollCreateIa: '✦ CRÉER UNE PARTITION IA',
  rollOpenEditor: "✎ OUVRIR L'ÉDITEUR",

  // ── Bandeau inférieur (crossfader & auto-mix) ───────────────────────────────────────────────
  mixDeckA: 'VOLUME A',
  mixDeckB: 'VOLUME B',
  mixBalance: 'BALANCE',
  /** ALC-364 : repères de côté du fader (plus de « 100 % » ambigu de part et d'autre de la valeur). */
  mixBalanceEndA: '◄ PLATINE A',
  mixBalanceEndB: 'PLATINE B ►',
  mixBalanceCenter: 'CENTRER 50/50',
  mixCrossfaderAria: 'Crossfader maître — platine A ↔ platine B',
  mixAutoMix: 'AUTO-MIX',
  mixAutoMixBars: (bars: number) => `${bars} MESURES`,
  mixAutoMixTarget: (deck: string) => `AUTO-MIX → ${deck}`,
  mixStop: 'ARRÊT',
  // L'écart de tempo et la compatibilité harmonique sont FORMULÉS par les lois pures de
  // `consoleDisplay.ts` (`syncGapText`, `harmonyIndicatorText`) : le dictionnaire ne recopie jamais
  // une règle de calcul, il ne porte que les intitulés fixes.
  mixHarmonyAria: (a: string, b: string, label: string) => `Compatibilité harmonique ${a} ↔ ${b} : ${label}`,

  // ── ALC-368 : vocabulaire unifié — français intégral, un seul mot par commande ───────────────
  /** Le transport unifié du rouleau (aucune ambiguïté avec les touches des platines). */
  transportPlay: 'LECTURE',
  transportPause: 'PAUSE',
  transportStop: 'ARRÊT',
  /** Touches des platines, en français (plus de PLAY / STOP / LOAD / EJECT / REW / FFWD). */
  deckLoad: 'CHARGER',
  deckEject: 'ÉJECTER',
  deckRew: 'RECUL',
  deckFfwd: 'AVANCE',
  meterPeak: 'CRÊTE',
  meterClip: 'SATURATION',
  deckTransportAria: (deck: string) =>
    `Transport de la platine ${deck} — recul, avance, lecture, arrêt, chargement, éjection`,
  /** ALC-368 : les DEUX horloges sont nommées — plus d'ambiguïté entre chrono et position. */
  clockDeck: 'CHRONO PLATINE',
  clockRoll: 'POSITION ROULEAU',
  /** Le compteur du rouleau annonce la MESURE ; le chrono de platine, lui, annonce mm:ss. */
  clockRollTitle: (bar: number) =>
    `POSITION ROULEAU — mesure M${bar} sur l'axe du rouleau. Le chrono de platine (mm:ss) est une autre horloge : temps écoulé du morceau chargé.`,
  /** ALC-368 : raccourcis clavier rappelés discrètement sous le transport. */
  shortcutsHint: 'ESPACE lecture/pause · ← → mesure · MAJ désactive l’aimantation',
  shortcutsHintTitle:
    'ESPACE : lecture/pause — ← / → : saut d’une mesure — MAJ (maintenu) : désactive l’aimantation du rouleau',
  /** ALC-368 : glossaire au survol des termes techniques conservés. */
  glossaryBpm:
    'BPM — battements par minute : la vitesse du morceau. L’écart affiché est la différence avec l’autre platine.',
  glossaryDb: 'dB — décibel : unité de niveau sonore. 0 dB = pleine échelle, −∞ = silence.',
  /** ALC-368 : marqueur discret sur le ruban quand la PARTITION coupe une piste. */
  stemCutByScore: 'COUPÉE PAR LA PARTITION',
  stemCutByScoreTitle: (deck: string, stem: string) =>
    `COUPÉE PAR LA PARTITION — la piste ${stem} de la platine ${deck} est muette sur ce bloc du rouleau`,
  /** ALC-368 : contrôles par ligne de stem (colonne gauche du rouleau). */
  stemRowMute: (stem: string) => `M — couper la piste ${stem} (muet)`,
  stemRowSolo: (stem: string) => `S — isoler la piste ${stem} (solo)`,
  stemRowGain: (stem: string, db: string) => `Volume de la piste ${stem} — ${db}`,
  stemRowTitle: (deck: string, stem: string) => `${stem} — platine ${deck}`,

  // ── Platines : états inactifs explicites ────────────────────────────────────────────────────
  idleClock: '--:--',
  idleVu: 'VU —',
  statusConnected: 'CONNECTÉ',
  statusIdle: 'INACTIF',
  statusError: 'ERREUR AUDIO',
  emptyTrack: 'Aucune piste chargée',
} as const;

export type UiLabelKey = keyof typeof UI_LABELS;
