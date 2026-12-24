<script lang="ts">
  import { mixerStore } from '$lib/stores/mixer.svelte';
  // ALC-354 : libellés FR centralisés (bloc AUTO-MIX nommé, durées explicites, STOP honnête).
  import { UI_LABELS } from '$lib/utils/uiLabels';
  import { onMount } from 'svelte';
  import BeatgridView from './BeatgridView.svelte';
  import WaveStudio from './WaveStudio.svelte'; // ALC-480 : vue de lecture à trois colonnes
  import BarrelOrganView from './BarrelOrganView.svelte'; // ALC-351 : 03 • ORGUE (Orgue de Barbarie)
  import LibraryView from './LibraryView.svelte';
  import StemsMixerView from './StemsMixerView.svelte'; // ALC-187-3 : console centrale STEMS IA
  import MashupGuideView from './MashupGuideView.svelte'; // ALC-191-3 : guide mashup pas à pas
  import HorologicalDrawer from './HorologicalDrawer.svelte'; // ALC-186-3
  import FxRackView from './FxRackView.svelte'; // ALC-205-3 : coquille RACK FX
  import LiveMixView from './LiveMixView.svelte'; // ALC-205-3 : coquille MIX LIVE
  import HorologicalBarrelNav from './HorologicalBarrelNav.svelte'; // ALC-205-2
  import VzTip from './VzTip.svelte'; // ALC-255 WP15
  // ALC-355 : bandeau inférieur (DECK A · BALANCE · DECK B) — composant rendu par CETTE console.
  import CrossfaderBar from './CrossfaderBar.svelte';
  import { fly } from 'svelte/transition'; // ALC-209-1 : transition horizontale pure (zéro débordement vertical)
  import { cubicOut } from 'svelte/easing';
import { searchDeezer, type DeezerTrack } from '$lib/ipc/meta';
import { libraryIpc, type LibraryTrack } from '$lib/ipc/client';
import { findLocalBridgeTracks, type LocalBridgeResult } from '$lib/utils/mashupMatcher';
import { parseCamelot, relationFrom, affinityFrom, verdictFrom, intervalFrom, pivotFrom } from '$lib/audio/harmony';

  let oracleDrawerOpen = $state(false); // ALC-186-3 : tiroir Oracle Acoustique escamotable (fermé par défaut)
  // ALC-255 WP12 : aperçu (peek) auto de l'Oracle quand écart harmonique important OU pistes ponts.
  let oraclePeek = $state(false);

  const formattedDelta = $derived(
    mixerStore.bpmDelta > 0
      ? `+${mixerStore.bpmDelta.toFixed(2)} BPM`
      : `${mixerStore.bpmDelta.toFixed(2)} BPM`
  );

  // ALC-104-3 : pitch exact (Δ %) à appliquer sur Deck B pour atteindre le BPM effectif de A.
  const recommendedPitchForB = $derived(
    Number((((mixerStore.effectiveBpmA / (mixerStore.effectiveBpmB || 1)) - 1) * 100).toFixed(1))
  );

  const camelotAngle = (key: string): number => {
    const n = Number.parseInt(key, 10);
    if (!Number.isFinite(n) || n < 1 || n > 12) return 120;
    return (n % 12) * 30; // 0° = haut, sens horaire (12B -> 0, 1B -> 30, … 8B -> 240)
  };

  // Angles des aiguilles Camelot (points vers les tonalités actives)
  const angleA = $derived(camelotAngle(mixerStore.deckA.camelotKey));
  const angleB = $derived(camelotAngle(mixerStore.deckB.camelotKey));

  // ALC-124 : balayage de l'aiguille (rotation d'un tour complet) pendant l'analyse du canal.
  const sweepA = $derived(mixerStore.deckA.isAnalyzing ? angleA + 360 : angleA);
  const sweepB = $derived(mixerStore.deckB.isAnalyzing ? angleB + 360 : angleB);

  const ptOnCircle = (deg: number, r: number) => {
    const rad = (deg * Math.PI) / 180;
    return { x: 250 + r * Math.sin(rad), y: 250 - r * Math.cos(rad) };
  };

  // Position des « Active Nodes » (ALC-121-1) : rayon dans la bande vide entre l'anneau interne
  // (mineur, r≈136) et externe (majeur, r≈213) → ne masque plus les libellés 1A..12B.
  const ACTIVE_NODE_RADIUS = 178;
  const nodeA = $derived((() => {
    const p = ptOnCircle(angleA, ACTIVE_NODE_RADIUS);
    return { x: p.x.toFixed(1), y: p.y.toFixed(1) };
  })());
  const nodeB = $derived((() => {
    const p = ptOnCircle(angleB, ACTIVE_NODE_RADIUS);
    return { x: p.x.toFixed(1), y: p.y.toFixed(1) };
  })());

  // Clés actives normalisées — neutralisées tant que la platine est vide (ALC-128-4).
  const deckAKey = $derived(mixerStore.deckA.filePath ? (mixerStore.deckA.camelotKey || '').trim().toUpperCase() : '');
  const deckBKey = $derived(mixerStore.deckB.filePath ? (mixerStore.deckB.camelotKey || '').trim().toUpperCase() : '');
  // ALC-128-5/6 : les deux platines chargées (moyeu, Affinité/Modulation, Oracle).
  const bothLoaded = $derived(!!mixerStore.deckA.filePath && !!mixerStore.deckB.filePath);
  const loadedCount = $derived((mixerStore.deckA.filePath ? 1 : 0) + (mixerStore.deckB.filePath ? 1 : 0));

  // ALC-131 / ALC-143 : logique harmonique Camelot partagée (harmony.ts, source unique).
  const keyA = $derived(mixerStore.deckA.filePath ? parseCamelot(mixerStore.deckA.camelotKey) : null);
  const keyB = $derived(mixerStore.deckB.filePath ? parseCamelot(mixerStore.deckB.camelotKey) : null);
  const harmony = $derived.by(() => relationFrom(keyA, keyB));
  const affinity = $derived.by(() => affinityFrom(harmony));
  const verdict = $derived.by(() => verdictFrom(harmony));
  const interval = $derived.by(() => intervalFrom(harmony));

  // ALC-104-3 : différentiel d'énergie (LUFS) dynamique, calculé sur la variation de tempo réelle
  // entre les deux pistes + la tension harmonique (ring). Plus aucun « +1.8 LUFS » codé en dur.
  const lufsDelta = $derived.by(() => {
    if (!bothLoaded || !harmony) return 0;
    const bpmA = mixerStore.effectiveBpmA;
    const bpmB = mixerStore.effectiveBpmB;
    const maxBpm = Math.max(bpmA, bpmB, 1);
    const tempo = Math.abs(bpmA - bpmB) / maxBpm; // 0..1
    const tension = harmony.ring >= 2 ? 0.6 : 0;
    const v = 1.8 * (1 + tempo * 3) + tension; // base pilotée par l'écart réel
    const signed = (bpmA >= bpmB ? 1 : -1) * Math.min(4, Math.max(0.4, v));
    return Number(signed.toFixed(1));
  });

  // ALC-132-1 : jauge 14 segments — Affinité Harmonique (cuivre → émeraude).
  const affinitySegments = $derived.by(() => {
    const lit = bothLoaded ? Math.round((affinity / 100) * 14) : 0;
    return Array.from({ length: 14 }, (_, i) => {
      const on = i < lit;
      const t = lit > 1 ? i / (lit - 1) : 0; // progression cuivre (184,115,51) → émeraude (16,185,129)
      const r = Math.round(184 + (16 - 184) * t);
      const g = Math.round(115 + (185 - 115) * t);
      const b = Math.round(51 + (129 - 51) * t);
      return { on, color: `rgb(${r},${g},${b})` };
    });
  });

  // ALC-132-1 / ALC-255 WP18 : jauge bipolaire centrée — Modulation Énergétique (lufsDelta ∈ [-4,4]).
  const lufsSeg = $derived.by(() => {
    const n = bothLoaded ? Math.max(-1, Math.min(1, lufsDelta / 4)) : 0;
    const litMag = Math.round(Math.abs(n) * 7);
    // ALC-255 WP18 : segments allumés en LAITON (jaune #edbf7a) — plus jamais le bleu du Canal B
    // pour la descente ; le repère zéro (index 7) garde une teinte distincte (ambre translucide).
    const color = '#edbf7a';
    return Array.from({ length: 14 }, (_, i) => {
      if (i === 7) return { on: false, center: true, color: 'rgba(191,163,117,0.55)' };
      let on = false;
      if (n >= 0) on = i >= 8 && i - 7 <= litMag;
      else on = i <= 6 && 7 - i <= litMag;
      return { on, center: false, color };
    });
  });

  // ALC-104-3 : Conseil 1 — cadence rythmique 100 % dynamique selon le Δ BPM réel.
  const cadenceAdvice = $derived.by(() => {
    if (!bothLoaded) return '';
    if (mixerStore.oracleApplyState.applied) {
      // ALC-222 : conseil Oracle affiche la cadence effectivement synchronisée après APPLIQUER.
      return `Cadence synchronisée à ${mixerStore.effectiveBpmA.toFixed(1)} BPM (Pitch B appliqué)`;
    }
    const bpmA = mixerStore.effectiveBpmA;
    const bpmB = mixerStore.effectiveBpmB;
    const gapAbs = Math.abs(mixerStore.bpmDelta);
    if (gapAbs < 0.5) return `Tempos déjà alignés (${bpmA.toFixed(1)} BPM) — transition rythmique directe prête.`;
    if (gapAbs / (bpmB || 1) > 0.15) return `Écart de tempo important (${formattedDelta}) — privilégiez une transition par coupure (Cut / Echo Out) plutôt qu'un calage au tempo.`;
    const pitch = recommendedPitchForB;
    return `Ajuster la Platine B ${pitch >= 0 ? 'de +' + pitch : 'de ' + pitch}% pour atteindre ${bpmA.toFixed(1)} BPM et sceller la synchronicité métrique.`;
  });

  // ALC-104-3 : Conseil 2 — stratégie harmonique / fréquentielle selon la relation Camelot réelle.
  const frequencyAdvice = $derived.by(() => {
    const h = harmony;
    if (!h || !bothLoaded) return '';
    return (h.rel || h.ring <= 1)
      ? 'Chevauchement mélodique long de 16 mesures — échangez les basses EQ (HPF/LPF) entre la Platine A et la Platine B.'
      : 'Transition courte sur break percussif — mixez plein niveau sans superposition harmonique (clés dissonantes).';
  });

  // ALC-135-1 / ALC-143 : conflit harmonique (Roue ≥ 3 quintes) + clé pivot à mi-chemin (harmony.ts).
  const pivotInfo = $derived.by(() =>
    pivotFrom(
      keyA,
      keyB,
      harmony,
      bothLoaded,
      mixerStore.effectiveBpmA,
      mixerStore.effectiveBpmB,
      (mixerStore.deckA.artist || mixerStore.deckA.genre || mixerStore.deckB.artist || 'harmonic').trim()
    )
  );

  // ALC-135-2 : recherche Deezer des pistes ponts quand un conflit est détecté.
  let bridgeTracks = $state<DeezerTrack[]>([]);
  let bridgeLoading = $state(false);
  let activePreview = $state<string | null>(null);
  let previewAudio: HTMLAudioElement | null = null;
  // ALC-170-2 : Pistes Ponts locales depuis la Librairie SQLite locale (library.db).
  let localTracks = $state<LibraryTrack[]>([]);
  let localDuos = $state<Set<string>>(new Set());
  let localLibLoaded = $state(false);

  $effect(() => {
    if (!bothLoaded || localLibLoaded) return;
    localLibLoaded = true;
    libraryIpc.listTracks().then((t) => (localTracks = t)).catch(() => {});
    libraryIpc
      .listDuos()
      .then((d) => {
        localDuos = new Set(
          d.map((x) => (x.trackAId < x.trackBId ? `${x.trackAId}|${x.trackBId}` : `${x.trackBId}|${x.trackAId}`))
        );
      })
      .catch(() => {});
  });

  const localBridges = $derived.by<LocalBridgeResult[]>(() => {
    if (!bothLoaded || !localTracks.length) return [];
    return findLocalBridgeTracks(
      { camelotKey: mixerStore.deckA.camelotKey, bpm: mixerStore.effectiveBpmA, filePath: mixerStore.deckA.filePath, title: mixerStore.deckA.trackTitle, artist: mixerStore.deckA.artist },
      { camelotKey: mixerStore.deckB.camelotKey, bpm: mixerStore.effectiveBpmB, filePath: mixerStore.deckB.filePath, title: mixerStore.deckB.trackTitle, artist: mixerStore.deckB.artist },
      localTracks,
      3,
      localDuos
    );
  });

  // ALC-255 WP12 : vérité — écart harmonique important (verdict rouge #ffb4ab = ring ≥ 3 hors relatif).
  const isEcartHarmonique = $derived(!!verdict && verdict.cls.includes('ffb4ab'));
  // Nombre de pistes ponts réellement disponibles (locale + Deezer), repli sur le badge existant « 3 PISTES ».
  const bridgeCount = $derived(localBridges.length || bridgeTracks.length || (pivotInfo ? 3 : 0));
  $effect(() => {
    // ALC-255 WP12 : bascule automatique en peek quand écart harmonique important OU ponts présents.
    if (isEcartHarmonique || bridgeCount > 0) {
      if (!oracleDrawerOpen) oraclePeek = true;
    } else {
      oraclePeek = false;
    }
  });

  function toggleLocalPreview(br: LocalBridgeResult) {
    // ALC-171 : pré-écoute locale via le pipeline unifié du store (read_audio_file_bytes → Blob URL).
    void mixerStore.toggleFilePreview(br.track.filePath || '', String(br.track.id ?? ''));
  }

  async function loadLocalBridge(br: LocalBridgeResult, side: 'A' | 'B') {
    const fp = br.track.filePath;
    mixerStore.stopFilePreview();
    if (!fp) return;
    await mixerStore.loadTrackFromPath(side, fp);
  }

  $effect(() => {
    const info = pivotInfo;
    if (!info) { bridgeTracks = []; bridgeLoading = false; return; }
    let cancelled = false;
    bridgeLoading = true;
    searchDeezer(info.query).then((tracks) => {
      if (cancelled) return;
      bridgeTracks = tracks;
      bridgeLoading = false;
    });
    return () => { cancelled = true; };
  });

  function toggleBridgePreview(url: string) {
    if (activePreview === url) {
      previewAudio?.pause();
      previewAudio = null;
      activePreview = null;
      return;
    }
    previewAudio?.pause();
    const a = new Audio(url);
    a.addEventListener('ended', () => { activePreview = null; });
    a.play().catch(() => {});
    previewAudio = a;
    activePreview = url;
  }

  // ALC-139-2 : stoppe la pré-écoute Deezer + vide les ponts au POWER OFF.
  function handleShutdown() {
    previewAudio?.pause();
    previewAudio = null;
    activePreview = null;
    bridgeTracks = [];
  }
  onMount(() => {
    window.addEventListener('alchemix:shutdown', handleShutdown);
    return () => window.removeEventListener('alchemix:shutdown', handleShutdown);
  });

  // ALC-138-2 / ALC-355 : Crossfader Master intégré dans la console centrale (sous l'Oracle).
  // Le rail vit désormais dans `CrossfaderBar` ; la console ne garde que la SEULE voie autorisée.
  function setCross(n: number) {
    // ALC-169 : toute intervention manuelle sur le crossfader interrompt l'AUTO-MIX.
    mixerStore.cancelAutoMix();
    mixerStore.setCrossfader(Math.max(0, Math.min(100, n))); // ALC-269 : intervention DJ → arrête l'orchestration
  }

  const routes = $derived.by(() => {
    if (!keyA) return [];
    const next = (keyA.num % 12) + 1;
    const prev = ((keyA.num + 10) % 12) + 1;
    const relMode = keyA.mode === 'A' ? 'B' : 'A';
    return [
      { label: 'DIRECTE', from: `${keyA.num}${keyA.mode}`, to: `${next}${keyA.mode}`, note: '+1 Quinte', cls: 'text-emerald-400' },
      { label: 'DESCENDANTE', from: `${keyA.num}${keyA.mode}`, to: `${prev}${keyA.mode}`, note: '-1 Quinte', cls: 'text-primary' },
      { label: 'RELATIF', from: `${keyA.num}${keyA.mode}`, to: `${keyA.num}${relMode}`, note: 'Majeur/Mineur', cls: 'text-secondary' },
    ];
  });

  // Coordonnées des 24 libellés (12 majeurs en anneau externe, 12 mineurs en anneau interne).
  const KEY_LABELS: { key: string; x: number; y: number; inner: boolean }[] = [
    { key: '12B', x: 250, y: 36, inner: false }, { key: '1B', x: 354, y: 64, inner: false },
    { key: '2B', x: 436, y: 146, inner: false }, { key: '3B', x: 464, y: 250, inner: false },
    { key: '4B', x: 410, y: 368, inner: false }, { key: '5B', x: 344, y: 440, inner: false },
    { key: '6B', x: 250, y: 468, inner: false }, { key: '7B', x: 156, y: 440, inner: false },
    { key: '8B', x: 90, y: 368, inner: false }, { key: '9B', x: 36, y: 250, inner: false },
    { key: '10B', x: 64, y: 146, inner: false }, { key: '11B', x: 146, y: 64, inner: false },
    { key: '12A', x: 250, y: 114, inner: true }, { key: '1A', x: 318, y: 132, inner: true },
    { key: '2A', x: 368, y: 182, inner: true }, { key: '3A', x: 386, y: 250, inner: true },
    { key: '4A', x: 368, y: 318, inner: true }, { key: '5A', x: 318, y: 368, inner: true },
    { key: '6A', x: 250, y: 386, inner: true }, { key: '7A', x: 182, y: 368, inner: true },
    { key: '8A', x: 132, y: 318, inner: true }, { key: '9A', x: 114, y: 250, inner: true },
    { key: '10A', x: 132, y: 182, inner: true }, { key: '11A', x: 182, y: 132, inner: true },
  ];

  // Stylage d'un libellé : surbrillance émeraude (Deck A) / bleu électrique (Deck B) si clé
  // active, sinon teinte neutre (ALC-121-2).
  const labelAttrs = (key: string, inner: boolean) => {
    if (key === deckAKey) {
      return { fill: '#10b981', size: 18, weight: 800, fam: 'Space Grotesk', halo: '#10b981' };
    }
    if (key === deckBKey) {
      return { fill: '#00A3FF', size: 18, weight: 800, fam: 'Space Grotesk', halo: '#00A3FF' };
    }
    return {
      fill: inner ? '#7a6e60' : '#9b8f80',
      size: inner ? 11 : 14,
      weight: inner ? 400 : 600,
      fam: inner ? 'JetBrains Mono' : 'Space Grotesk',
      halo: '',
    };
  };

  // Chemin de l'arc lumineux extérieur (rayon 246) empruntant le chemin le plus court (≤180°).
  const harmonyArcPath = $derived((() => {
    const r = 246;
    const diff = ((angleB - angleA + 540) % 360) - 180; // normalisé en [-180, 180)
    const a = ptOnCircle(angleA, r);
    const b = ptOnCircle(angleB, r);
    const sweep = diff >= 0 ? 1 : 0;
    return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} A ${r} ${r} 0 0 ${sweep} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  })());

  // Chemin de la particule animée (approximé par une quadratique le long de l'arc court)
  const harmonyMotionPath = $derived((() => {
    const r = 246;
    const diff = ((angleB - angleA + 540) % 360) - 180;
    const a = ptOnCircle(angleA, r);
    const b = ptOnCircle(angleB, r);
    const mid = ptOnCircle(angleA + diff / 2, r);
    return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${mid.x.toFixed(1)} ${mid.y.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
  })());

  // ALC-255 WP17 : point médian de l'arc A→B — pos de la plaque ébène d'intervalle.
  

  

  // ALC-262-1 : écart signé en quintes (sens horaire +N, antihoraire -N) — ex. 11B → 9B = -2.
  const signedQuintDelta = $derived(
    keyA && keyB ? ((((keyB.num - keyA.num + 6) % 12) + 12) % 12) - 6 : 0
  );
  // ALC-263-2 : singulier QUINTE si |delta| ≤ 1, sinon QUINTES (ex. -1 QUINTE, +1 QUINTE, +2 QUINTES).
  const qui = (n: number): string => `QUINT${Math.abs(n) <= 1 ? 'E' : 'ES'}`;
  const signedInterval = $derived(
    harmony
      ? harmony.rel
        ? 'RELATIF'
        : harmony.ring === 0
          ? 'MÊME CLÉ'
          : signedQuintDelta > 0
            ? `+${signedQuintDelta} ${qui(signedQuintDelta)}`
            : signedQuintDelta < 0
              ? `${signedQuintDelta} ${qui(signedQuintDelta)}`
              : `Δ = ${harmony.ring} ${qui(harmony.ring)}`
      : ''
  );
  // ALC-262-1 : bandeau supérieur cohérent avec le signe (plaque + moyeu + bandeau 100 % alignés).
  const bannerText = $derived(
    verdict && harmony && harmony.ring === 2 && !harmony.rel
      ? `TRANSITION ÉNERGÉTIQUE (${signedQuintDelta > 0 ? '+' : ''}${signedQuintDelta} QUINTES)`
      : verdict?.text ?? ''
  );
</script>

<div class="flex flex-col gap-space-xs h-full justify-between min-h-0 bg-surface-container-low p-space-sm rounded-xl shadow-[0_12px_32px_rgba(0,0,0,0.9)] relative overflow-hidden">
  <!-- ALC-205-2 : Barillet Horloger à 7 crans (remplace la barre plate Toggle Switch) -->
  <HorologicalBarrelNav />

  <!-- ALC-124 : bandeau central ambré pendant l'analyse d'un plat -->
  {#if mixerStore.anyAnalyzing}
    <div
      class="flex flex-col gap-1 px-space-sm py-space-xs rounded-lg border border-primary/60 bg-primary/10 text-primary shadow-[0_0_16px_rgba(237,191,122,0.25)]"
    >
      <div class="flex items-center justify-between gap-space-xs">
        <div class="flex items-center gap-space-sm">
          <span class="material-symbols-outlined text-[16px] animate-spin">radar</span>
          <span class="font-label-md text-[11px] font-bold uppercase tracking-wider animate-pulse">
            Analyse du Spectre &amp; de la Clé en cours…
          </span>
        </div>
        <span class="font-mono text-[11px] text-primary/80 font-bold">
          {mixerStore.deckA.isAnalyzing ? 'A' : ''}{mixerStore.deckA.isAnalyzing && mixerStore.deckB.isAnalyzing ? '+' : ''}{mixerStore.deckB.isAnalyzing ? 'B' : ''}
        </span>
      </div>
      <!-- fine barre lumineuse animée -->
      <div class="h-[2px] w-full rounded-full overflow-hidden bg-primary/30">
        <div class="h-full w-1/3 rounded-full bg-primary animate-pulse"></div>
      </div>
    </div>
  {/if}

  <!-- ALC-131/352 : bandeau d'état harmonique. Le VERDICT (dont l'alerte « ⚠ ÉCART HARMONIQUE
       IMPORTANT ») reste réservé à la vue 01 • CAMELOT : hors de la Roue, il n'apportait qu'un bruit
       visuel et consommait une bande de hauteur sur toutes les autres vues (dont l'Orgue). Le bandeau
       disparaît même entièrement quand il n'a plus rien à dire, pour libérer la hauteur verticale. -->
  {#if mixerStore.anyAnalyzing || loadedCount < 2 || (mixerStore.centerView === 'camelot' && verdict)}
    <div
      class="w-full py-space-sm px-space-md rounded-lg border border-primary/40 bg-primary/10 text-primary flex items-center justify-center gap-space-sm {mixerStore.anyAnalyzing ? 'animate-pulse' : ''}"
      data-testid="center-harmony-band"
    >
      {#if mixerStore.anyAnalyzing}
        <span class="material-symbols-outlined text-[18px] animate-spin">radar</span>
        <span class="font-headline-md text-[15px] uppercase font-bold tracking-wider">Analyse Spectrale &amp; Harmonique en cours…</span>
      {:else if loadedCount === 0}
        <span class="material-symbols-outlined text-[18px]">hourglass_empty</span>
        <span class="font-headline-md text-[15px] uppercase font-bold tracking-wider">En attente de chargement sur les platines A &amp; B</span>
      {:else if loadedCount === 1}
        <span class="font-headline-md text-[15px] uppercase font-bold tracking-wider">
          Piste analysée ({mixerStore.deckA.filePath ? mixerStore.deckA.camelotKey : mixerStore.deckB.camelotKey} • {(mixerStore.deckA.filePath ? mixerStore.effectiveBpmA : mixerStore.effectiveBpmB).toFixed(1)} BPM) — Charger le second canal
        </span>
      {:else if mixerStore.centerView === 'camelot'}
        <div class="flex items-center gap-space-sm min-w-0">
          {#if verdict}
            <span class="font-headline-md text-[15px] uppercase font-bold tracking-wider {verdict.cls}">
              {verdict.icon} {bannerText}
            </span>
          {/if}
        </div>
      {/if}
    </div>
  {/if}

  <!-- ALC-209-1 : scène centrale — chariot à ZÉRO débordement vertical. Les calques entrant/sortant
       sont en absolute inset-0 dans un overflow-hidden : ils glissent côte à côte horizontalement,
       jamais empilés verticalement, donc jamais sous le Crossfader Master. -->
  <div class="relative flex-1 min-h-0 w-full overflow-hidden">
    {#key mixerStore.centerView}
    <div class="absolute inset-0 flex flex-col min-h-0 overflow-hidden"
      in:fly={{ x: mixerStore.moduleStepDelta >= 0 ? 340 : -340, duration: 360, opacity: 0.15, easing: cubicOut }}
      out:fly={{ x: mixerStore.moduleStepDelta >= 0 ? -340 : 340, duration: 360, opacity: 0.15, easing: cubicOut }}>
  {#if mixerStore.centerView === 'library'}
  <div class="flex-1 min-h-0 w-full flex flex-col">
  <LibraryView />
  </div>
  {:else if mixerStore.centerView === 'organ'}
  <div class="flex-1 min-h-0 w-full flex flex-col overflow-hidden">
  <BarrelOrganView />
  </div>
  {:else if mixerStore.centerView === 'wave_studio'}
  <!-- ALC-493 : la cellule est positionnée et bornée — Wave Studio la remplit exactement
       (`absolute inset-0`), ce qui empêche le débordement qui rognait le pied MIXAGE. -->
  <div class="relative min-h-0 w-full h-full overflow-hidden">
  <WaveStudio />
  </div>
  {:else if mixerStore.centerView === 'beatgrid'}
  <div class="min-h-0 w-full">
  <BeatgridView />
  </div>
  {:else if mixerStore.centerView === 'stems'}
  <div class="min-h-0 w-full">
  <StemsMixerView />
  </div>
  {:else if mixerStore.centerView === 'fx_rack'}
  <div class="min-h-0 w-full">
  <FxRackView />
  </div>
  {:else if mixerStore.centerView === 'live_mix'}
  <div class="min-h-0 w-full">
  <LiveMixView />
  </div>
  {:else if mixerStore.centerView === 'guide'}
  <div class="min-h-0 w-full">
  <MashupGuideView />
  </div>
  {:else}
<div class="relative bg-surface-container-lowest rounded-xl p-space-md shadow-[inset_0_4px_20px_rgba(0,0,0,0.95)] flex flex-col items-center justify-center overflow-hidden min-h-[490px]">
  <!-- Astronomical Venetian Camelot Wheel: Expanded Diameter -->
    <div class="absolute inset-0 bg-[radial-gradient(ellipse_at_center,_var(--tw-gradient-stops))] from-primary/10 via-surface-container-lowest/80 to-surface-container-lowest pointer-events-none"></div>
<div class="relative w-full max-w-[520px] aspect-square flex items-center justify-center my-1"><svg class="w-full h-full transform -rotate-90 pointer-events-none" viewBox="0 0 500 500">
<defs>
  <filter id="glow-emerald-strong" x="-50%" y="-50%" width="200%" height="200%">
    <feGaussianBlur stdDeviation="5" result="blur"></feGaussianBlur>
    <feMerge>
      <feMergeNode in="blur"></feMergeNode>
      <feMergeNode in="blur"></feMergeNode>
      <feMergeNode in="SourceGraphic"></feMergeNode>
    </feMerge>
  </filter>
  <filter id="glow-blue-strong" x="-50%" y="-50%" width="200%" height="200%">
    <feGaussianBlur stdDeviation="5" result="blur"></feGaussianBlur>
    <feMerge>
      <feMergeNode in="blur"></feMergeNode>
      <feMergeNode in="blur"></feMergeNode>
      <feMergeNode in="SourceGraphic"></feMergeNode>
    </feMerge>
  </filter>
  <filter id="glow-gold" x="-50%" y="-50%" width="200%" height="200%">
    <feGaussianBlur stdDeviation="4" result="blur"></feGaussianBlur>
    <feMerge>
      <feMergeNode in="blur"></feMergeNode>
      <feMergeNode in="SourceGraphic"></feMergeNode>
    </feMerge>
  </filter>
  <linearGradient id="emerald-compass-grad" x1="0%" y1="100%" x2="0%" y2="0%">
    <stop offset="0%" stop-color="#064e3b"></stop>
    <stop offset="25%" stop-color="#059669"></stop>
    <stop offset="70%" stop-color="#10b981"></stop>
    <stop offset="100%" stop-color="#6ee7b7"></stop>
  </linearGradient>
  <linearGradient id="blue-compass-grad" x1="0%" y1="100%" x2="0%" y2="0%">
    <stop offset="0%" stop-color="#0c4a6e"></stop>
    <stop offset="25%" stop-color="#0284c7"></stop>
    <stop offset="70%" stop-color="#38bdf8"></stop>
    <stop offset="100%" stop-color="#bae6fd"></stop>
  </linearGradient>
</defs>

<!-- Concentric Astrolabe Brass Rings & Track Geometry -->
<circle cx="250" cy="250" fill="none" r="240" stroke="#4f4539" stroke-dasharray="3 5" stroke-width="2.5"></circle>
<circle cx="250" cy="250" fill="none" r="226" stroke="#edbf7a" stroke-opacity="0.35" stroke-width="1.5"></circle>
<circle cx="250" cy="250" fill="none" r="170" stroke="#4f4539" stroke-dasharray="2 4" stroke-opacity="0.6" stroke-width="1.5"></circle>
<circle cx="250" cy="250" fill="none" r="154" stroke="#edbf7a" stroke-opacity="0.25" stroke-width="1"></circle>
<circle cx="250" cy="250" fill="none" r="96" stroke="#edbf7a" stroke-opacity="0.45" stroke-width="1.5"></circle>

<!-- Astrolabe Clock Hour Tick Marks (every 30 deg) -->
<g stroke="#3a3330" stroke-width="1.5">
  <line x1="250" y1="250" x2="250" y2="14"></line>
  <line x1="250" y1="250" x2="368" y2="45"></line>
  <line x1="250" y1="250" x2="455" y2="132"></line>
  <line x1="250" y1="250" x2="486" y2="250"></line>
  <line x1="250" y1="250" x2="455" y2="368"></line>
  <line x1="250" y1="250" x2="368" y2="455"></line>
  <line x1="250" y1="250" x2="250" y2="486"></line>
  <line x1="250" y1="250" x2="132" y2="455"></line>
  <line x1="250" y1="250" x2="45" y2="368"></line>
  <line x1="250" y1="250" x2="14" y2="250"></line>
  <line x1="250" y1="250" x2="45" y2="132"></line>
  <line x1="250" y1="250" x2="132" y2="45"></line>
</g>

<!-- ALC-104-2 / ALC-255 WP17 : arc lumineux A→B (chemin harmonique le plus court ≤180°) -->
{#if mixerStore.deckA.filePath && mixerStore.deckB.filePath}
  <g id="harmonic-energy-bridge" aria-label="Arc de modulation harmonique de la platine A vers la platine B">
  <path d={harmonyArcPath} fill="none" stroke="#7b581e" stroke-width="6" stroke-linecap="round" stroke-opacity="0.5" filter="url(#glow-gold)"></path>
  <path d={harmonyArcPath} fill="none" stroke="#edbf7a" stroke-width="3" stroke-linecap="round" class="harmonic-beam-glow"></path>
  <path d={harmonyArcPath} fill="none" stroke="#ffe8c2" stroke-width="1.5" stroke-linecap="round" class="harmonic-flow-line" style="stroke-dasharray: 6 24; animation-duration: 0.9s; filter: drop-shadow(0 0 6px #ffddb0) drop-shadow(0 0 10px #edbf7a);"></path>
  <circle r="4" fill="#ffffff" style="filter: drop-shadow(0 0 8px #ffddb0);"><title>Direction de modulation A → B</title><animatemotion path={harmonyMotionPath} dur="1.8s" repeatcount="indefinite"></animatemotion></circle>
  <circle r="2.5" fill="#edbf7a" style="filter: drop-shadow(0 0 6px #edbf7a);"><title>Direction de modulation A → B</title><animatemotion path={harmonyMotionPath} dur="1.8s" begin="0.9s" repeatcount="indefinite"></animatemotion></circle>
  <!-- ALC-263-1 : plaque d'intervalle SUPPRIMÉE — l'arc doré A→B reste pur et épuré
       (l'intervalle est déjà lisible dans le moyeu central, pas de doublon sur le bord de la roue) -->
</g>
{/if}

{#if mixerStore.deckA.filePath}
<!-- 1. AIGUILLE A — squelette Breguet semi-transparente (ALC-123) — masquée si platine vide (ALC-126-4) -->
<g transform="rotate({sweepA} 250 250)" style="transition: transform 0.9s cubic-bezier(0.34,1.56,0.64,1);">
  <!-- Tracé double fin façon squelette : trait extérieur semi-transparent -->
  <line x1="250" y1="250" x2="250" y2="56" stroke="#10b981" stroke-width="2.5" stroke-opacity="0.45" stroke-linecap="round" filter="url(#glow-emerald-strong)"></line>
  <!-- Filet intérieur pointé -->
  <line x1="250" y1="250" x2="250" y2="62" stroke="#7ef0c4" stroke-width="0.9" stroke-opacity="0.6" stroke-linecap="round"></line>
  <!-- Œil de visée en pointe -->
  <circle cx="250" cy="54" r="2.6" fill="none" stroke="#10b981" stroke-width="1.4" stroke-opacity="0.9"></circle>
  <!-- Contrepoids discret ajouré -->
  <circle cx="250" cy="285" r="6" fill="rgba(16,185,129,0.12)" stroke="#edbf7a" stroke-width="1" stroke-opacity="0.6"></circle>
</g>
{/if}

{#if mixerStore.deckB.filePath}
<!-- 2. AIGUILLE B — squelette Breguet semi-transparente (ALC-123) — masquée si platine vide (ALC-126-4) -->
<g transform="rotate({sweepB} 250 250)" style="transition: transform 0.9s cubic-bezier(0.34,1.56,0.64,1);">
  <line x1="250" y1="250" x2="250" y2="56" stroke="#00A3FF" stroke-width="2.5" stroke-opacity="0.45" stroke-linecap="round" filter="url(#glow-blue-strong)"></line>
  <line x1="250" y1="250" x2="250" y2="62" stroke="#7fc9ff" stroke-width="0.9" stroke-opacity="0.6" stroke-linecap="round"></line>
  <circle cx="250" cy="54" r="2.6" fill="none" stroke="#00A3FF" stroke-width="1.4" stroke-opacity="0.9"></circle>
  <circle cx="250" cy="285" r="6" fill="rgba(0,163,255,0.12)" stroke="#edbf7a" stroke-width="1" stroke-opacity="0.6"></circle>
</g>
{/if}

<!-- Viseurs optiques translucides — Active Nodes (masqués si platine vide, ALC-126-4) -->
{#if mixerStore.deckA.filePath}
<circle cx={nodeA.x} cy={nodeA.y} r="18" fill="#10b981" fill-opacity="0.12" stroke="#edbf7a" stroke-width="1.5" stroke-opacity="0.9"></circle>
<circle cx={nodeA.x} cy={nodeA.y} r="2.5" fill="#10b981" fill-opacity="0.9"></circle>
{/if}

{#if mixerStore.deckB.filePath}
<circle cx={nodeB.x} cy={nodeB.y} r="18" fill="#00A3FF" fill-opacity="0.12" stroke="#edbf7a" stroke-width="1.5" stroke-opacity="0.9"></circle>
<circle cx={nodeB.x} cy={nodeB.y} r="2.5" fill="#00A3FF" fill-opacity="0.9"></circle>
{/if}

<!-- Libellés de clés (majeurs 1B..12B ext / mineurs 1A..12A int) — rendus PAR-DESSUS les aiguilles (ALC-123-1) -->
{#each KEY_LABELS as l (l.key)}
  {@const at = labelAttrs(l.key, l.inner)}
  <text
    fill={at.fill}
    font-family={at.fam}
    font-size={at.size}
    font-weight={at.weight}
    text-anchor="middle"
    transform="rotate(90 {l.x} {l.y})"
    x={l.x}
    y={l.y}
    style={at.halo ? `text-shadow:0 0 8px ${at.halo}, 0 0 16px ${at.halo};` : undefined}
  >
    {l.key}
  </text>
{/each}
</svg>
    </div>


      <!-- Center Clockwork Horological Hub with Mechanical Brass Pivot Ring -->
      <div class="absolute w-36 h-36 rounded-full bg-surface-container-high/95 border-2 border-primary/60 flex flex-col items-center justify-center text-center p-space-sm shadow-[0_6px_24px_rgba(0,0,0,0.95)] z-20 backdrop-blur-sm">
        <div class="absolute -top-3 w-6 h-6 rounded-full bg-gradient-to-tr from-primary to-primary-container border border-surface-container-lowest flex items-center justify-center shadow-[0_2px_6px_rgba(0,0,0,0.8)]">
          <div class="w-2 h-2 rounded-full bg-surface-container-lowest"></div>
        </div>
        <span class="font-label-sm text-[11px] text-outline uppercase font-bold tracking-widest">INTERVALLE</span>
        {#if bothLoaded}
        <span class="font-title-md text-[16px] font-bold text-primary tracking-tight tabular-nums">{signedInterval}</span>
        <span class="font-label-sm text-[11px] text-emerald-400 mt-1 uppercase font-bold tabular-nums">
          Δ BPM : {formattedDelta}
        </span>
        <div class="mt-1 flex items-center justify-center gap-2 font-mono text-[13px] font-extrabold">
          <span class="text-emerald-400" style="text-shadow:0 0 6px #10b981, 0 0 12px #10b981;">
            A&nbsp;{mixerStore.deckA.camelotKey}
          </span>
          <span class="text-outline font-normal">·</span>
          <span class="text-[#00A3FF]" style="text-shadow:0 0 6px #00A3FF, 0 0 12px #00A3FF;">
            B&nbsp;{mixerStore.deckB.camelotKey}
          </span>
        </div>
        {:else}
        <span class="font-title-md text-[16px] font-bold text-on-surface tracking-tight">EN ATTENTE</span>
        <span class="font-label-sm text-[11px] text-outline uppercase mt-1">Chargez deux pistes</span>
        {/if}
        <div class="absolute -bottom-2 w-4 h-4 rounded-full bg-primary-container/80 border border-surface-container-lowest flex items-center justify-center shadow-inner">
          <div class="w-1.5 h-1.5 rounded-full bg-primary"></div>
        </div>
      </div>
    </div>

  <!-- Key & Transition Breakdown Cards (Restauré fidèlement) -->
  <div class="grid grid-cols-2 gap-space-sm">
    <div class="bg-surface-container p-space-sm rounded-lg shadow-sm flex flex-col justify-between">
      <span class="font-label-sm text-[11px] text-outline uppercase">Affinité Harmonique</span>
      <span class="font-headline-md text-[24px] text-primary font-bold">{#if bothLoaded}{affinity}%{:else}--%{/if}</span>
      <span class="flex items-center gap-0.5 h-2.5 mt-1" aria-hidden="true">
        {#each affinitySegments as s, i (i)}
          <span class="flex-1 h-full rounded-[1px] transition-colors duration-150" style="background:{s.on ? s.color : 'rgba(120,110,90,0.18)'}; box-shadow:{s.on ? `0 0 4px ${s.color}` : 'none'};"></span>
        {/each}
      </span>
      <span class="font-label-sm text-[11px] text-tertiary mt-1.5">{#if bothLoaded}{interval ? interval.label : ''}{:else}En attente d'analyse{/if}</span>
    </div>
    <div class="bg-surface-container p-space-sm rounded-lg shadow-sm flex flex-col justify-between">
      <span class="font-label-sm text-[11px] text-outline uppercase">Modulation Énergétique</span>
      <span class="font-headline-md text-[24px] text-primary font-bold">{#if bothLoaded}{lufsDelta >= 0 ? '+' : ''}{lufsDelta.toFixed(1)} LUFS{:else}-- LUFS{/if}</span>
      <span class="flex items-center gap-0.5 h-2.5 mt-1" aria-hidden="true">
        {#each lufsSeg as s, i (i)}
          <span class="flex-1 h-full rounded-[1px] transition-colors duration-150" style="background:{s.center ? s.color : (s.on ? s.color : 'rgba(120,110,90,0.18)')}; box-shadow:{s.on ? `0 0 5px ${s.color}` : 'none'};"></span>
        {/each}
      </span>
      <!-- ALC-255 WP18 : graduations réelles −6 · 0 · +6, repère zéro libellé -->
      <div class="flex items-center justify-between font-mono text-[11px] text-outline tabular-nums mt-1.5 px-0.5" aria-hidden="true">
        <span>−6</span>
        <span class="text-[#edbf7a] font-bold">0</span>
        <span>+6</span>
      </div>
      <span class="font-label-sm text-[11px] text-on-surface-variant mt-1">{#if bothLoaded}{lufsDelta >= 0 ? 'Ascension de Tension Mesurée' : 'Descente de Tension Mesurée'}{:else}En attente de mesure{/if}</span>
    </div>
  </div>

  <!-- ALC-186-3 : Tiroir Oracle Acoustique & Itinéraires (escamotable, fermé par défaut) -->
  <HorologicalDrawer bind:open={oracleDrawerOpen} title="ORACLE ACOUSTIQUE & ITINÉRAIRES" badge="3 PISTES" active={false} accent="emerald" peek={oraclePeek}>
  <!-- Acoustic Oracle Advice Card (CONSEILS DE MIXAGE • ORACLE ACOUSTIQUE) - Restauré fidèlement -->
  <div class="bg-surface-container-high rounded-xl p-space-md shadow-[0_6px_18px_rgba(0,0,0,0.8)] flex flex-col gap-space-sm">
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-space-xs">
        <span class="material-symbols-outlined text-primary text-[18px]">psychology</span>
        <span class="font-label-md text-[11px] text-primary font-bold uppercase tracking-wider">
          CONSEILS DE MIXAGE • ORACLE ACOUSTIQUE
        </span>
      </div>
      <!-- ALC-221 : appliquer / annuler les conseils de l'Oracle en un clic (visible si les 2 platines sont chargées) -->
      {#if bothLoaded}
        {#if mixerStore.oracleApplyState.applied}
          <div class="flex items-center gap-1.5">
            <VzTip text={mixerStore.oracleApplyState.summary}>
              <span class="flex items-center gap-1 font-mono text-[11px] font-bold text-emerald-300 whitespace-nowrap"
                >✓ RÉGLAGES APPLIQUÉS</span
              >
            </VzTip>
            <button
              type="button"
              onclick={() => mixerStore.revertOracleAdvice()}
              class="px-2 py-0.5 rounded border border-[#4f4539] text-on-surface-variant text-[11px] font-bold uppercase tracking-widest whitespace-nowrap hover:text-[#edbf7a] hover:border-[#edbf7a]/50"
            >↺ ANNULER</button>
          </div>
        {:else}
          <VzTip text="Appliquer les conseils de l'Oracle : Pitch B calé sur le tempo de A, préparation des basses LOW EQ, durée Auto-Mix">
            <button
              type="button"
              onclick={() => mixerStore.applyOracleAdvice()}
              class="px-2 py-0.5 rounded bg-gradient-to-b from-[#edbf7a] to-[#9a6f2f] text-[#120d0a] text-[11px] font-bold uppercase tracking-widest whitespace-nowrap shadow-[0_2px_6px_rgba(0,0,0,0.7)] hover:brightness-110"
            >⚡ APPLIQUER</button>
          </VzTip>
        {/if}
      {/if}
    </div>

    <div class="flex flex-col gap-space-xs bg-surface-container-lowest p-space-sm rounded-lg">
      <div class="flex items-start gap-space-sm">
        <span class="material-symbols-outlined text-[18px] text-tertiary mt-0.5">tune</span>
        <div class="flex flex-col">
          <span class="font-label-md text-[11px] font-bold text-on-surface">Ajustement de Cadence (BPM)</span>
          <span class="font-body-sm text-[12px] text-on-surface-variant">
            {cadenceAdvice}
          </span>
        </div>
      </div>
    </div>

    <div class="flex flex-col gap-space-xs bg-surface-container-lowest p-space-sm rounded-lg">
      <div class="flex items-start gap-space-sm">
        <span class="material-symbols-outlined text-[18px] text-secondary mt-0.5">equalizer</span>
        <div class="flex flex-col">
          <span class="font-label-md text-[11px] font-bold text-on-surface">Filtrage des Fréquences Basses</span>
          <span class="font-body-sm text-[12px] text-on-surface-variant">
            {frequencyAdvice}
          </span>
        </div>
      </div>
    </div>

    <!-- Alternative Harmonic Paths Strip -->
    <div class="flex flex-col gap-1 pt-1">
      <span class="font-label-sm text-[11px] text-outline uppercase tracking-wider">
        Itinéraires Harmoniques Alternatifs:
      </span>
      {#if bothLoaded}
      <div class="grid grid-cols-3 gap-1 font-mono text-[11px]">
        {#each routes as r}
          <div class="bg-surface-container-low px-2 py-1 rounded text-center text-on-surface-variant">
            <span class="block {r.cls} font-bold">{r.label}</span>
            <span>{r.from} → {r.to} ({r.note})</span>
          </div>
        {/each}
      </div>
      {:else}
      <div class="rounded-lg bg-surface-container-low p-space-sm text-center text-outline text-[11px]">
        En attente de pistes — Chargez un titre sur la Platine A et la Platine B pour activer les conseils de mixage de l'Oracle Acoustique.
      </div>
      {/if}

    {#if pivotInfo}
    <div class="mt-1 rounded-lg bg-surface-container-lowest p-space-sm border border-surface-variant/40">
      <div class="flex items-center justify-between gap-2">
        <span class="font-label-sm text-[11px] text-primary uppercase tracking-wider">PONTS HARMONIQUES SUGGÉRÉS (CLÉ PIVOT {pivotInfo.pivotKey})</span>
        <span class="font-mono text-[11px] text-outline uppercase shrink-0">{pivotInfo.targetBpm} BPM</span>
      </div>
      {#if localBridges.length}
        <div class="mt-1.5 flex items-center gap-1 text-[11px] font-label-sm font-bold uppercase tracking-widest text-emerald-300/90">
          <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_#10b981]"></span>
          LIBRAIRIE LOCALE (library.db)
        </div>
        <div class="mt-1 flex flex-col gap-1">
          {#each localBridges as br (br.track.id)}
            <div class="flex items-center gap-2 bg-surface-container px-2 py-1 rounded border border-primary/30">
              <button type="button" onclick={() => toggleLocalPreview(br)} class="shrink-0 text-[11px] w-6 h-6 rounded bg-surface-container-high text-primary font-bold hover:bg-primary/20">{mixerStore.isPreviewingFile(br.track.filePath || '') ? '❚❚' : '▶'}</button>
              <div class="min-w-0 flex-1">
                <div class="text-[11px] text-on-surface font-semibold truncate">{br.track.title || br.track.filePath}</div>
                <div class="text-[11px] text-outline truncate">PIVOT {br.pivot} • {br.bpm.toFixed(1)} BPM{br.duoA ? ' • ★A' : ''}{br.duoB ? ' • ★B' : ''}</div>
              </div>
              <span class="shrink-0 text-[11px] font-mono text-primary font-bold px-1.5 py-0.5 rounded bg-primary/10 border border-primary/30">{br.score}% PONT</span>
              <button type="button" onclick={() => loadLocalBridge(br, 'A')} class="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-[#06423a] text-[#10b981] font-bold border border-[#10b981]/50 hover:bg-[#10b981] hover:text-black">→ A</button>
              <button type="button" onclick={() => loadLocalBridge(br, 'B')} class="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-[#194f47]/50 text-[#00A3FF] font-bold border border-[#00A3FF]/50 hover:bg-[#00A3FF] hover:text-black">→ B</button>
            </div>
          {/each}
        </div>
        <div class="mt-1 border-t border-surface-variant/40 pt-1 text-[11px] text-outline uppercase font-label-sm tracking-widest">ou suggestions Deezer en repli :</div>
      {/if}
      {#if bridgeLoading}
        <div class="text-[11px] text-outline italic py-1">Recherche Deezer…</div>
      {:else if bridgeTracks.length}
        <div class="mt-1 flex flex-col gap-1">
          {#each bridgeTracks as track (track.id)}
            <div class="flex items-center gap-2 bg-surface-container px-2 py-1 rounded">
              {#if track.coverSmall}<img src={track.coverSmall} alt="" loading="lazy" class="w-8 h-8 rounded object-cover shrink-0" />{/if}
              <div class="min-w-0 flex-1">
                <div class="text-[11px] text-on-surface font-semibold truncate">{track.title}</div>
                <div class="text-[11px] text-outline truncate">{track.artist}</div>
              </div>
              <button type="button" onclick={() => toggleBridgePreview(track.preview)} class="shrink-0 text-[11px] px-2 py-1 rounded bg-surface-container-high text-primary uppercase tracking-wide">
                {activePreview === track.preview ? '■ Stop' : '▶ Play'}
              </button>
            </div>
          {/each}
        </div>
      {:else}
        <div class="text-[11px] text-outline italic py-1">Aucun pont trouvé.</div>
      {/if}
    </div>
    {/if}
    </div>
  </div>
  </HorologicalDrawer>
  {/if}
    </div>
    {/key}
  </div>

<!-- ALC-138-2 : Crossfader Master — partagé entre les vues, posé sous l'atelier Beatgrid et sous la console Camelot -->
<!-- ALC-357 : BLOC DE MIXAGE DÉDIÉ — un seul cadre nommé qui réunit la balance A/B (CrossfaderBar)
     et les réglages AUTO-MIX, au lieu de deux rangées voisines sans titre commun. -->
<div class="mt-2 bg-surface-container-lowest rounded-xl p-space-sm border border-surface-variant/40" data-testid="mix-block" role="group" aria-label={UI_LABELS.mixBlockTitle}>
  <!-- ALC-352 : le Crossfader Master de `CrossfaderBar` reste TOUJOURS rendu en pied de colonne
       centrale, y compris sous 03 • ORGUE : seul l'INTITULÉ du panneau et les réglages AUTO-MIX
       s'effacent pour rendre la hauteur au Rouleau. -->
  {#if mixerStore.centerView !== 'organ'}
  <div class="flex items-center gap-1.5 mb-1" data-testid="mix-block-title">
    <span class="material-symbols-outlined text-[12px] text-[#edbf7a]" aria-hidden="true">tune</span>
    <span class="font-label-sm text-[11px] font-bold uppercase tracking-widest text-[#b9a68c] whitespace-nowrap">{UI_LABELS.mixBlockTitle}</span>
    <span class="flex-1 h-px bg-[#4f4539]"></span>
  </div>
  {/if}
  <!-- ALC-355 : le bandeau inférieur est un composant DÉDIÉ. Les blocs nommés (DECK A · BALANCE ·
       DECK B), les volumes étiquetés et les deux indicateurs (écart de tempo nommé, compatibilité
       harmonique en rouge) vivaient dans `CrossfaderBar.svelte`, monté NULLE PART depuis v0.2.0 :
       les corrections d'ALC-354 n'atteignaient donc jamais l'écran. Le composant est rendu ici, et
       la valeur remonte par `onChange` vers `setCross`, seule voie autorisée du store. -->
  <CrossfaderBar value={mixerStore.crossfader} onChange={(v) => setCross(v)} />
  <!-- ALC-352 : les réglages AUTO-MIX ne sont pas des commandes d'orgue : ils s'effacent sous
       03 • ORGUE avec l'intitulé du panneau, tandis que la balance (CrossfaderBar) reste visible. -->
  {#if mixerStore.centerView !== 'organ'}
  <!-- ALC-169 : AUTO-MIX 8 / 16 mesures — Crossfader assisté & Bass-Swap automatique.
       ALC-354 : bloc NOMMÉ, état de sélection non ambigu (aria-pressed + data-selected + bordure),
       libellé complet en infobulle (`8 MESURES`), cibles au clavier (`focus-visible`) et message
       honnête quand le STOP est inactif (relevé sur la capture : STOP paraissait désactivé sans dire
       pourquoi, et un « — » inexpliqué fermait la rangée). -->
  <div class="mt-1.5 flex items-center gap-2 bg-surface-container-lowest rounded-lg border border-surface-variant/40 p-1.5" data-testid="mix-block-automix">
    <span class="font-label-sm text-[11px] font-bold uppercase tracking-widest text-[#edbf7a] shrink-0">{UI_LABELS.mixAutoMix}</span>
    <div class="flex items-center gap-0.5 shrink-0">
      <button
        type="button"
        onclick={() => mixerStore.setAutoMixBars(8)}
        aria-pressed={mixerStore.autoMixBars === 8}
        aria-label={UI_LABELS.mixAutoMixBars(8)}
        title={`${UI_LABELS.mixAutoMixBars(8)} — durée de la transition automatique`}
        class="px-2 py-0.5 rounded text-[11px] font-label-sm font-bold uppercase tracking-wider whitespace-nowrap tabular-nums transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#edbf7a] {mixerStore.autoMixBars === 8 ? 'bg-primary/20 text-primary border border-primary/60 shadow-sm' : 'bg-surface-low text-[#b9a68c] hover:text-on-surface-variant border border-surface-container-high'}"
      >8 MES</button>
      <button
        type="button"
        onclick={() => mixerStore.setAutoMixBars(16)}
        aria-pressed={mixerStore.autoMixBars === 16}
        aria-label={UI_LABELS.mixAutoMixBars(16)}
        title={`${UI_LABELS.mixAutoMixBars(16)} — durée de la transition automatique`}
        class="px-2 py-0.5 rounded text-[11px] font-label-sm font-bold uppercase tracking-wider whitespace-nowrap tabular-nums transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#edbf7a] {mixerStore.autoMixBars === 16 ? 'bg-primary/20 text-primary border border-primary/60 shadow-sm' : 'bg-surface-low text-[#b9a68c] hover:text-on-surface-variant border border-surface-container-high'}"
      >16 MES</button>
    </div>
    <button
      type="button"
      onclick={() => mixerStore.startAutoMix(mixerStore.autoMixBars, mixerStore.crossfader < 50 ? 'A_TO_B' : 'B_TO_A')}
      disabled={!mixerStore.deckA.filePath || !mixerStore.deckB.filePath}
      aria-pressed={mixerStore.autoMixActive}
      aria-label={mixerStore.autoMixActive ? 'AUTO-MIX en cours' : UI_LABELS.mixAutoMixTarget(mixerStore.crossfader < 50 ? 'B' : 'A')}
      class="flex-1 max-w-[280px] flex items-center justify-center gap-1 rounded px-2 py-1 text-[11px] font-label-sm font-bold uppercase tracking-wider whitespace-nowrap transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#edbf7a] {mixerStore.autoMixActive ? 'bg-primary/25 text-primary border border-primary/60 shadow-[0_0_12px_rgba(237,191,122,0.5)] animate-pulse cursor-default' : 'border border-[#8c6d3f]/70 bg-[#1a1410] text-[#edbf7a] hover:border-[#edbf7a]/70 shadow-[inset_0_1px_0_rgba(255,221,176,0.08)]'} disabled:opacity-40 disabled:cursor-not-allowed"
    >
      <span>{mixerStore.autoMixActive ? (mixerStore.autoMashupActive ? '⇄ AUTO-MASHUP (50/50)' : '⇄ AUTO-MIX EN COURS') : `⇄ ${UI_LABELS.mixAutoMixTarget(mixerStore.crossfader < 50 ? 'B' : 'A')}`}</span>
    </button>
    <span class="flex-1 min-w-[8px]"></span>
    <button
      type="button"
      onclick={() => mixerStore.cancelAutoMix()}
      disabled={!mixerStore.autoMixActive}
      title={mixerStore.autoMixActive ? 'Interrompre la transition automatique en cours' : `${UI_LABELS.mixStop} — inactif : aucun AUTO-MIX en cours`}
      aria-label={mixerStore.autoMixActive ? 'Interrompre la transition automatique' : 'Arrêt AUTO-MIX — inactif'}
      class="px-2 py-1 rounded text-[11px] font-label-sm font-bold uppercase tracking-wider whitespace-nowrap border border-[#ffb4ab]/50 text-[#ffb4ab] hover:bg-[#ffb4ab]/10 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#ffb4ab]"
    >{UI_LABELS.mixStop}</button>
    <span
      class="font-label-sm text-[11px] font-mono text-primary tabular-nums w-9 text-right shrink-0"
      title={mixerStore.autoMixActive ? `Progression de la transition : ${Math.round(mixerStore.autoMixProgress * 100)} %` : 'Progression AUTO-MIX — inactive'}
      aria-label={mixerStore.autoMixActive ? `Progression ${Math.round(mixerStore.autoMixProgress * 100)} pour cent` : 'Progression AUTO-MIX inactive'}
    >
      {mixerStore.autoMixActive ? Math.round(mixerStore.autoMixProgress * 100) + '%' : 'IDLE'}
    </span>
  </div>
  <!-- Jauge de progression AUTO-MIX en direct -->
  <div class="h-1 w-full rounded-full overflow-hidden bg-surface-variant mt-1">
    <div class="h-full bg-[#edbf7a] transition-[width] duration-75" style="width:{mixerStore.autoMixProgress * 100}%"></div>
  </div>
  {/if}
</div>
  </div>
