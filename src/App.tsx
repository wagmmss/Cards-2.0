import React, { useCallback, useMemo, useState } from 'react';
import { TopBar } from './components/TopBar';
import { StepFlowNav } from './components/StepFlowNav';
import { GenerationProgressBanner } from './components/GenerationProgressBanner';
import { InputPanel } from './components/InputPanel';
import { LearningGapsPanel } from './components/LearningGapsPanel';
import { ClinicalMapSection } from './components/ClinicalMapSection';
import { WozniakLinterDeck } from './components/WozniakLinterDeck';
import { QuickReviewModal } from './components/QuickReviewModal';
import { PdfGalleryModal } from './components/deck/PdfGalleryModal';
import { buildDeckImageUsageMap } from './components/deck/CardMediaPanel';
import { DoctrineReferenceSection } from './components/DoctrineReferenceSection';
import { ExportConfirmationModal } from './components/ExportConfirmationModal';
import {
  CanonicalCard,
  CardType,
  ClinicalMapResponse,
  DeckCurationStats,
  DeckFinalVerificationReport,
  DomainProfile,
  ExtractedDeckMetadata,
  GeminiModelOption,
  LearningDestination,
  MedicalImageResult,
  PdfExtractedImage,
  PriorityLevel,
  UploadedPdfFile,
} from './types/deck';
import { DOMAIN_PROFILE_CONFIGS, inferDomainProfile } from './utils/domainProfiles';
import {
  convertClozeToBasic,
  curateAndRebalanceDeck,
  extractDeckMetadata,
  formatCanonicalDeckJson,
  lintDeck,
  removeMissingMediaFromCard,
  resolveLocalMediaFilename,
  surgicalRepairCardLocal,
} from './utils/wozniakLinter';
import { sanitizeDeckKey } from './utils/apiClient';
import {
  getMedquestQuestionIdsInDeck,
  getPendingMemorizeItems,
  setItemDestination,
} from './utils/learningGaps';
import { collectAllMaterialImages } from './utils/materialImageMatcher';
import {
  buildGenericClinicalMap,
  GENERIC_SAMPLE_DECK_JSON,
} from './data/demoDecks';
import {
  loadSavedDeckSnapshot,
  useDeckPersistence,
} from './hooks/useDeckPersistence';
import { useImageAutoResolver } from './hooks/useImageAutoResolver';
import { useSelectiveSettings } from './hooks/useSelectiveSettings';
import { useBatchDeckGenerator } from './hooks/useBatchDeckGenerator';
import { useDeckExporter } from './hooks/useDeckExporter';

const EMPTY_META: ExtractedDeckMetadata = {
  existingIds: [],
  mediaTags: [],
  detectedDeckKey: '',
  rawCards: [],
  removedOrphanAudioCount: 0,
};

export default function App() {
  const [initialSnapshot] = useState(() => loadSavedDeckSnapshot());

  const [pdfs, setPdfs] = useState<UploadedPdfFile[]>([]);
  const [localMediaAssets, setLocalMediaAssets] = useState<Record<string, string>>({});
  const [rawJsonText, setRawJsonText] = useState<string>(
    () => initialSnapshot?.rawJsonText ?? ''
  );
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [extractedMeta, setExtractedMeta] = useState<ExtractedDeckMetadata>(
    () => initialSnapshot?.extractedMeta ?? EMPTY_META
  );
  const [deckKey, setDeckKey] = useState<string>(
    () => initialSnapshot?.deckKey ?? ''
  );
  const [selectedProfile, setSelectedProfile] = useState<'auto' | DomainProfile>('auto');
  const [selectedModel, setSelectedModel] = useState<GeminiModelOption>('gemini-4-hydrogen');
  const [useGoogleSearch, setUseGoogleSearch] = useState<boolean>(true);

  const [clinicalMap, setClinicalMap] = useState<ClinicalMapResponse | null>(
    () => initialSnapshot?.clinicalMap ?? null
  );
  const [cards, setCards] = useState<CanonicalCard[]>(
    () => initialSnapshot?.cards ?? []
  );
  const [curationStats, setCurationStats] = useState<DeckCurationStats | null>(
    () => initialSnapshot?.curationStats ?? null
  );

  const {
    generationMode,
    setGenerationMode,
    newCardLimit,
    setNewCardLimit,
    learningGaps,
    setLearningGaps,
  } = useSelectiveSettings();
  const usedQuestionIds = useMemo(() => getMedquestQuestionIdsInDeck(cards), [cards]);
  const pendingMemorizeIds = useMemo(
    () => new Set(getPendingMemorizeItems(clinicalMap, cards).map((i) => i.id)),
    [clinicalMap, cards]
  );

  const [manualStep, setManualStep] = useState<1 | 2 | 3 | 4 | null>(null);
  const [isQuickReviewOpen, setIsQuickReviewOpen] = useState<boolean>(false);
  const [pdfGalleryState, setPdfGalleryState] = useState<{
    open: boolean;
    cardId: number | null;
    tab: 'extracted' | 'browse';
  }>({ open: false, cardId: null, tab: 'extracted' });
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusTone, setStatusTone] = useState<'info' | 'success' | 'error'>('info');
  const [blockedImageFilenames, setBlockedImageFilenames] = useState<string[]>([]);

  const handleBlockImageFilename = useCallback((rawSrc: string) => {
    const clean = String(rawSrc || '')
      .trim()
      .split('?')[0]
      .split('#')[0]
      .split(/[\\/]/)
      .pop()
      ?.toLowerCase();
    if (!clean) return;
    setBlockedImageFilenames((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
  }, []);

  const handleClearBlockedImages = useCallback(() => {
    setBlockedImageFilenames([]);
  }, []);

  const availableMediaNames = useMemo(
    () => Object.keys(localMediaAssets),
    [localMediaAssets]
  );

  const showStatus = useCallback(
    (message: string, tone: 'info' | 'success' | 'error' = 'info') => {
      setStatusTone(tone);
      setStatusMessage(message);
    },
    []
  );

  const {
    guidRegistry,
    mergeGuidEntries,
    importGuidRegistryJson,
    exportGuidRegistryFile,
  } = useDeckPersistence({
    deckKey,
    rawJsonText,
    extractedMeta,
    clinicalMap,
    cards,
    curationStats,
  });

  const materialImages = useMemo<PdfExtractedImage[]>(
    () => collectAllMaterialImages(pdfs),
    [pdfs]
  );

  const pdfExtractedImages = useMemo<MedicalImageResult[]>(() => {
    return materialImages.map((img) => {
      const cleanCaption = (img.captionHint || img.pageTextSnippet || '').trim();
      return {
        id: `mat-${img.id}`,
        title: cleanCaption.slice(0, 70) || `${img.pdfName} (Pág. ${img.pageNumber})`,
        thumbUrl: img.dataUrl,
        fullUrl: img.dataUrl,
        description: `Extraída de ${img.pdfName} · Pág. ${img.pageNumber}${
          cleanCaption ? ` — ${cleanCaption.slice(0, 120)}` : ''
        }`,
        suggestedFilename: img.suggestedFilename,
        defaultLegend: cleanCaption
          ? `Legenda visual: ${cleanCaption.slice(0, 130)}.`
          : `Legenda visual: figura clínica extraída de ${img.pdfName}, página ${img.pageNumber}.`,
        source: img.id.startsWith('mdimg_')
          ? 'Material (Markdown)'
          : `Material PDF (Pág. ${img.pageNumber})`,
        fromMaterial: true,
        pdfName: img.pdfName,
        pageNumber: img.pageNumber,
      };
    });
  }, [materialImages]);

  const {
    isAutoResolvingImages,
    isSuggestingVisuals,
    autoResolveDeckMissingImages,
    suggestAndAttachVisualCards,
    cancelAutoResolve,
    cancelSuggestVisuals,
  } = useImageAutoResolver({
    materialImages,
    selectedModel,
    deckKey,
    blockedImageFilenames,
    setCards,
    showStatus,
  });

  const {
    isGeneratingMap,
    isDeepeningGuidelines,
    isAuditingDeck,
    isGeneratingDeck,
    isRepairing,
    repairingCardId,
    isVerifyingDeck,
    isRunningFullPipeline,
    deckAuditReport,
    finalVerificationReport,
    progress,
    cancelGeneration,
    handleGenerateClinicalMap,
    handleDeepenGuidelines,
    handleAuditExistingDeck,
    handleRecreateCanonicalDeck,
    handleAutoRepairAllFlagged,
    handleAutoRepairSingleCardWithAi,
    handleVerifyDeckAdequacy,
    handleRunFullPipeline,
  } = useBatchDeckGenerator({
    pdfs,
    setPdfs,
    deckKey,
    setDeckKey,
    selectedProfile,
    selectedModel,
    useGoogleSearch,
    extractedMeta,
    clinicalMap,
    setClinicalMap,
    cards,
    setCards,
    setCurationStats,
    availableMediaNames,
    blockedImageFilenames,
    generationMode,
    newCardLimit,
    learningGaps,
    setLearningGaps,
    autoResolveDeckMissingImages,
    showStatus,
  });

  const {
    isExportingBundle,
    isExportingApkg,
    isSyncingAnkiConnect,
    pendingExportConfirm,
    confirmPendingExport,
    cancelPendingExport,
    handleDownloadJson,
    handleDownloadOfflineBundle,
    handleExportApkg,
    handleSyncAnkiConnect,
  } = useDeckExporter({
    cards,
    deckKey,
    extractedMeta,
    clinicalMap,
    guidRegistry,
    localMediaAssets,
    mergeGuidEntries,
    showStatus,
  });

  const handleRemoveMissingMediaFromCard = (cardId: number) => {
    setCards((prev) =>
      prev.map((c) =>
        c.id === cardId ? removeMissingMediaFromCard(c, availableMediaNames) : c
      )
    );
    showStatus(`Referência de mídia ausente removida do Card ID ${cardId}.`, 'info');
  };

  const handleRemoveAllMissingMedia = () => {
    setCards((prev) =>
      prev.map((c) => removeMissingMediaFromCard(c, availableMediaNames))
    );
    showStatus('Todas as referências de mídias órfãs foram limpas do baralho.', 'info');
  };

  const handleAddLocalMedia = (newAssets: Record<string, string>) => {
    const mergedAssets = { ...localMediaAssets, ...newAssets };
    setLocalMediaAssets(mergedAssets);
    const addedCount = Object.keys(newAssets).length;
    showStatus(
      `${addedCount} arquivo(s) de mídia local carregado(s) (${Object.keys(mergedAssets).length} no total) para preview e empacotamento .apkg.`,
      'success'
    );
  };

  const handleClearLocalMedia = () => {
    setLocalMediaAssets({});
    showStatus('Mídias locais removidas da sessão.', 'info');
  };

  const handleImportGuidRegistry = (jsonText: string) => {
    try {
      const count = importGuidRegistryJson(jsonText);
      showStatus(
        `Registro note_guid_registry.json importado (${count} GUIDs FSRS ativos).`,
        'success'
      );
    } catch (err: unknown) {
      showStatus(
        err instanceof Error ? err.message : 'Erro ao importar note_guid_registry.json.',
        'error'
      );
    }
  };

  const handleRawJsonChange = (text: string) => {
    setRawJsonText(text);
    if (!text.trim()) {
      setJsonError(null);
      setExtractedMeta(EMPTY_META);
      setCurationStats(null);
      return;
    }

    try {
      const meta = extractDeckMetadata(text, {
        availableMediaNames: Object.keys(localMediaAssets),
        preserveLocalAudio: true,
      });
      setJsonError(null);
      setExtractedMeta(meta);
      setCurationStats(null);
      const effectiveKey = meta.detectedDeckKey || deckKey.trim() || 'tema_clinico_internato';
      if (meta.detectedDeckKey && !deckKey.trim()) {
        setDeckKey(meta.detectedDeckKey);
      }
      if (meta.rawCards.length > 0) {
        setCards(meta.rawCards);
        setClinicalMap(buildGenericClinicalMap(effectiveKey, meta.rawCards));
        const rawBasic = meta.rawCards.filter((c) => c.type === 'basic').length;
        const rawBasicPct = Math.round((rawBasic / meta.rawCards.length) * 100);
        const rawClozePct = 100 - rawBasicPct;
        const audioMsg =
          meta.removedOrphanAudioCount && meta.removedOrphanAudioCount > 0
            ? ` (${meta.removedOrphanAudioCount} tag(s) de áudio órfãs removidas automaticamente)`
            : '';
        showStatus(
          `Deck carregado (${meta.rawCards.length} cards · ${rawBasicPct}% basic / ${rawClozePct}% cloze)${audioMsg}. Imagens locais sem arquivo estão sendo resolvidas automaticamente.`,
          'success'
        );
        void autoResolveDeckMissingImages(meta.rawCards, availableMediaNames);
      }
    } catch (err: unknown) {
      setJsonError(err instanceof Error ? err.message : 'Erro ao analisar JSON.');
    }
  };

  const handleLoadGenericSample = () => {
    const meta = extractDeckMetadata(GENERIC_SAMPLE_DECK_JSON);
    const key = meta.detectedDeckKey || 'manejo_clinico_emergencia';
    setRawJsonText(GENERIC_SAMPLE_DECK_JSON);
    setJsonError(null);
    setExtractedMeta(meta);
    setDeckKey(key);
    setCurationStats(null);
    setClinicalMap(buildGenericClinicalMap(key, meta.rawCards));
    setCards(meta.rawCards);
    showStatus(
      `Exemplo carregado (${meta.existingIds.length} IDs FSRS). Teste a Galeria de Troca Rápida (4–6 miniaturas), a "👁️ Revisão Rápida (Anki)" ou a exportação direta para .apkg.`,
      'info'
    );
    void autoResolveDeckMissingImages(meta.rawCards, availableMediaNames);
  };

  const handleAddPdfs = (newFiles: UploadedPdfFile[]) => {
    setPdfs((prev) => [...prev, ...newFiles]);
  };

  const handleRemovePdf = (index: number) => {
    setPdfs((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleClearPdfs = () => {
    setPdfs([]);
  };

  const handleCurateAndRebalance = () => {
    const effectiveKey = sanitizeDeckKey(
      deckKey.trim() || extractedMeta.detectedDeckKey || 'tema_clinico_internato'
    );
    const profileOverride = selectedProfile === 'auto' ? undefined : selectedProfile;
    const activeMap =
      clinicalMap ||
      buildGenericClinicalMap(
        effectiveKey,
        extractedMeta.rawCards.length > 0 ? extractedMeta.rawCards : cards,
        profileOverride
      );
    if (!clinicalMap) {
      setClinicalMap(activeMap);
    }

    const sourceCards = cards.length > 0 ? cards : extractedMeta.rawCards;
    if (sourceCards.length === 0) return;

    const { cards: curated, stats } = curateAndRebalanceDeck(
      sourceCards,
      extractedMeta,
      effectiveKey,
      activeMap,
      {
        skipTemplateGapAdditions: true,
        availableMediaNames,
        preserveLocalAudio: true,
        blockedImageFilenames,
      }
    );
    setCards(curated);
    setCurationStats(stats);
    showStatus(
      `Curadoria concluída: ${stats.originalCount} cards originais → ${stats.finalCount} cards finais (${stats.prunedCount} podados, +${stats.addedCount} novos P1–P4, ${stats.basicPct}% basic / ${stats.clozePct}% cloze).`,
      'success'
    );
    void autoResolveDeckMissingImages(curated, availableMediaNames);
  };

  const handleAutoRepairSingleCard = (cardId: number) => {
    setCards((prev) =>
      prev.map((c) =>
        c.id === cardId
          ? surgicalRepairCardLocal(c, { availableMediaNames, preserveLocalAudio: true })
          : c
      )
    );
  };

  const handleUpdateCard = (updated: CanonicalCard) => {
    setCards((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
  };

  const handleDeleteCard = (id: number) => {
    setCards((prev) => prev.filter((c) => c.id !== id));
  };

  const handleAddNewCard = () => {
    const maxId =
      cards.length > 0 ? Math.max(...cards.map((c) => c.id)) : 171000100;
    const effectiveKey = sanitizeDeckKey(deckKey.trim() || 'tema_clinico');
    const newCard: CanonicalCard = {
      id: maxId + 1,
      type: 'basic',
      priority: 'P1',
      deck_key: effectiveKey,
      topic: 'Tema Clínico - Conduta Imediata',
      question:
        'Na Sala de Emergência, paciente adulto apresenta sinais de alarme e instabilidade aguda para a condição investigada. Qual a conduta imediata de estabilização (minuto zero)?',
      answer: 'Estabilização hemodinâmica imediata e início do tratamento de primeira escolha.',
      hint: '<b>Comentário:</b> A <b>conduta imediata no minuto zero</b> reduz desfechos adversos graves, ao passo que a <b>terapia de 2ª linha</b> reserva-se aos casos refratários.',
      tags: [effectiveKey, 'p1'],
    };
    setCards((prev) => [newCard, ...prev]);
  };

  const handleToggleMapItem = (id: string) => {
    setClinicalMap((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) =>
              item.id === id ? { ...item, checked: !item.checked } : item
            ),
          }
        : prev
    );
  };

  const handleSetItemDestination = (id: string, destination: LearningDestination) => {
    setClinicalMap((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) =>
              item.id === id ? setItemDestination(item, destination) : item
            ),
          }
        : prev
    );
  };

  const handleToggleItemCardType = (id: string) => {
    setClinicalMap((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) =>
              item.id === id
                ? {
                    ...item,
                    targetCardType: item.targetCardType === 'basic' ? 'cloze' : 'basic',
                  }
                : item
            ),
          }
        : prev
    );
  };

  const handleAddCustomMapItem = (
    priority: PriorityLevel,
    subtopic: string,
    concept: string,
    targetCardType: CardType
  ) => {
    setClinicalMap((prev) => {
      const base = prev || buildGenericClinicalMap(deckKey || 'tema_clinico');
      return {
        ...base,
        items: [
          ...base.items,
          {
            id: `custom-${Date.now()}`,
            priority,
            subtopic,
            concept,
            guidelineNote: 'Adicionado manualmente',
            targetCardType,
            checked: true,
            ...(base.mode === 'selective' ? { destination: 'memorize' as const } : {}),
          },
        ],
      };
    });
  };

  const handleAddMissingConceptsToMap = useCallback(
    (missingConcepts: DeckFinalVerificationReport['missingConcepts']) => {
      if (!missingConcepts || missingConcepts.length === 0) return;
      const effKey = deckKey.trim() || clinicalMap?.deckKey || 'tema_clinico_internato';
      const base = clinicalMap || buildGenericClinicalMap(effKey, cards);
      const existingSignatures = new Set(
        base.items.map(
          (i) => `${i.subtopic.trim().toLowerCase()}::${i.concept.trim().toLowerCase()}`
        )
      );
      const newItems = missingConcepts
        .filter((mc) => {
          const sig = `${mc.subtopic.trim().toLowerCase()}::${mc.concept.trim().toLowerCase()}`;
          if (existingSignatures.has(sig)) return false;
          existingSignatures.add(sig);
          return true;
        })
        .map((mc, idx) => ({
          id: `verif-gap-${Date.now()}-${idx}`,
          priority: mc.priority,
          subtopic: mc.subtopic,
          concept: mc.concept,
          guidelineNote: 'Lacuna identificada na Verificação Final',
          targetCardType: mc.recommendedType || 'basic',
          checked: base.mode !== 'selective',
          // No seletivo, um aviso de omissão só vira card se o estudante escolher
          ...(base.mode === 'selective'
            ? {
                destination: 'consult' as const,
                destinationReason: 'Omissão crítica apontada na verificação. Você decide o destino.',
              }
            : {}),
        }));

      if (newItems.length > 0) {
        setClinicalMap({
          ...base,
          items: [...base.items, ...newItems],
        });
      }
      showStatus(
        newItems.length > 0
          ? `${newItems.length} lacuna(s) adicionada(s) ao Mapa Clínico. ${
              base.mode === 'selective'
                ? 'Mude para "Memorizar" só as que devem virar card.'
                : 'Clique em "Recriar Deck JSON" para incorporá-las.'
            }`
          : 'Essas lacunas já estão listadas no Mapa Clínico.',
        newItems.length > 0 ? 'success' : 'info'
      );
    },
    [cards, clinicalMap, deckKey, showStatus]
  );

  const cleanDeckKeyForUsage = sanitizeDeckKey(
    deckKey.trim() || extractedMeta.detectedDeckKey || 'deck'
  );
  const deckImageUsage = useMemo(
    () => buildDeckImageUsageMap(cards, cleanDeckKeyForUsage),
    [cards, cleanDeckKeyForUsage]
  );

  const openPdfGallery = useCallback(
    (cardId: number | null = null, tab: 'extracted' | 'browse' = 'extracted') => {
      setPdfGalleryState({ open: true, cardId, tab });
    },
    []
  );

  const handleSaveCroppedPdfImage = useCallback(
    (pdfName: string, cropped: PdfExtractedImage) => {
      setPdfs((prev) =>
        prev.map((pdf) =>
          pdf.name === pdfName
            ? {
                ...pdf,
                extractedImages: [...(pdf.extractedImages || []), cropped],
              }
            : pdf
        )
      );
      showStatus(
        `Recorte salvo na Galeria da Apostila (${pdfName}, Pág. ${cropped.pageNumber}).`,
        'success'
      );
    },
    [showStatus]
  );

  const handleAttachFromPdfGallery = useCallback(
    (
      cardId: number,
      result: MedicalImageResult,
      legend: string,
      mode: 'recognition' | 'feedback'
    ) => {
      const imgUrl = (result.fullUrl || result.thumbUrl || '').trim();
      if (!imgUrl) return;
      const effKey = cleanDeckKeyForUsage;
      setCards((prev) =>
        prev.map((card) => {
          if (card.id !== cardId) return card;
          const convertedBase =
            mode === 'recognition' && card.type === 'cloze'
              ? convertClozeToBasic(card)
              : card;
          const cleanQ = (convertedBase.question || card.question)
            .replace(/\s*(?:<br\s*\/?>\s*)*<img\b[^>]*>/gi, '')
            .trim();
          const cleanHintWithoutImgs = (convertedBase.hint || card.hint)
            .replace(/\s*(?:<br\s*\/?>\s*)*<img\b[^>]*>/gi, '')
            .replace(/^(?:\s*<br\s*\/?>\s*)+/i, '')
            .replace(/^<i>[\s\S]*?<\/i>(?:\s*<br\s*\/?>\s*)*/i, '')
            .trim();
          const localFile =
            result.suggestedFilename?.trim() ||
            resolveLocalMediaFilename('', imgUrl, card.id, 0, effKey);
          const safeLegend =
            legend.trim() ||
            result.defaultLegend ||
            `Legenda visual: figura ilustrativa do tema ${card.topic || effKey}.`;

          if (mode === 'recognition') {
            return {
              ...convertedBase,
              type: 'basic',
              answer:
                (convertedBase.answer || '').trim() ||
                'Achado clínico característico evidenciado no exame.',
              image_mode: 'recognition',
              imageVerified: true,
              needsManualImage: false,
              question: `${cleanQ}<br><img src="${imgUrl}" data-anki-file="${localFile}">`,
              hint: cleanHintWithoutImgs
                ? `<i>${safeLegend}</i><br><br>${cleanHintWithoutImgs}`
                : `<i>${safeLegend}</i>`,
            };
          }
          return {
            ...card,
            image_mode: 'feedback',
            imageVerified: true,
            needsManualImage: false,
            question: cleanQ,
            hint: cleanHintWithoutImgs
              ? `<img src="${imgUrl}" data-anki-file="${localFile}"><br><i>${safeLegend}</i><br><br>${cleanHintWithoutImgs}`
              : `<img src="${imgUrl}" data-anki-file="${localFile}"><br><i>${safeLegend}</i>`,
          };
        })
      );
      showStatus(`Figura da apostila anexada ao Card ID ${cardId}.`, 'success');
    },
    [cleanDeckKeyForUsage, showStatus]
  );

  const hasInput = pdfs.length > 0 || rawJsonText.trim().length > 0 || deckKey.trim().length > 0;
  const hasMap = Boolean(clinicalMap && clinicalMap.items.length > 0);
  const hasCards = cards.length > 0;
  const isReadyToExport = hasCards;

  const activeStep: 1 | 2 | 3 | 4 =
    manualStep ?? (hasCards ? 3 : hasMap ? 2 : 1);

  const handleCopyForAiStudio = useCallback(async () => {
    if (cards.length === 0) return;
    const effKey = (deckKey || extractedMeta.detectedDeckKey || 'deck').trim();
    const jsonPayload = formatCanonicalDeckJson(cards, extractedMeta, effKey);
    const lintReport = lintDeck(cards, availableMediaNames, effKey);
    const issuesSummary = `Diagnóstico atual do linter: ${lintReport.errorCount} erro(s), ${lintReport.warningCount} aviso(s).`;
    const promptText = [
      `Refatore o deck "${effKey}" (${cards.length} cards) aplicando a Doutrina Internato-First (ver AGENTS.md).`,
      issuesSummary,
      '- Pode redundâncias, séries fragmentadas (1/3–2/3) e decoreba R1 sem impacto em conduta à beira do leito.',
      '- Converta clozes passivos/múltiplos em casos clínicos `basic` (resposta <= 15 palavras, <= 110 chars, sem `;`) ou `cloze` atômico (apenas `{{c1::...}}`, sem `::dica`).',
      '- Remova TOPIC_SPOILER, evite imagens duplicadas no deck, preserve IDs originais (novos IDs só ao desmembrar/adicionar) e preserve `[sound:...]` (máx. 1 áudio/card).',
      '- Retorne APENAS o JSON array canônico atualizado para eu colar de volta no Cards-2.0.',
      '',
      '```json',
      jsonPayload,
      '```',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await navigator.clipboard.writeText(promptText);
      showStatus(
        `Pacote de ${cards.length} cards copiado para a área de transferência! Cole no Google AI Studio e depois cole o JSON retornado no painel de entrada.`,
        'success'
      );
    } catch {
      showStatus(
        'Não foi possível acessar a área de transferência do navegador; use o botão de download do JSON.',
        'error'
      );
    }
  }, [availableMediaNames, cards, deckKey, extractedMeta, showStatus]);

  return (
    <div className="min-h-screen flex flex-col bg-[#0B0F17] text-slate-100">
      <TopBar
        deckKey={deckKey}
        cardCount={cards.length}
        onDownloadJson={() => handleDownloadJson()}
        onCopyForAiStudio={() => void handleCopyForAiStudio()}
        onExportApkg={() => void handleExportApkg()}
        isExportingApkg={isExportingApkg}
      />

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <StepFlowNav
          hasInput={hasInput}
          hasMap={hasMap}
          hasCards={hasCards}
          isReadyToExport={isReadyToExport}
          activeStep={activeStep}
          onSelectStep={(step) => setManualStep(step)}
        />

        <GenerationProgressBanner progress={progress} onCancel={cancelGeneration} />

        {statusMessage && (
          <div
            role="status"
            className={`flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg border text-xs ${
              statusTone === 'error'
                ? 'bg-red-950/85 border-red-700 text-red-100'
                : statusTone === 'success'
                  ? 'bg-emerald-950/75 border-emerald-700 text-emerald-100'
                  : 'bg-slate-800/90 border-slate-700 text-slate-100'
            }`}
          >
            <span>{statusMessage}</span>
            <button
              type="button"
              onClick={() => setStatusMessage(null)}
              className="text-slate-300 hover:text-white underline shrink-0 cursor-pointer"
            >
              Fechar
            </button>
          </div>
        )}

        <InputPanel
          pdfs={pdfs}
          onAddPdfs={handleAddPdfs}
          onRemovePdf={handleRemovePdf}
          onClearPdfs={handleClearPdfs}
          extractedImagesCount={materialImages.length}
          onOpenPdfGallery={(tab) => openPdfGallery(null, tab || 'extracted')}
          localMediaAssets={localMediaAssets}
          onAddLocalMedia={handleAddLocalMedia}
          onClearLocalMedia={handleClearLocalMedia}
          rawJsonText={rawJsonText}
          onRawJsonChange={handleRawJsonChange}
          jsonError={jsonError}
          extractedMeta={extractedMeta}
          deckKey={deckKey}
          onDeckKeyChange={setDeckKey}
          selectedProfile={selectedProfile}
          onProfileChange={(val) => {
            setSelectedProfile(val);
            if (clinicalMap) {
              const effKey = deckKey.trim() || clinicalMap.deckKey || 'tema_clinico_internato';
              const nextProfile =
                val === 'auto'
                  ? inferDomainProfile(effKey, clinicalMap.themeTitle)
                  : val;
              setClinicalMap((prev) => (prev ? { ...prev, profile: nextProfile } : prev));
              showStatus(
                `Perfil atualizado para "${DOMAIN_PROFILE_CONFIGS[nextProfile].label}" preservando os ${clinicalMap.items.length} item(ns) do Mapa Clínico atual.`,
                'info'
              );
            }
          }}
          selectedModel={selectedModel}
          onModelChange={setSelectedModel}
          useGoogleSearch={useGoogleSearch}
          onToggleGoogleSearch={setUseGoogleSearch}
          onGenerateClinicalMap={() => void handleGenerateClinicalMap()}
          onAuditExistingDeck={() => void handleAuditExistingDeck()}
          onRecreateCanonicalDeck={() => void handleRecreateCanonicalDeck()}
          onRunFullPipeline={() => void handleRunFullPipeline()}
          onLoadGenericSample={handleLoadGenericSample}
          hasExistingCards={cards.length > 0}
          isGeneratingMap={isGeneratingMap}
          isAuditingDeck={isAuditingDeck}
          isGeneratingDeck={isGeneratingDeck}
          isRunningFullPipeline={isRunningFullPipeline}
          guidCount={Object.keys(guidRegistry.entries).length}
          onImportGuidRegistry={handleImportGuidRegistry}
          onExportGuidRegistry={exportGuidRegistryFile}
          isSelective={generationMode === 'selective'}
          selectivePanel={
            <LearningGapsPanel
              mode={generationMode}
              onModeChange={setGenerationMode}
              newCardLimit={newCardLimit}
              onNewCardLimitChange={setNewCardLimit}
              gaps={learningGaps}
              onGapsChange={setLearningGaps}
              usedQuestionIds={usedQuestionIds}
              disabled={isGeneratingMap || isGeneratingDeck || isRunningFullPipeline}
            />
          }
        />

        <ClinicalMapSection
          clinicalMap={clinicalMap}
          onToggleMapItem={handleToggleMapItem}
          onSetItemDestination={handleSetItemDestination}
          pendingMemorizeIds={pendingMemorizeIds}
          newCardLimit={newCardLimit}
          onToggleItemCardType={handleToggleItemCardType}
          onAddCustomMapItem={handleAddCustomMapItem}
          onDeepenGuidelines={(focusQuery) => void handleDeepenGuidelines(focusQuery)}
          isDeepeningGuidelines={isDeepeningGuidelines}
          onRecreateCanonicalDeck={() => void handleRecreateCanonicalDeck()}
          isGeneratingDeck={isGeneratingDeck}
        />

        <WozniakLinterDeck
          cards={cards}
          deckKey={deckKey}
          extractedMeta={extractedMeta}
          curationStats={curationStats}
          localMediaAssets={localMediaAssets}
          availableMediaNames={availableMediaNames}
          blockedImageFilenames={blockedImageFilenames}
          onBlockImageFilename={handleBlockImageFilename}
          onClearBlockedImages={handleClearBlockedImages}
          onRemoveMissingMediaFromCard={handleRemoveMissingMediaFromCard}
          onRemoveAllMissingMedia={handleRemoveAllMissingMedia}
          onAutoResolveMissingImages={() =>
            void autoResolveDeckMissingImages(cards, availableMediaNames)
          }
          onCancelAutoResolve={cancelAutoResolve}
          isAutoResolvingImages={isAutoResolvingImages}
          pdfExtractedImages={pdfExtractedImages}
          pdfCount={pdfs.length}
          onOpenPdfGallery={(cardId, tab) => openPdfGallery(cardId ?? null, tab || 'extracted')}
          deckAuditReport={deckAuditReport}
          onAuditExistingDeck={
            generationMode === 'full' ? () => void handleAuditExistingDeck() : undefined
          }
          isAuditingDeck={isAuditingDeck}
          finalVerificationReport={finalVerificationReport}
          onVerifyDeckAdequacy={() => void handleVerifyDeckAdequacy()}
          isVerifyingDeck={isVerifyingDeck}
          onSuggestVisualCards={() =>
            void suggestAndAttachVisualCards(
              cards,
              deckKey || extractedMeta.detectedDeckKey || 'internato_deck'
            )
          }
          onCancelSuggestVisuals={cancelSuggestVisuals}
          isSuggestingVisuals={isSuggestingVisuals}
          onOpenQuickReview={() => setIsQuickReviewOpen(true)}
          onSyncAnkiConnect={() => void handleSyncAnkiConnect()}
          isSyncingAnkiConnect={isSyncingAnkiConnect}
          onCurateAndRebalance={handleCurateAndRebalance}
          onUpdateCard={handleUpdateCard}
          onDeleteCard={handleDeleteCard}
          onAddNewCard={handleAddNewCard}
          onAutoRepairAllFlagged={() => void handleAutoRepairAllFlagged()}
          onAutoRepairSingleCard={handleAutoRepairSingleCard}
          onAutoRepairSingleCardWithAi={(cardId, targetField, fieldInstruction) =>
            void handleAutoRepairSingleCardWithAi(cardId, targetField, fieldInstruction)
          }
          repairingCardId={repairingCardId}
          onLoadGenericSample={handleLoadGenericSample}
          isRepairing={isRepairing}
          onDownloadJson={() => handleDownloadJson()}
          onDownloadOfflineBundle={() => void handleDownloadOfflineBundle()}
          onExportApkg={() => void handleExportApkg()}
          isExportingBundle={isExportingBundle}
          isExportingApkg={isExportingApkg}
          onRecreateCanonicalDeck={
            generationMode === 'full' ? () => void handleRecreateCanonicalDeck() : undefined
          }
          isGeneratingDeck={isGeneratingDeck}
          onAddMissingConceptsToMap={handleAddMissingConceptsToMap}
        />

        <QuickReviewModal
          isOpen={isQuickReviewOpen}
          onClose={() => setIsQuickReviewOpen(false)}
          cards={cards}
          deckKey={deckKey}
          localMediaAssets={localMediaAssets}
          onUpdateCard={handleUpdateCard}
          onExportApkg={() => void handleExportApkg()}
          onSyncAnkiConnect={() => void handleSyncAnkiConnect()}
          onDownloadJson={() => handleDownloadJson()}
          isExportingApkg={isExportingApkg}
          isSyncingAnkiConnect={isSyncingAnkiConnect}
        />

        <PdfGalleryModal
          open={pdfGalleryState.open}
          onClose={() => setPdfGalleryState((prev) => ({ ...prev, open: false }))}
          pdfs={pdfs}
          cards={cards}
          initialCardId={pdfGalleryState.cardId}
          initialTab={pdfGalleryState.tab}
          deckImageUsage={deckImageUsage}
          onAttachImageToCard={handleAttachFromPdfGallery}
          onSaveCroppedPdfImage={handleSaveCroppedPdfImage}
        />

        <ExportConfirmationModal
          pending={pendingExportConfirm}
          onConfirm={confirmPendingExport}
          onCancel={cancelPendingExport}
        />

        <DoctrineReferenceSection />
      </main>
    </div>
  );
}
