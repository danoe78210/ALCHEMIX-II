<!--
  ALC-489 / ALC-491 — ATELIER PLEIN ÉCRAN DE WAVE STUDIO.

  L'atelier appartient à Wave Studio : il ne renvoie vers aucune autre vue (ni BeatgridView, ni
  SampleEditorModal, ni ArrangementEditorModal).

  ALC-491 — les gestes d'édition sont désormais RÉELS, et ils passent tous par les lois pures de
  `$lib/utils/clipEdit` : rognage, coupe 4-stems, clonage, mute, avec une pile annuler/rétablir.
  L'atelier ne contient aucune règle métier — il appelle, il affiche, il empile.

  APPLIQUER compile les clips (`compileClipsToArrangementScore`), sérialise et écrit la partition dans
  le moteur (`importArrangementScoreText`) : c'est ce qui rend `partitionState: 'appliquée'` et
  `clipWindows.actives > 0` atteignables DEPUIS l'atelier.

  Reste à porter (dit, pas caché) : le rendu Canvas 2D des formes d'onde (RMS translucide + pics crête,
  devicePixelRatio ≤ 3) alimenté par le cache `loadStemWaves`, et le slip au clavier. Les bandes
  affichent aujourd'hui les BLOCS de clips — la donnée de montage réelle — et non l'enveloppe audio.
-->
<script lang="ts">
  import {
    compileClipsToArrangementScore,
    sampleClipsFromArrangementScore,
    serializeArrangementScore,
    type SampleClip,
  } from '$lib/audio/stemMix';
  import {
    EDIT_LIMITS, cloneClip, createEditHistory, cutClipsAtBar, montageBars,
    setClipFade, slipClip, toggleClipMute, trimClip, amorceMontage, phrasesDeMesures, type EditHistory,
  } from '$lib/utils/clipEdit';
  import WaveCanvas from './WaveCanvas.svelte'; // ALC-491 : bande d'onde, cache partagé loadStemWaves
  import { mixAdvice, prelistenWindow } from '$lib/utils/mixAdvice'; // ALC-492 : conseils explicables + pré-écoute
  import { etatStemsDe, aimanterBarre, fenetreApresZoom, etatPhrase } from '$lib/utils/atelier'; // ALC-500 / ALC-504 : lois de l'atelier
  import { CIBLES_REGISTRE } from '$lib/utils/waveform'; // ALC-504 : calibration par registre
  import { mixerStore } from '$lib/stores/mixer.svelte';
  import { measureLabel } from '$lib/utils/editorPlaylist';
  import VzKey from './VzKey.svelte';

  interface Props {
    /** Ouverture de l'atelier (lié par Wave Studio). */
    open?: boolean;
  }
  let { open = $bindable(false) }: Props = $props();

  type Outil = 'fleche' | 'ciseau' | 'cloner' | 'muet';
  const OUTILS: readonly { id: Outil; label: string; icon: string; touche: string }[] = [
    { id: 'fleche', label: 'Flèche', icon: 'arrow_selector_tool', touche: '1' },
    { id: 'ciseau', label: 'Ciseau', icon: 'content_cut', touche: '2' },
    { id: 'cloner', label: 'Cloner', icon: 'content_copy', touche: '3' },
    { id: 'muet', label: 'Muet', icon: 'volume_off', touche: '4' },
  ];
  const AIMANTS = ['OFF', '1/4', '1/2', '1 MES', '4 MES'] as const;
  /** Mesures visibles par défaut : la fenêtre de travail de l'axe. */
  const FENETRE_DEFAUT = 32;

  let outil = $state<Outil>('fleche');
  let aimant = $state<(typeof AIMANTS)[number]>('1/4');
  let note = $state<string | null>(null);
  let selection = $state<string | null>(null);
  /** Fenêtre visible de l'axe : première mesure et nombre de mesures affichées. */
  let debut = $state(1);
  let fenetre = $state(FENETRE_DEFAUT);
  /** ALC-500 — la case sous le curseur : la coupe rapide (`C`) frappe LÀ, comme la souris. */
  let survol = $state<{ deck: 'A' | 'B'; bar: number } | null>(null);

  /** ALC-500 — zoom `Ctrl + Molette` centré sur le curseur (loi pure `fenetreApresZoom`). */
  function molette(e: WheelEvent): void {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const barre = survol ? Math.round(survol.bar) : debut + Math.floor(fenetre / 2);
    const delta = e.deltaY > 0 ? 4 : -4;
    const r = fenetreApresZoom(debut, fenetre, Math.max(4, portee), barre, delta);
    debut = r.debut;
    fenetre = r.fenetre;
  }

  /** Le montage de départ : celui qui est APPLIQUÉ, sinon rien (l'état vide est un état légitime). */
  function amorce(): SampleClip[] {
    const score = mixerStore.activeArrangementScore;
    return score ? sampleClipsFromArrangementScore(score) : [];
  }

  /**
   * ALC-497 — la pile `createEditHistory` vit dans des FERMETURES (deux tableaux `past` / `future`) :
   * Svelte 5 ne suivra jamais une fermeture. Enveloppée dans `$state`, elle ne notifiait donc RIEN :
   * `clips` restait figé sur l'état d'ouverture — d'où « 0 clips · 1 mesures » et l'écran d'accueil
   * encore monté — pendant que le bandeau, lui (un vrai `$state`), annonçait « TRAME A/B posée —
   * 8 clip(s), 166 mesures ». Deux vérités contradictoires sur la même action.
   *
   * On garde donc la pile HORS de la réactivité et on PUBLIE son sommet dans un `$state` à chaque
   * pas (geste, annuler, rétablir) : un seul point de vérité, un seul endroit qui l'écrit.
   */
  let historique = createEditHistory<SampleClip[]>(amorce());
  let clips = $state<SampleClip[]>(historique.present);
  let profondeur = $state<{ past: number; future: number }>(historique.depth());
  const portee = $derived(montageBars(clips));
  const pas = $derived(profondeur.past);

  /** Publie le sommet de la pile dans l'état réactif — le SEUL endroit qui le fait. */
  function publier(): void {
    clips = historique.present;
    profondeur = historique.depth();
  }

  const enLecture = $derived(mixerStore.mashupTransportState === 'playing');
  const clock = $derived(measureLabel(mixerStore.arrangementBarNow ?? 1));
  const bpm = $derived(Math.round(mixerStore.masterBpmNow));

  /** Un geste d'édition : on empile le nouvel état, et on dit ce qui vient d'être fait. */
  function geste(next: SampleClip[], message: string): void {
    historique.push(next);
    publier();
    note = message;
  }

  /**
   * ALC-494 — AMORCER UN MONTAGE depuis l'état vide.
   *
   * L'état vide (`0 clips · 1 mesures`) reste un état LÉGITIME : l'atelier ne se remplit jamais tout
   * seul à l'ouverture. C'est l'utilisateur qui demande, ici, et la loi `amorceMontage` construit la
   * trame à partir des platines réellement chargées (`DeckState.filePath` / `stems` déjà exposés) :
   * une platine vide ne produit aucun clip.
   */
  function amorcer(): void {
    const decks = ([['A', mixerStore.deckA], ['B', mixerStore.deckB]] as const)
      .filter(([, d]) => Boolean(d.filePath))
      .map(([deck, d]) => {
        // ALC-496 — les registres qui EXISTENT sur cette platine. `stems` absent = pas de séparation :
        // on ne devine rien, on laisse `registres` indéfini (les quatre bandes, chacune avec son repli
        // explicite `.eflat` dans WaveCanvas).
        const dispo = d.stems
          ? (['vocals', 'drums', 'bass', 'other'] as const).filter((k) => Boolean(d.stems![k]))
          : undefined;
        return {
          deck,
          durationSeconds: d.durationSeconds,
          bpm: mixerStore.masterBpmNow,
          label: (d.trackTitle || d.filePath || '').split(/[\\/]/).pop() || `Platine ${deck}`,
          ...(dispo ? { registres: dispo } : {}),
        };
      });
    if (!decks.length) {
      note = 'AMORÇAGE — aucune platine chargée : l’atelier reste vide, et rien n’est inventé.';
      return;
    }
    const trame = amorceMontage(decks);
    if (!trame.length) {
      note = 'AMORÇAGE — les platines chargées n’ont pas de durée exploitable : l’atelier reste vide.';
      return;
    }
    selection = null;
    geste(trame, `TRAME A/B posée — ${trame.length} clip(s), ${montageBars(trame)} mesures.`);
    debut = 1;
    fenetre = Math.max(4, Math.min(32, montageBars(trame)));
  }

  /**
   * ALC-496 — les registres qui n'ont PAS de chemin sur cette platine. La bande porte déjà son repli
   * `.eflat` (WaveCanvas), mais un repli muet se lit comme une panne : on les NOMME.
   * `null` = pas de séparation du tout (la platine joue le fichier entier) : ce n'est pas un manque.
   */
  function registresManquants(deck: 'A' | 'B'): string[] {
    const d = deck === 'A' ? mixerStore.deckA : mixerStore.deckB;
    if (!d.stems) return [];
    const stems = d.stems;
    return REGISTRES.filter((r) => !stems || !stems[r.key]).map((r) => r.label);
  }

  /** Le clip de cette platine qui couvre cette mesure (null = silence) — lu par la bande. */
  function clipDe(d: 'A' | 'B', bar: number): SampleClip | null {
    return clips.find((x) => x.deck === d && bar >= x.targetStartBar - 1e-9 && bar < x.targetStartBar + x.durationBars - 1e-9) ?? null;
  }

  /**
   * ALC-515 — LE FOND D'UNE CASE, EN COUCHES ORDONNÉES.
   *
   * Un rectangle ne disait rien : actif, muet, fondu et sélectionné se ressemblaient. Ici chaque état
   * a sa MATIÈRE, pas seulement sa couleur :
   *   · actif       → aplat du canal (émeraude A / bleu B), translucide ;
   *   · muet        → hachures sombres, et l'aplat disparaît ;
   *   · fondu       → triangle doré au coin concerné (haut-gauche = entrée, haut-droit = sortie) ;
   *   · sélectionné → bordure or de 2 px (portée par `outline`, jamais par la couleur de fond).
   * L'ordre des couches compte : les triangles sont posés AVANT les hachures pour rester visibles.
   */
  function fondCase(d: 'A' | 'B', clip: SampleClip | null): string {
    const couches: string[] = [];
    if (clip?.fadeInMs) couches.push('linear-gradient(135deg,#edbf7a 0 5px,transparent 5px)');
    if (clip?.fadeOutMs) couches.push('linear-gradient(225deg,#edbf7a 0 5px,transparent 5px)');
    return couches.length ? couches.join(',') : 'none';
  }

  /**
   * ALC-518 — LA RÈGLE NEUTRE.
   *
   * ALC-517 avait supprimé les cases, mais laissé un RUBAN coloré continu sur toutes les mesures : la
   * règle entière était teintée, donc elle ne montrait plus rien en particulier. Ici la règle redevient
   * un FILET LAITON neutre, et seuls trois faits s'y matérialisent :
   *   · les BORNES de coupe (un trait doré vertical au début et à la fin d'un clip) ;
   *   · l'état MUET (une atténuation claire, jamais un aplat de canal) ;
   *   · le clip SÉLECTIONNÉ (cadre doré, porté par l'outline de la case).
   */
  function borneDe(d: 'A' | 'B', bar: number): 'debut' | 'fin' | 'deux' | null {
    const clip = clipDe(d, bar);
    if (!clip) return null;
    const debut = Math.round(clip.targetStartBar);
    const fin = Math.round(clip.targetStartBar + clip.durationBars - 1);
    const gauche = bar <= debut;
    const droite = bar >= fin;
    if (gauche && droite) return 'deux';
    if (gauche) return 'debut';
    if (droite) return 'fin';
    return null;
  }

  /**
   * ALC-516 — MUET SANS HACHURES, MUET SANS APLAT (ALC-518). Le muet se dit par la GÉOMÉTRIE : 40 %
   * de la hauteur du rail, 45 % d'opacité — on voit qu'il existe et qu'il est éteint, sans le confondre
   * avec l'actif, qui n'a plus aucun aplat.
   */
  function hauteurCase(clip: SampleClip | null): string { return clip?.muted ? '40%' : '100%'; }
  function opaciteCase(clip: SampleClip | null): number { return clip?.muted ? 0.45 : 1; }

  function couleurCase(d: 'A' | 'B', clip: SampleClip | null): string {
    if (!clip) return 'transparent';
    // ALC-516 : un clip muet reste VISIBLE — couleur du canal, simplement plus sourde. Rendre
    // `transparent` l'effaçait, et un clip qu'on ne voit plus se lit comme un trou dans la grille.
    if (clip.muted) return d === 'A' ? '#10b9812e' : '#00A3FF2e';
    return d === 'A' ? '#10b98155' : '#00A3FF55';
  }

  /**
   * ALC-515 — LE REPÈRE D'UNE PHRASE : rôle + plage + durée, en une ligne courte.
   * Les cases d'une mesure font ~18 px : y écrire un libellé serait illusoire. Le repère vit donc au
   * niveau de la PHRASE, et les cases portent l'état.
   */
  function resumePhrase(d: 'A' | 'B', bars: readonly number[]): string {
    const premier = bars[0];
    const dernier = bars[bars.length - 1];
    const clip = clipDe(d, premier);
    if (!clip) return `M${premier}–M${dernier} · silence`;
    const role = clip.label || clip.stem.toUpperCase();
    const n = bars.filter((b) => clipDe(d, b)?.id === clip.id).length;
    return `${role} · M${premier}–M${dernier} · ${n} mes.`;
  }

  /** Clic sur une case de bande : l'outil décide, la mesure vient de la case. */
  function clicBande(deck: 'A' | 'B', bar: number): void {
    const c = clipDe(deck, bar);
    if (outil === 'ciseau') {
      const avant = clips.length;
      const apres = cutClipsAtBar(clips, bar);
      if (apres.length === avant) {
        note = `Coupe refusée en M${bar} : aucun clip ne l’enjambe, ou le fragment serait trop court.`;
        return;
      }
      geste(apres, `COUPE 4-stems en M${bar} — ${apres.length - avant} fragment(s) de plus.`);
      return;
    }
    if (!c) {
      selection = null;
      return;
    }
    selection = c.id;
    if (outil === 'muet') {
      geste(toggleClipMute(clips, c.id), `${c.label} — ${c.muted ? 'rétabli' : 'muet'}.`);
      return;
    }
    if (outil === 'cloner') {
      geste(cloneClip(clips, c.id), `${c.label} cloné à la suite de sa platine.`);
      return;
    }
    note = `${c.label} — M${c.targetStartBar} → M${c.targetStartBar + c.durationBars} (source M${c.sourceStartBar}).`;
  }

  /**
   * ALC-491 : SLIP au pointeur — Alt + clic sur une case décale la FENÊTRE DE SOURCE du clip
   * sélectionné jusqu'à cette mesure, sans bouger le clip. La loi borne (jamais avant la mesure 1).
   */
  function glisserSource(bar: number): void {
    const sel = clips.find((c) => c.id === selection);
    if (!sel) {
      note = 'Slip : sélectionnez d’abord un clip (outil Flèche).';
      return;
    }
    const delta = bar - sel.targetStartBar;
    const next = slipClip(sel, delta);
    geste(clips.map((x) => (x.id === sel.id ? next : x)), `SLIP — source alignée sur M${bar} (le clip ne bouge pas).`);
  }

  /** ALC-491 : FONDUS — pas de 10 ms, bornés par la protection anti-clic de la loi. */
  function fonder(edge: 'in' | 'out', pas: number): void {
    const sel = clips.find((c) => c.id === selection);
    if (!sel) return;
    const actuel = edge === 'in' ? (sel.fadeInMs ?? 0) : (sel.fadeOutMs ?? 0);
    const next = setClipFade(sel, edge, actuel + pas);
    const obtenu = edge === 'in' ? (next.fadeInMs ?? 0) : (next.fadeOutMs ?? 0);
    geste(clips.map((x) => (x.id === sel.id ? next : x)), `Fondu ${edge === 'in' ? 'd’entrée' : 'de sortie'} — ${obtenu} ms.`);
  }

  /** Rognage par les poignées : la borne est bornée par la loi, pas par la souris. */
  function rogner(id: string, edge: 'start' | 'end', bar: number): void {
    const c = clips.find((x) => x.id === id);
    if (!c) return;
    const next = trimClip(c, edge, bar);
    geste(clips.map((x) => (x.id === id ? next : x)), `Rognage ${edge === 'start' ? 'début' : 'fin'} — ${next.durationBars} mesures.`);
  }

  /** ALC-491 : annuler / rétablir — la pile est la seule autorité. */
  function annuler(): void {
    if (!historique.canUndo()) return;
    historique.undo();
    publier();
    note = 'Annulé.';
  }
  function retablir(): void {
    if (!historique.canRedo()) return;
    historique.redo();
    publier();
    note = 'Rétabli.';
  }

  /** ALC-491 : écrit la partition compilée dans le moteur, puis referme. */
  function appliquer(): void {
    if (!clips.length) {
      note = 'Aucun clip à appliquer — l’atelier reste ouvert, rien n’a été écrit.';
      return;
    }
    const score = compileClipsToArrangementScore(clips, { masterBpm: bpm > 0 ? bpm : 120 });
    const verdict = mixerStore.importArrangementScoreText(serializeArrangementScore(score));
    if (!verdict.ok) {
      note = verdict.error ?? 'Partition refusée par le moteur.';
      return;
    }
    note = null;
    open = false;
  }

  function fermer(): void {
    note = null;
    open = false;
  }

  function onTouche(e: KeyboardEvent): void {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (assistants) { assistants = false; return; }
      fermer();
      return;
    }
    // Annuler / rétablir : Ctrl+Z et Ctrl+Maj+Z (ou Ctrl+Y).
    if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      if (e.shiftKey) retablir();
      else annuler();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) {
      e.preventDefault();
      retablir();
      return;
    }
    // Clonage du clip sélectionné : Ctrl+D.
    if ((e.ctrlKey || e.metaKey) && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      if (selection) geste(cloneClip(clips, selection), 'Clip cloné (Ctrl+D).');
      return;
    }
    // ALC-500 — LAME MAGNÉTIQUE : `C` coupe là où le curseur se trouve, calé par l'aimant.
    if ((e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (!survol) {
        note = 'COUPE RAPIDE — survolez une mesure, puis C coupera sous le curseur.';
        return;
      }
      const barre = aimanterBarre(survol.bar, aimant);
      const avant = clips.length;
      const apres = cutClipsAtBar(clips, barre);
      if (apres.length === avant) {
        note = `Coupe refusée en M${barre} : aucun clip ne l’enjambe, ou le fragment serait trop court.`;
        return;
      }
      geste(apres, `COUPE 4-stems en M${barre} (lame ${aimant}) — ${apres.length - avant} fragment(s) de plus.`);
      return;
    }
    const t = OUTILS.find((o) => o.touche === e.key);
    if (t) {
      e.preventDefault();
      outil = t.id;
    }
  }

  /** ALC-492 : le tiroir PRÉCISION est FERMÉ par défaut — rien n'encombre le montage. */
  let precision = $state(false);
  /** ALC-500 — menu ASSISTANTS IA : FERMÉ par défaut, en `position: fixed` (hors overflow-hidden). */
  let assistants = $state(false);

  /** Les 4 registres d'une platine, dans l'ordre d'affichage. */
  // ALC-504 : chaque registre porte sa CIBLE de calibration — une voix ne se lit pas comme une
  // batterie, une basse comme un reste harmonique. Les valeurs viennent de `CIBLES_REGISTRE`.
  const REGISTRES = [
    { key: 'vocals', label: 'VOIX', icon: 'mic' },
    { key: 'drums', label: 'BATT', icon: 'graphic_eq' },
    { key: 'bass', label: 'BASSE', icon: 'piano' },
    { key: 'other', label: 'AUTRE', icon: 'auto_awesome' },
  ] as const;

  /** ALC-499 — l'accès au deck d'une bande, une seule fois pour tout le gabarit. */
  function deckDe(d: 'A' | 'B') {
    return d === 'A' ? mixerStore.deckA : mixerStore.deckB;
  }

  /**
   * ALC-499 — le fichier ENTIER d'une platine, échantillonné pour une bande de repli.
   *
   * Sans stems, les quatre bandes de registre montraient quatre lignes plates : illisibles, elles
   * donnaient l'impression d'un atelier vide ou en panne. Les peaks du deck (`waveformPeaks`,
   * déjà chargés à l'ouverture du fichier) décrivent le morceau entier : on les échantillonne en
   * 96 barres et on les rend pour ce qu'ils sont — le fichier, pas une séparation.
   */
  const BANDES_ENTIER = 96;
  function peaksEntier(deck: 'A' | 'B'): number[] {
    const src = deckDe(deck).waveformPeaks ?? [];
    if (!src.length) return [];
    const pas = Math.max(1, Math.floor(src.length / BANDES_ENTIER));
    const out: number[] = [];
    for (let i = 0; i < src.length; i += pas) {
      let max = 0;
      for (let j = i; j < Math.min(src.length, i + pas); j++) {
        const v = Math.abs(src[j] ?? 0);
        if (v > max) max = v;
      }
      out.push(Math.max(4, Math.min(100, Math.round(max * 100))));
    }
    return out;
  }

  /** ALC-492 — RÉSERVE 1 CLOSE : les chemins de stems existent DÉJÀ dans le store
   *  (`DeckState.stems: StemPaths | null`, exposé par l'IPC `separate_stems`). Aucun champ à ajouter :
   *  on lit ce qui est là, et `WaveCanvas` passe par le cache partagé. */
  function cheminStem(deck: 'A' | 'B', registre: 'vocals' | 'drums' | 'bass' | 'other'): string | null {
    const d = deck === 'A' ? mixerStore.deckA : mixerStore.deckB;
    return d.stems ? (d.stems[registre] ?? null) : null;
  }

  /** ALC-492 : les recommandations, calculées sur les signaux RÉELS du store. */
  const conseils = $derived(
    mixAdvice({
      bpmA: mixerStore.effectiveBpmA,
      bpmB: mixerStore.effectiveBpmB,
      keyA: mixerStore.deckA.camelotKey || null,
      keyB: mixerStore.deckB.camelotKey || null,
      vocalActivityA: mixerStore.deckA.stemsMeta?.vocalActivityRatio ?? null,
      midCongestionA: mixerStore.deckA.stemsMeta?.midCongestionScore ?? null,
      vocalActivityB: mixerStore.deckB.stemsMeta?.vocalActivityRatio ?? null,
      midCongestionB: mixerStore.deckB.stemsMeta?.midCongestionScore ?? null,
      stemsA: mixerStore.deckA.stemsStatus === 'ready',
      stemsB: mixerStore.deckB.stemsStatus === 'ready',
      voixAudibleA: !mixerStore.soundingStemMute('A', 'vocals'),
      voixAudibleB: !mixerStore.soundingStemMute('B', 'vocals'),
    }),
  );

  /** ALC-492 : la fenêtre de pré-écoute autour du clip sélectionné (2 s avant / 2 s après). */
  const preEcoute = $derived.by(() => {
    const sel = clips.find((c) => c.id === selection);
    if (!sel) return null;
    const mesureSec = mixerStore.masterBpmNow > 0 ? (60 / mixerStore.masterBpmNow) * 4 : 2;
    const borne = sel.targetStartBar * mesureSec;
    const duree = Math.max(borne + sel.durationBars * mesureSec, 1);
    return prelistenWindow(borne, duree);
  });

  /**
   * ALC-516 — L'INSPECTION VIT DANS LA BARRE, PLUS DANS LES SEGMENTS.
   *
   * Un segment fait ~18 px de large : y écrire « VOIX · M5–M8 · 4 mes. » produisait un chapelet de
   * textes illisibles qui se répétait d'une phrase à l'autre. La barre supérieure, elle, ne tronque
   * pas — elle dit tout : mesure, platine, rôle, état, durée, fondus.
   */
  const inspection = $derived.by(() => {
    if (survol) {
      const c = clipDe(survol.deck, survol.bar);
      if (!c) return `M${survol.bar} · ${survol.deck} · silence`;
      const fondus = `${c.fadeInMs ? ' · fondu entrée' : ''}${c.fadeOutMs ? ' · fondu sortie' : ''}`;
      return `M${survol.bar} · ${survol.deck} · ${c.label || c.stem.toUpperCase()} · ${c.muted ? 'muet' : 'actif'} · ${c.durationBars} mes.${fondus}`;
    }
    const sel = clips.find((c) => c.id === selection);
    if (sel) {
      return `SÉLECTION · ${sel.deck} · ${sel.label || sel.stem.toUpperCase()} · M${sel.targetStartBar}–M${sel.targetStartBar + sel.durationBars - 1} · ${sel.durationBars} mes.`;
    }
    return 'SURVOLEZ UNE CASE POUR L’INSPECTION';
  });

  /** ALC-492 : navigation panoramique — la fenêtre visible de l'axe, bornée à la portée du montage. */
  function cadrer(deltaDebut: number, deltaFenetre: number): void {
    fenetre = Math.max(4, Math.min(EDIT_LIMITS.maxBars, fenetre + deltaFenetre));
    debut = Math.max(1, Math.min(Math.max(1, portee - fenetre + 1), debut + deltaDebut));
  }
</script>

<svelte:window onkeydown={onTouche} />

{#if open}
  <!-- ALC-493 : NE JAMAIS ajouter `relative` ici. `fixed` et `relative` règlent la MÊME propriété :
       quelle que soit l'ordre des classes, c'est l'ordre des règles CSS qui tranche — et `relative`
       gagne. L'atelier redevenait alors une boîte de la largeur de la colonne (680 px au lieu de
       1440), donc « le bouton ne réagit plus ». `fixed` suffit : il établit déjà le bloc conteneur
       dont le tiroir PRÉCISION a besoin. -->
  <div
    class="fixed inset-0 z-50 h-screen overflow-hidden bg-[#120d0a] text-[#e8e0d2] flex flex-col"
    data-testid="wave-workshop"
    role="dialog"
    aria-modal="true"
    aria-label="Atelier de montage Wave Studio"
  >
    <!-- ─── BARRE 1 — TRANSPORT & HORLOGE MAÎTRE ─────────────────────────────────────────────── -->
    <header class="flex items-center gap-2 px-3 h-[40px] shrink-0 border-b border-[#edbf7a]/25 bg-[#17120f] min-w-0 overflow-hidden">
      <span class="material-symbols-outlined text-[#edbf7a] shrink-0" aria-hidden="true">graphic_eq</span>
      <span class="font-mono text-[12px] font-bold tracking-[0.14em] text-[#edbf7a] whitespace-nowrap shrink-0">ATELIER</span>
      <span class="font-mono text-[11px] tabular-nums text-[#c9a24a] whitespace-nowrap shrink-0" data-testid="workshop-clock">{clock}</span>
      <span class="font-mono text-[11px] tabular-nums text-[#9b8f80] whitespace-nowrap shrink-0" data-testid="workshop-bpm">{bpm} BPM</span>
      <span class="flex-1 min-w-[6px]"></span>
      {#if note}
        <span class="font-mono text-[10px] text-[#edbf7a] whitespace-nowrap min-w-0 truncate" role="status" data-testid="workshop-note">{note}</span>
      {/if}
      <span class="shrink-0">
        <VzKey size="sm" cap="dark" icon="auto_awesome" pressed={assistants} testid="workshop-assistants"
          ariaLabel="Ouvrir le menu ASSISTANTS IA"
          title="ASSISTANTS IA — amorçage, extraction des stems, conseils de mixage, pré-écoute"
          onclick={() => (assistants = !assistants)}></VzKey>
      </span>
      <span class="shrink-0">
        <VzKey size="sm" cap="dark" icon="undo" testid="workshop-undo"
          ariaLabel="Annuler le dernier geste" title="ANNULER — revenir au geste précédent (Ctrl+Z)"
          onclick={annuler}></VzKey>
      </span>
      <span class="shrink-0">
        <VzKey size="sm" cap="dark" icon="redo" testid="workshop-redo"
          ariaLabel="Rétablir le geste annulé" title="RÉTABLIR — rejouer le geste annulé (Ctrl+Maj+Z)"
          onclick={retablir}></VzKey>
      </span>
      <span class="shrink-0">
        <VzKey size="sm" cap="copper" tier="hero" icon="check" testid="workshop-apply"
          ariaLabel="Appliquer le montage et refermer l’atelier"
          title="APPLIQUER — écrire la partition compilée dans le moteur, puis refermer l’atelier"
          onclick={appliquer}></VzKey>
      </span>
      <span class="shrink-0">
        <VzKey size="sm" cap="dark" icon="close" testid="workshop-close"
          ariaLabel="Fermer l’atelier" title="FERMER — refermer l’atelier (ÉCHAP)"
          onclick={fermer}></VzKey>
      </span>
    </header>


    <!-- ALC-500 — MENU ASSISTANTS IA : `position: fixed`, donc HORS de l'`overflow-hidden` de l'atelier
         et de ses bandes. Un menu qui se ferait rogner par la zone de montage serait inutilisable. -->
    {#if assistants}
      <div
        class="fixed right-3 top-[78px] z-[60] w-[300px] flex flex-col gap-1 rounded-lg border border-[#665643] bg-[#17120f] p-2 shadow-[0_10px_24px_rgba(0,0,0,0.55)]"
        data-testid="workshop-assistants-panel"
        role="menu"
        aria-label="Assistants IA"
      >
        <span class="font-mono text-[10px] tracking-widest text-[#edbf7a] whitespace-nowrap px-1 pb-1 border-b border-[#3a3a3d]">
          ASSISTANTS IA
        </span>
        <button type="button" role="menuitem" class="vz-key h-[28px] px-2 text-left"
          data-testid="workshop-assistant-amorcer"
          onclick={() => { assistants = false; amorcer(); }}>
          <span class="material-symbols-outlined text-[14px] text-[#edbf7a]" aria-hidden="true">auto_fix_high</span>
          <span class="font-mono text-[10px] text-[#e8e0d2] whitespace-nowrap">AMORCER UN MONTAGE</span>
        </button>
        <button type="button" role="menuitem" class="vz-key h-[28px] px-2 text-left"
          data-testid="workshop-assistant-stems-a"
          onclick={() => { assistants = false; void mixerStore.extractDeckStems('A'); }}>
          <span class="material-symbols-outlined text-[14px] text-[#edbf7a]" aria-hidden="true">content_cut</span>
          <span class="font-mono text-[10px] text-[#e8e0d2] whitespace-nowrap">EXTRAIRE LES STEMS — PLATINE A</span>
        </button>
        <button type="button" role="menuitem" class="vz-key h-[28px] px-2 text-left"
          data-testid="workshop-assistant-stems-b"
          onclick={() => { assistants = false; void mixerStore.extractDeckStems('B'); }}>
          <span class="material-symbols-outlined text-[14px] text-[#edbf7a]" aria-hidden="true">content_cut</span>
          <span class="font-mono text-[10px] text-[#e8e0d2] whitespace-nowrap">EXTRAIRE LES STEMS — PLATINE B</span>
        </button>
        <button type="button" role="menuitem" class="vz-key h-[28px] px-2 text-left"
          data-testid="workshop-assistant-precision"
          onclick={() => { assistants = false; precision = true; }}>
          <span class="material-symbols-outlined text-[14px] text-[#edbf7a]" aria-hidden="true">tune</span>
          <span class="font-mono text-[10px] text-[#e8e0d2] whitespace-nowrap">CONSEILS DE MIXAGE (PRÉCISION)</span>
        </button>
      </div>
    {/if}
    <!-- ─── BARRE 2 — OUTILS EXCLUSIFS, AIMANT, NAVIGATION ───────────────────────────────────── -->
    <div class="flex items-center gap-1.5 px-3 h-[32px] shrink-0 border-b border-[#3a3a3d] bg-[#1b1b1e] min-w-0 overflow-hidden"
      data-testid="workshop-tools">
      {#each OUTILS as o (o.id)}
        <VzKey size="sm" cap="dark" icon={o.icon} pressed={outil === o.id} testid={`workshop-tool-${o.id}`}
          ariaLabel={`Outil ${o.label} (touche ${o.touche})`}
          title={`${o.label.toUpperCase()} — outil exclusif (touche ${o.touche})`}
          onclick={() => (outil = o.id)}></VzKey>
      {/each}
      <span class="mx-1 h-4 w-px bg-[#4f4539]/60 shrink-0"></span>
      <span class="font-mono text-[10px] tracking-widest text-[#9b8f80] whitespace-nowrap shrink-0">AIMANT</span>
      {#each AIMANTS as a (a)}
        <VzKey size="sm" cap="dark" pressed={aimant === a} testid={`workshop-magnet-${a.replace(/[^A-Za-z0-9]/g, '')}`}
          ariaLabel={`Aimant ${a}`} title={`AIMANT ${a} — aimantation du glisser-déposer`}
          onclick={() => (aimant = a)}>{a}</VzKey>
      {/each}
      <span class="mx-1 h-4 w-px bg-[#4f4539]/60 shrink-0"></span>
      <!-- ALC-491 : barre panoramique — la fenêtre visible de l'axe, bornée à la portée -->
      <!-- ALC-516 : la barre supérieure UNIQUE porte l'inspection détaillée du clip sous le curseur. -->
      <span class="flex-1 min-w-0 font-mono text-[10px] tabular-nums text-[#b9a68c] whitespace-nowrap truncate"
        data-testid="workshop-inspect" role="status" aria-live="polite"
        title={inspection}>{inspection}</span>
      <div class="flex items-center gap-1 shrink-0" data-testid="workshop-pan">
        <VzKey size="sm" cap="dark" icon="chevron_left" testid="workshop-pan-left"
          ariaLabel="Reculer d’une fenêtre" title="PANORAMIQUE — reculer d’une demi-fenêtre"
          onclick={() => cadrer(-Math.max(1, Math.round(fenetre / 2)), 0)}></VzKey>
        <span class="font-mono text-[10px] tabular-nums text-[#9b8f80] whitespace-nowrap" data-testid="workshop-window">
          M{String(debut).padStart(2, '0')}–M{String(Math.min(portee, debut + fenetre - 1)).padStart(2, '0')}
        </span>
        <VzKey size="sm" cap="dark" icon="chevron_right" testid="workshop-pan-right"
          ariaLabel="Avancer d’une fenêtre" title="PANORAMIQUE — avancer d’une demi-fenêtre"
          onclick={() => cadrer(Math.max(1, Math.round(fenetre / 2)), 0)}></VzKey>
        <VzKey size="sm" cap="dark" icon="zoom_out" testid="workshop-zoom-out"
          ariaLabel="Dézoomer" title="ZOOM − — élargir la fenêtre visible"
          onclick={() => cadrer(0, Math.round(fenetre / 2))}></VzKey>
        <VzKey size="sm" cap="dark" icon="zoom_in" testid="workshop-zoom-in"
          ariaLabel="Zoomer" title="ZOOM + — resserrer la fenêtre visible"
          onclick={() => cadrer(0, -Math.round(fenetre / 2))}></VzKey>
        <VzKey size="sm" cap="dark" icon="fit_screen" testid="workshop-zoom-all"
          ariaLabel="Voir tout le montage" title="TOUT — cadrer la fenêtre sur la portée entière du montage"
          onclick={() => { debut = 1; fenetre = Math.max(4, portee); }}></VzKey>
      </div>
      <span class="flex-1 min-w-[6px]"></span>
      <span class="font-mono text-[10px] tabular-nums text-[#9b8f80] whitespace-nowrap shrink-0" data-testid="workshop-bars">
        {clips.length} clips · {portee} mesures
      </span>
      <!-- ALC-492 : le tiroir PRÉCISION, fermé par défaut. -->
      <span class="shrink-0">
        <VzKey size="sm" cap="dark" icon="tune" pressed={precision} testid="workshop-precision"
          ariaLabel="Ouvrir ou fermer le tiroir PRÉCISION"
          title="PRÉCISION — conseils de mixage justifiés, état du cache et des moteurs stems, pré-écoute de raccord"
          onclick={() => (precision = !precision)}></VzKey>
      </span>
    </div>

    <!-- ─── CORPS — LES BANDES DE MONTAGE ────────────────────────────────────────────────────── -->
    <div class="flex-1 min-h-0 overflow-hidden p-3 flex flex-col gap-2" data-testid="workshop-body"
      onwheel={molette}>
      {#if clips.length}
        {#each ['A', 'B'] as const as d (d)}
          <section class="min-h-0 flex-1 flex flex-col gap-1" data-testid={`workshop-lane-${d}`}>
            <div class="flex items-center gap-2 shrink-0">
              <span class="font-mono text-[11px] font-bold tracking-widest whitespace-nowrap"
                style="color:{d === 'A' ? '#10b981' : '#00A3FF'}">PLATINE {d}</span>
              <span class="flex-1"></span>
              <span class="font-mono text-[10px] tabular-nums text-[#9b8f80] whitespace-nowrap">
                {clips.filter((c) => c.deck === d).length} clips
              </span>
            </div>
            <!-- ALC-492 : UNE BANDE PAR REGISTRE (VOIX / BATT / BASSE / AUTRE), sur la MÊME fenêtre
                 que les cases. Les chemins viennent de `DeckState.stems` (déjà exposé), l'enveloppe du
                 cache partagé ; chaque registre porte son propre repli explicite. -->
            <!-- ALC-498 — quand la platine n'a AUCUN stem, quatre bandes `.eflat` sans un mot se lisent
                 comme une panne. On le dit, et on propose l'action — explicite, jamais automatique. -->
            {#if etatStemsDe(deckDe(d)) === 'absent' || etatStemsDe(deckDe(d)) === 'erreur'}
              <div class="flex items-center gap-2 shrink-0 min-w-0" data-testid={`workshop-stems-absent-${d}`}>
                <span class="font-mono text-[9px] text-[#b9a68c] whitespace-nowrap truncate min-w-0"
                  title="Aucun stem n’est séparé pour cette platine : elle joue le fichier entier, et les quatre bandes montrent le repli .eflat.">
                  {etatStemsDe(deckDe(d)) === 'erreur'
                    ? 'séparation en échec — repli .eflat assumé'
                    : 'stems absents — la platine joue le fichier entier · repli .eflat'}
                </span>
                {#if (d === 'A' ? mixerStore.deckA : mixerStore.deckB).stemsStatus === 'separating'}
                  <span class="font-mono text-[9px] tabular-nums text-[#edbf7a] whitespace-nowrap shrink-0"
                    data-testid={`workshop-stems-progress-${d}`}>
                    séparation {(d === 'A' ? mixerStore.deckA : mixerStore.deckB).stemsProgress} %
                  </span>
                {:else}
                  <span class="shrink-0">
                    <!-- ALC-499 : l'icône seule ne disait pas ce qu'elle faisait — le libellé court est là,
                         l'action reste explicite (aucun déclenchement automatique, ni montage ni effet). -->
                    <VzKey size="sm" cap="dark" icon="content_cut" testid={`workshop-stems-extract-${d}`}
                      ariaLabel={`Extraire les stems de la platine ${d}`}
                      title={`EXTRAIRE STEMS — lancer la séparation 4 stems de la platine ${d} (action explicite ; progression en direct)`}
                      onclick={() => void mixerStore.extractDeckStems(d)}>EXTRAIRE STEMS</VzKey>
                  </span>
                {/if}
              </div>
            {/if}
            {#if registresManquants(d).length}
              <span class="font-mono text-[9px] text-[#b9a68c] whitespace-nowrap truncate shrink-0"
                data-testid={`workshop-wave-missing-${d}`}
                title="Ces registres n’ont pas de chemin : leur bande montre le repli .eflat, pas une mesure.">
                registres absents : {registresManquants(d).join(' · ')} — repli .eflat
              </span>
            {/if}
            {#if etatStemsDe(deckDe(d)) === 'en_cours'}
              <span class="font-mono text-[9px] text-[#edbf7a] whitespace-nowrap truncate shrink-0"
                data-testid={`workshop-stems-pending-${d}`}
                title="La séparation est en cours : le repli .eflat n’aurait aucun sens tant qu’elle tourne.">
                séparation en cours — les bandes s’afficheront dès qu’elle sera prête
              </span>
            {/if}
            {#if etatStemsDe(deckDe(d)) === 'absent' || etatStemsDe(deckDe(d)) === 'erreur'}
              <!-- ALC-499 — une seule bande, celle du FICHIER ENTIER, au lieu de quatre lignes plates. -->
              <div class="flex items-center gap-1.5 min-w-0 shrink-0" data-testid={`workshop-waves-full-${d}`}>
                <span class="material-symbols-outlined text-[11px] shrink-0" style="color:{d === 'A' ? '#10b981' : '#00A3FF'}"
                  aria-hidden="true">graphic_eq</span>
                <span class="font-mono text-[9px] text-[#b9a68c] whitespace-nowrap w-[118px] shrink-0"
                  title="Stems non extraits : la bande montre le fichier entier tel qu’il est chargé (peaks du morceau), pas une séparation.">
                  FICHIER ENTIER (stems non extraits)
                </span>
                <div class="flex-1 min-w-0 flex items-end gap-[1px] h-[22px]" data-testid={`workshop-wave-full-${d}`}>
                  {#if peaksEntier(d).length}
                    {#each peaksEntier(d) as h, i (i)}
                      <span class="flex-1 rounded-[1px]" style="height:{h}%;background:{d === 'A' ? '#10b98188' : '#00A3FF88'}"></span>
                    {/each}
                  {:else}
                    <span class="font-mono text-[9px] text-[#6b6152] whitespace-nowrap">peaks indisponibles — aucun affichage inventé</span>
                  {/if}
                </div>
              </div>
            {:else}
            <div class="flex-1 min-h-0 grid grid-rows-4 gap-[2px]" data-testid={`workshop-waves-${d}`}>
              {#each REGISTRES as r (r.key)}
                <div class="flex items-center gap-1.5 min-w-0 min-h-0">
                  <span class="material-symbols-outlined text-[11px] shrink-0" style="color:{d === 'A' ? '#10b981' : '#00A3FF'}"
                    aria-hidden="true">{r.icon}</span>
                  <span class="font-mono text-[9px] text-[#9b8f80] whitespace-nowrap w-[38px] shrink-0">{r.label}</span>
                  <div class="flex-1 min-w-0 h-full min-h-0">
                    <WaveCanvas
                      path={cheminStem(d, r.key)}
                      from={Math.max(0, (debut - 1) / Math.max(1, portee))}
                      to={Math.min(1, (debut - 1 + fenetre) / Math.max(1, portee))}
                      accent={d === 'A' ? '#10b981' : '#00A3FF'}
                      cible={CIBLES_REGISTRE[r.key]}
                      fill
                      testid={`workshop-wave-${d}-${r.key}`}
                      label={`Forme d’onde ${r.label} de la platine ${d}`}
                    />
                  </div>
                </div>
              {/each}
            </div>
            {/if}
            <!-- ALC-499 étape 2 — CHRONOLOGIE EN PHRASES.
                 Une rangée de cases collées sans repère se lit comme du bruit. Ici : un repère de mesure
                 tous les 4 (M1, M5, M9…, tabular-nums), une PHRASE par groupe de 4 mesures avec une
                 respiration nette entre phrases, et une infobulle qui dit la mesure ET son état.
                 Un clip MUET reste hachuré, pas effacé. -->
            <div class="flex flex-col gap-1 shrink-0 min-w-0" data-testid={`workshop-timeline-${d}`}>
              <div class="flex items-start gap-1 min-w-0" data-testid={`workshop-phrases-${d}`}>
                {#each phrasesDeMesures(debut, fenetre, portee) as ph (ph.start)}
                  {@const st = etatPhrase(clips, d, ph.bars)}
                {@const repere = ph.bars.find((b) => (b - 1) % 8 === 0)}
                  <div class="flex flex-col gap-[2px]" style="flex:{ph.bars.length} 1 0;min-width:{ph.bars.length * 18}px">
                    <!-- ALC-516 : PLUS AUCUN TEXTE DANS LES SEGMENTS. Le repère de mesure reste (il sert
                         à se situer), l'inspection du clip — rôle, plage, durée, état — vit dans la barre
                         supérieure unique de l'atelier, qui ne peut pas être tronquée par une case de 18 px. -->
                    <!-- ALC-517 : repères ESPACÉS — un M toutes les 8 mesures (M1, M9, M17, M25…). Un
                         repère par phrase donnait un chapelet de libellés sous la rangée. -->
                    {#if repere !== undefined}
                      <span class="font-mono text-[8px] tabular-nums text-[#9b8f80] whitespace-nowrap leading-none"
                        data-testid={`workshop-ruler-${d}-${ph.start}`}>M{repere}</span>
                    {:else}
                      <span class="h-[9px]" aria-hidden="true"></span>
                    {/if}
                    <div class="flex gap-0">
                      {#each ph.bars as bar (bar)}
                        <button
                          type="button"
                          class="relative h-[26px] flex-1 min-w-0 border-0 bg-transparent flex items-center justify-center"
                          data-testid={`workshop-cell-${d}-${bar}`}
                          onmouseenter={() => (survol = { deck: d, bar })}
                          onmouseleave={() => (survol = null)}
                          aria-label={clipDe(d, bar) ? `${clipDe(d, bar)?.label} mesure ${bar}${clipDe(d, bar)?.muted ? ' — muet' : ''}` : `mesure ${bar} — silence`}
                          style="outline:{selection === clipDe(d, bar)?.id ? '2px solid #edbf7a' : 'none'}; outline-offset:{selection === clipDe(d, bar)?.id ? '-1px' : '0'}"
                          onclick={(e) => (e.altKey ? glisserSource(bar) : clicBande(d, bar))}
                        >
                          <!-- ALC-516 : le segment porte la matière ; la case n'est que son cadre.
                               actif = pleine hauteur · muet = 40 % atténué · fondu = triangles dorés. -->
                          <!-- ALC-518 : la case ne dessine plus de ruban. Elle contient une RÈGLE neutre,
                               sur laquelle seuls les bornes de coupe, l'état muet et les fondus apparaissent. -->
                          <span class="relative flex h-[14px] w-full items-center" data-regle="neutre">
                            <span class="absolute inset-x-0 h-[2px]" style="background:#4f4539"></span>
                            {#if clipDe(d, bar)?.muted}
                              <span class="absolute inset-x-0" data-segment="muet"
                                style="height:{hauteurCase(clipDe(d, bar))}; background-color:{couleurCase(d, clipDe(d, bar))}; opacity:{opaciteCase(clipDe(d, bar))}"></span>
                            {/if}
                            {#if clipDe(d, bar) && (clipDe(d, bar)!.fadeInMs || clipDe(d, bar)!.fadeOutMs)}
                              <span class="absolute inset-0" data-segment="fondu"
                                style="background-image:{fondCase(d, clipDe(d, bar))}"></span>
                            {/if}
                            {#if borneDe(d, bar) === 'debut' || borneDe(d, bar) === 'deux'}
                              <span class="absolute top-0 bottom-0 left-0 w-[2px]" data-borne="debut"
                                style="background:#edbf7a"></span>
                            {/if}
                            {#if borneDe(d, bar) === 'fin' || borneDe(d, bar) === 'deux'}
                              <span class="absolute top-0 bottom-0 right-0 w-[2px]" data-borne="fin"
                                style="background:#edbf7a"></span>
                            {/if}
                          </span>
                        </button>
                      {/each}
                    </div>
                    <!-- ALC-504 — la phrase porte son ÉTAT : un segment sobre, pas un chapelet de cases
                         identiques. actif = couleur du canal · muet = hachures · vide = filet sombre ·
                         une encoche dorée signale une COUPE (borne de clip à l'intérieur). -->
                    <span
                      class="h-[2px] rounded-full"
                      data-testid={`workshop-phrase-state-${d}-${ph.start}`}
                      data-etat={st.etat}
                      title={`M${ph.start}–M${ph.bars[ph.bars.length - 1]} · ${st.etat}${st.coupe ? ' · coupe' : ''}`}
                      style={st.etat === 'actif'
                        ? `background:${d === 'A' ? '#10b981' : '#00A3FF'}`
                        : st.etat === 'muet'
                          ? 'background:#6b6152;opacity:0.5'
                          : 'background:#2a241d'}
                    ></span>
                    {#if st.coupe}
                      <span class="h-[2px] w-[10px] rounded-full self-start" style="background:#edbf7a"
                        data-testid={`workshop-phrase-cut-${d}-${ph.start}`}
                        title={`Coupe dans M${ph.start}–M${ph.bars[ph.bars.length - 1]}`}></span>
                    {/if}
                  </div>
                {/each}
              </div>
            </div>
            <!-- Poignées de rognage du clip sélectionné : la loi borne, pas la souris. -->
            {#if selection && clips.find((c) => c.id === selection)?.deck === d}
              {@const sel = clips.find((c) => c.id === selection)}
              {#if sel}
                <div class="flex items-center gap-2 shrink-0">
                  <VzKey size="sm" cap="dark" icon="first_page" testid={`workshop-trim-start-${d}`}
                    ariaLabel="Rogner le début du clip sélectionné" title="ROGNER LE DÉBUT — avancer la borne gauche"
                    onclick={() => rogner(sel.id, 'start', sel.targetStartBar + 1)}></VzKey>
                  <VzKey size="sm" cap="dark" icon="last_page" testid={`workshop-trim-end-${d}`}
                    ariaLabel="Rogner la fin du clip sélectionné" title="ROGNER LA FIN — reculer la borne droite"
                    onclick={() => rogner(sel.id, 'end', sel.targetStartBar + sel.durationBars - 1)}></VzKey>
                  <!-- ALC-491 : fondus — pas de 10 ms, bornés par la loi (protection anti-clic). -->
                  <VzKey size="sm" cap="dark" icon="trending_up" testid={`workshop-fade-in-${d}`}
                    ariaLabel="Augmenter le fondu d’entrée" title="FONDU D’ENTRÉE + — 10 ms (borné à 250 ms)"
                    onclick={() => fonder('in', 10)}></VzKey>
                  <VzKey size="sm" cap="dark" icon="trending_down" testid={`workshop-fade-out-${d}`}
                    ariaLabel="Augmenter le fondu de sortie" title="FONDU DE SORTIE + — 10 ms (borné à 250 ms)"
                    onclick={() => fonder('out', 10)}></VzKey>
                  <span class="font-mono text-[10px] tabular-nums text-[#9b8f80] whitespace-nowrap">
                    {sel.label} · M{sel.targetStartBar} → M{sel.targetStartBar + sel.durationBars} · source M{sel.sourceStartBar} · fondu {sel.fadeInMs ?? 0}/{sel.fadeOutMs ?? 0} ms
                  </span>
                </div>
              {/if}
            {/if}
          </section>
        {/each}
      {:else}
        <div class="flex-1 flex flex-col items-center justify-center gap-3 text-center" data-testid="workshop-empty">
          <span class="material-symbols-outlined text-[28px] text-[#4f4539]" aria-hidden="true">graphic_eq</span>
          <p class="font-mono text-[11px] text-[#9b8f80] leading-relaxed max-w-[440px]">
            Aucun montage compilé. L’atelier s’ouvre quand même — la vue de lecture de Wave Studio
            reste vide tant qu’aucune partition n’est appliquée.
          </p>
          <!-- ALC-494 : l'amorçage est une ACTION, jamais un effet de bord de l'ouverture. -->
          <div class="flex items-center gap-2">
            <VzKey size="sm" cap="copper" icon="auto_fix_high" testid="workshop-seed"
              ariaLabel="Amorcer un montage A/B depuis les platines chargées"
              title="AMORCER UN MONTAGE — poser une trame A/B à partir des platines déjà chargées (un clip par registre, à la mesure 1). Rien n’est inventé : une platine vide ne produit aucun clip."
              onclick={amorcer}>AMORCER UN MONTAGE</VzKey>
          </div>
          <p class="font-mono text-[9px] text-[#6b6152] whitespace-nowrap" data-testid="workshop-seed-hint">
            {#if mixerStore.deckA.filePath || mixerStore.deckB.filePath}{(mixerStore.deckA.filePath ? 1 : 0) + (mixerStore.deckB.filePath ? 1 : 0)} platine(s) chargée(s) — la trame suivra leur durée réelle{:else}aucune platine chargée — chargez une piste d’abord{/if}
          </p>
        </div>
      {/if}
    </div>

    <!-- ─── TIROIR PRÉCISION — fermé par défaut, rien n'encombre le montage ──────────────────── -->
    {#if precision}
      <aside
        class="absolute top-[72px] right-0 bottom-[28px] w-[340px] z-10 flex flex-col border-l border-[#3a3a3d] bg-[#17120f] overflow-hidden"
        data-testid="workshop-precision-panel"
        aria-label="Tiroir PRÉCISION"
      >
        <div class="flex items-center gap-2 px-3 h-[26px] shrink-0 border-b border-[#3a3a3d]">
          <span class="material-symbols-outlined text-[13px] text-[#edbf7a] shrink-0" aria-hidden="true">tune</span>
          <span class="font-mono text-[11px] tracking-widest text-[#edbf7a] whitespace-nowrap">PRÉCISION</span>
          <span class="flex-1"></span>
          <span class="font-mono text-[10px] tabular-nums text-[#9b8f80] whitespace-nowrap" data-testid="workshop-advice-count">
            {conseils.length} conseil{conseils.length > 1 ? 's' : ''}
          </span>
        </div>

        <div class="flex-1 min-h-0 overflow-hidden p-2 flex flex-col gap-2">
          <!-- Les recommandations, ordonnées par priorité. Chacune dit POURQUOI, chiffres à l'appui. -->
          {#if conseils.length}
            <ul class="flex flex-col gap-1.5" data-testid="workshop-advice-list">
              {#each conseils as c (c.kind)}
                <li class="rounded border px-2 py-1.5 flex flex-col gap-0.5"
                  data-testid={`workshop-advice-${c.kind}`}
                  style="border-color:{c.priorite === 1 ? '#ffb4ab66' : c.priorite === 2 ? '#edbf7a66' : '#3a3a3d'}">
                  <span class="font-mono text-[11px] font-bold whitespace-nowrap"
                    style="color:{c.priorite === 1 ? '#ffb4ab' : c.priorite === 2 ? '#edbf7a' : '#9b8f80'}">
                    P{c.priorite} · {c.titre}
                  </span>
                  <span class="font-mono text-[10px] text-[#9b8f80] leading-relaxed">POURQUOI — {c.pourquoi}</span>
                  <span class="font-mono text-[10px] text-[#e8e0d2] leading-relaxed">ACTION — {c.action}</span>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="font-mono text-[10px] text-[#9b8f80] leading-relaxed" data-testid="workshop-advice-empty">
              Rien à signaler : aucun conflit vocal, aucune congestion médium mesurée, tempos et clés
              compatibles. Un panneau vide est une réponse honnête — on n’invente pas un conseil.
            </p>
          {/if}

          <!-- État du cache et des moteurs stems — aucune valeur inventée, aucune absence masquée. -->
          <div class="rounded border border-[#3a3a3d] px-2 py-1.5 flex flex-col gap-0.5" data-testid="workshop-engine-state">
            <span class="font-mono text-[11px] tracking-widest text-[#edbf7a] whitespace-nowrap">CACHE &amp; MOTEURS STEMS</span>
            {#each ['A', 'B'] as const as d (d)}
              {@const dk = d === 'A' ? mixerStore.deckA : mixerStore.deckB}
              <span class="font-mono text-[10px] tabular-nums text-[#9b8f80] whitespace-nowrap" data-testid={`workshop-engine-${d}`}>
                {d} · {dk.stemsStatus}
                {#if dk.stems}· modèle {dk.stems.modelVersion} · {Math.round(dk.stems.processingTimeMs)} ms{#if dk.stemsMeta} · voix {dk.stemsMeta.vocalActivityRatio.toFixed(2)} · médiums {dk.stemsMeta.midCongestionScore.toFixed(2)}{/if}{/if}
              </span>
            {/each}
            <span class="font-mono text-[10px] text-[#9b8f80] whitespace-nowrap">
              vitesse jouée · A ×{(mixerStore.getPlayer('A')?.rate ?? 1).toFixed(3)} · B ×{(mixerStore.getPlayer('B')?.rate ?? 1).toFixed(3)}
            </span>
            <!-- Aucun repli silencieux : la latence n'est pas exposée par le moteur, on le DIT. -->
            <span class="font-mono text-[10px] text-[#6b6152] whitespace-nowrap" data-testid="workshop-latency">
              latence audio — non exposée par le moteur (aucune valeur inventée)
            </span>
          </div>

          <!-- Pré-écoute de raccord : 2 s avant / 2 s après la borne du clip sélectionné. -->
          <div class="rounded border border-[#3a3a3d] px-2 py-1.5 flex flex-col gap-1" data-testid="workshop-prelisten">
            <span class="font-mono text-[11px] tracking-widest text-[#edbf7a] whitespace-nowrap">PRÉ-ÉCOUTE DE RACCORD</span>
            {#if preEcoute}
              <span class="font-mono text-[10px] tabular-nums text-[#9b8f80] whitespace-nowrap">
                {preEcoute.from.toFixed(2)} s → {preEcoute.to.toFixed(2)} s ({preEcoute.duree.toFixed(2)} s)
              </span>
            {:else}
              <span class="font-mono text-[10px] text-[#9b8f80] whitespace-nowrap">Sélectionnez un clip pour cadrer la pré-écoute.</span>
            {/if}
            <span class="font-mono text-[10px] text-[#6b6152] whitespace-nowrap">
              Lecture de la fenêtre : à câbler sur le moteur (lot suivant).
            </span>
          </div>
        </div>
      </aside>
    {/if}

    <!-- ─── PIED — RAPPEL DES GESTES ─────────────────────────────────────────────────────────── -->
    <footer class="flex items-center gap-3 px-3 h-[28px] shrink-0 border-t border-[#3a3a3d] bg-[#17120f] min-w-0 overflow-hidden">
      <span class="font-mono text-[10px] text-[#9b8f80] whitespace-nowrap">1-4 outils</span>
      <span class="font-mono text-[10px] text-[#9b8f80] whitespace-nowrap">Ctrl+Z annuler</span>
      <span class="font-mono text-[10px] text-[#9b8f80] whitespace-nowrap">Ctrl+D cloner</span>
      <span class="font-mono text-[10px] text-[#9b8f80] whitespace-nowrap">ÉCHAP fermer</span>
      <span class="flex-1"></span>
      <span class="font-mono text-[10px] text-[#9b8f80] whitespace-nowrap truncate" data-testid="workshop-tool-label">
        OUTIL : {OUTILS.find((o) => o.id === outil)?.label.toUpperCase()} · AIMANT {aimant} · {pas} pas{survol ? ` · SURVOL M${survol.bar} (${survol.deck})` : ''}{selection ? ' · SÉLECTION' : ''}
      </span>
    </footer>
  </div>
{/if}
