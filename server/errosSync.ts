import { sanitizeFsrsDeckKey } from '../src/utils/ankiConnectHelpers';
import {
  applyAnkiPlan,
  readAnkiOverview,
  readDeckAulaTags,
  readDeckSnapshot,
  type AnkiDeckSnapshot,
  type AnkiOverviewResult,
} from './ankiConnectClient';
import type { ApplyAnkiOptions } from './ankiPlanApply';
import { searchApostilas, type ApostilasMatches } from './apostilasIndex';
import {
  readAulaLotePlan,
  readId,
  readList,
  readObject,
  readText,
  type AulaLotePlan,
} from './aulaPlan';
import { validateAulaPlan } from './aulaValidation';
import {
  fetchMedquestErrorHistory,
  loadMedquestConfig,
  medquestLocalDate,
  parseMedquestAttemptTime,
  type MedquestConfig,
} from './medquestClient';
import { MEDQUEST_DECK_ROUTES, resolveDeckForGap, type DeckMatchResult } from './medquestDeckMap';
import { downloadQuestionImages } from './medquestImages';
import { readTriagemState, type TriagemErrorRecord, type TriagemStateFile } from './triagemState';
import type { LearningGap } from '../src/types/deck';

export type ErrosPendenteStatus = 'nao_catalogado' | 'reincidencia';

export interface ErroPendenteDetalhe {
  questionId: number;
  topic: string;
  area: string;
  status: ErrosPendenteStatus;
  matchReason: string;
  recovered: boolean;
  recoveredSameSession: boolean;
  wrongCount: number;
  lastWrongAt: string;
  triagemAnterior?: TriagemErrorRecord;
}

export interface ErrosDeckContext {
  deckName: string;
  deckKey: string;
  aulaTag: string;
  tema: string;
  generatedAt: string;
  query: {
    tema: string;
    subtemas: string[];
    area?: string;
    deckName: string;
    aulaTag: string;
  };
  materiais: ApostilasMatches;
  medquest: {
    status: 'ok';
    bateriaAtual: LearningGap[];
    historicoSubtema: LearningGap[];
    datasBateriasDisponiveis: Array<{ date: string; count: number }>;
    downloadedImages?: Record<number, string[]>;
  };
  anki: AnkiDeckSnapshot;
  estadoAnterior: {
    errosJaRegistrados: Record<string, TriagemErrorRecord>;
    aulaPendenteMedquest: boolean;
    cardsAdiados: Array<{ tempId: string; summary: string; aulaTag: string; savedAt: string }>;
  };
  errosDetalhes: ErroPendenteDetalhe[];
}

export interface SemDeckErroItem {
  questionId: number;
  topic: string;
  area: string;
  status: ErrosPendenteStatus;
  recovered: boolean;
  recoveredSameSession: boolean;
  wrongCount: number;
  lastWrongAt: string;
  candidateDecks: string[];
  materiais: ApostilasMatches;
  gap: LearningGap;
  triagemAnterior?: TriagemErrorRecord;
  downloadedImages?: string[];
}

export interface ErrosContextoPayload {
  version: 1;
  generatedAt: string;
  filters: {
    desde?: string;
    deck?: string;
    baixarImagens: boolean;
  };
  medquestStatus: 'ok' | 'error';
  medquestError?: string;
  ankiStatus: AnkiOverviewResult['status'];
  ankiError?: string;
  cargaGlobalAnki: {
    vencidosAntesDeHoje: number;
    previstosParaHoje: number;
  };
  resumo: {
    totalErrosMedquest: number;
    jaCatalogadosEmDia: number;
    novosNaoCatalogados: number;
    reincidencias: number;
    totalPendentes: number;
    comDeck: number;
    semDeck: number;
    decksAfetados: number;
  };
  decks: ErrosDeckContext[];
  semDeck: SemDeckErroItem[];
  extraSnapshots: Record<string, AnkiDeckSnapshot>;
}

export interface SemDeckReportado {
  questionId: number;
  topic: string;
  reason: string;
}

export interface ErrosLotePlan {
  version: 1;
  createdAt: string;
  mode: 'erros';
  decks: AulaLotePlan[];
  semDeckReportados?: SemDeckReportado[];
}

export interface ErrosSyncDeps {
  fetchMedquestErrorsAll: () => Promise<LearningGap[]>;
  readTriagemState: (path?: string) => Promise<TriagemStateFile>;
  readAnkiOverview: () => Promise<AnkiOverviewResult>;
  readDeckAulaTags: (deckName: string) => Promise<string[]>;
  readDeckSnapshot: typeof readDeckSnapshot;
  searchApostilas: typeof searchApostilas;
  downloadQuestionImages: typeof downloadQuestionImages;
  applyAnkiPlan: typeof applyAnkiPlan;
}

function defaultDeps(medquestConfig?: MedquestConfig): ErrosSyncDeps {
  return {
    fetchMedquestErrorsAll: () => fetchMedquestErrorHistory(medquestConfig ?? loadMedquestConfig(), {}),
    readTriagemState,
    readAnkiOverview,
    readDeckAulaTags,
    readDeckSnapshot,
    searchApostilas,
    downloadQuestionImages,
    applyAnkiPlan,
  };
}

function summarizeDates(gaps: LearningGap[]): Array<{ date: string; count: number }> {
  const byDate = new Map<string, number>();
  for (const gap of gaps) {
    const date = medquestLocalDate(gap.question?.lastWrongAt ?? '');
    if (date) byDate.set(date, (byDate.get(date) ?? 0) + 1);
  }
  return Array.from(byDate, ([date, count]) => ({ date, count })).sort((a, b) => b.date.localeCompare(a.date));
}

function classifyPendingError(
  gap: LearningGap,
  state: TriagemStateFile,
): { status: ErrosPendenteStatus; triagemAnterior?: TriagemErrorRecord } | null {
  const q = gap.question;
  if (!q) return null;
  const previous = state.errorsByQuestionId[String(q.questionId)];
  if (!previous) return { status: 'nao_catalogado' };

  const lastWrongMs = parseMedquestAttemptTime(q.lastWrongAt);
  const previousMs = Date.parse(previous.updatedAt);
  if (Number.isFinite(lastWrongMs) && Number.isFinite(previousMs) && lastWrongMs > previousMs) {
    return { status: 'reincidencia', triagemAnterior: previous };
  }
  return null;
}

function normalizeForMatch(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function splitTopicsForSearch(topics: string[]): string[] {
  const terms = new Set<string>();
  for (const topic of topics) {
    const cleaned = topic.replace(/[():/]/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleaned) terms.add(cleaned);
    for (const part of topic.split(/[,:/()]|\s+e\s+/i)) {
      const token = part.trim();
      if (token.length >= 4) terms.add(token);
    }
  }
  return [...terms];
}

export async function collectErrosContext(
  options: { desde?: string; deck?: string; baixarImagens?: boolean; statePath?: string } = {},
  customDeps?: Partial<ErrosSyncDeps>,
): Promise<ErrosContextoPayload> {
  const deps: ErrosSyncDeps = { ...defaultDeps(), ...customDeps };
  const now = new Date().toISOString();
  const baixarImagens = Boolean(options.baixarImagens);
  const deckFilterNorm = options.deck ? normalizeForMatch(options.deck) : '';

  const [state, overview] = await Promise.all([
    deps.readTriagemState(options.statePath),
    deps.readAnkiOverview(),
  ]);

  let allGaps: LearningGap[] = [];
  let medquestStatus: 'ok' | 'error' = 'ok';
  let medquestError: string | undefined;
  try {
    allGaps = await deps.fetchMedquestErrorsAll();
  } catch (error) {
    medquestStatus = 'error';
    medquestError = error instanceof Error && error.message !== 'fetch failed'
      ? error.message
      : 'Não foi possível conectar ao Turso para ler o MedQuest.';
  }

  const basePayload = (): ErrosContextoPayload => ({
    version: 1,
    generatedAt: now,
    filters: {
      ...(options.desde ? { desde: options.desde } : {}),
      ...(options.deck ? { deck: options.deck } : {}),
      baixarImagens,
    },
    medquestStatus,
    ...(medquestError ? { medquestError } : {}),
    ankiStatus: overview.status,
    ...(overview.error ? { ankiError: overview.error } : {}),
    cargaGlobalAnki: overview.cargaGlobal,
    resumo: {
      totalErrosMedquest: allGaps.length,
      jaCatalogadosEmDia: 0,
      novosNaoCatalogados: 0,
      reincidencias: 0,
      totalPendentes: 0,
      comDeck: 0,
      semDeck: 0,
      decksAfetados: 0,
    },
    decks: [],
    semDeck: [],
    extraSnapshots: {},
  });

  if (medquestStatus !== 'ok' || overview.status !== 'ok') {
    return basePayload();
  }

  // Pré-carrega tags `aula:*` apenas para decks folha novos que ainda não estão no mapa estático.
  const knownNormalizedLeaves = new Set(
    MEDQUEST_DECK_ROUTES.map((route) => normalizeForMatch(route.deckName.split('::').at(-1) ?? route.deckName)),
  );
  const aulaTagsByDeck = new Map<string, string[]>();
  const unmappedDecks = overview.leafDecks.filter(
    (deck) => !knownNormalizedLeaves.has(normalizeForMatch(deck.split('::').at(-1) ?? deck)),
  );
  await Promise.all(
    unmappedDecks.map(async (deck) => {
      aulaTagsByDeck.set(deck, await deps.readDeckAulaTags(deck));
    }),
  );

  interface PendingEntry {
    gap: LearningGap;
    status: ErrosPendenteStatus;
    triagemAnterior?: TriagemErrorRecord;
    match: DeckMatchResult;
  }

  let jaCatalogadosEmDia = 0;
  let novosNaoCatalogados = 0;
  let reincidencias = 0;
  const grouped = new Map<string, PendingEntry[]>();
  const unmappedEntries: PendingEntry[] = [];

  for (const gap of allGaps) {
    const classified = classifyPendingError(gap, state);
    if (!classified) {
      jaCatalogadosEmDia++;
      continue;
    }
    if (options.desde && medquestLocalDate(gap.question?.lastWrongAt ?? '') < options.desde) {
      continue;
    }

    const match = resolveDeckForGap(gap, overview.leafDecks, aulaTagsByDeck);
    if (deckFilterNorm) {
      const target = normalizeForMatch(match.deckName ?? '');
      if (!target.includes(deckFilterNorm)) continue;
    }

    if (classified.status === 'nao_catalogado') novosNaoCatalogados++;
    else reincidencias++;

    const entry: PendingEntry = { gap, status: classified.status, triagemAnterior: classified.triagemAnterior, match };
    if (match.matched && match.deckName && match.aulaTag) {
      const groupKey = `${match.deckName}\0${match.aulaTag}`;
      const list = grouped.get(groupKey) ?? [];
      list.push(entry);
      grouped.set(groupKey, list);
    } else {
      unmappedEntries.push(entry);
    }
  }

  const decks: ErrosDeckContext[] = [];
  for (const entries of grouped.values()) {
    const first = entries[0];
    const deckName = first.match.deckName!;
    const deckKey = first.match.deckKey!;
    const aulaTag = first.match.aulaTag!;
    const tema = first.match.tema!;
    const gaps = entries.map((entry) => entry.gap);
    const subtemas = [...new Set(gaps.map((gap) => gap.topic))];
    const area = gaps[0]?.question?.area;

    const [materiais, anki, downloadedImages] = await Promise.all([
      deps.searchApostilas({
        terms: [tema, ...splitTopicsForSearch(subtemas)],
        area,
        relatedTopic: deckName.split('::').at(-1) ?? tema,
      }),
      deps.readDeckSnapshot({ deckName, aulaTag }),
      baixarImagens ? deps.downloadQuestionImages(gaps) : Promise.resolve(undefined),
    ]);

    const questionIds = new Set(gaps.map((gap) => gap.question?.questionId));
    const errosJaRegistrados = Object.fromEntries(
      Object.entries(state.errorsByQuestionId).filter(
        ([, record]) => record.aulaTags.includes(aulaTag) || questionIds.has(record.questionId),
      ),
    );
    const cardsAdiados = state.deferredCards
      .filter((item) => item.aulaTag === aulaTag)
      .map(({ tempId, card, savedAt }) => ({
        tempId,
        summary: card.topic || card.question,
        aulaTag,
        savedAt,
      }));

    decks.push({
      deckName,
      deckKey,
      aulaTag,
      tema,
      generatedAt: now,
      query: { tema, subtemas, ...(area ? { area } : {}), deckName, aulaTag },
      materiais,
      medquest: {
        status: 'ok',
        bateriaAtual: gaps,
        historicoSubtema: [],
        datasBateriasDisponiveis: summarizeDates(gaps),
        ...(downloadedImages && Object.keys(downloadedImages).length > 0 ? { downloadedImages } : {}),
      },
      anki,
      estadoAnterior: {
        errosJaRegistrados,
        aulaPendenteMedquest: Object.hasOwn(state.pendingMedquestAulas, aulaTag),
        cardsAdiados,
      },
      errosDetalhes: entries.map(({ gap, status, triagemAnterior, match }) => ({
        questionId: gap.question!.questionId,
        topic: gap.topic,
        area: gap.question!.area,
        status,
        matchReason: match.matchReason,
        recovered: Boolean(gap.question!.recovered),
        recoveredSameSession: Boolean(gap.question!.recoveredSameSession),
        wrongCount: gap.question!.wrongCount,
        lastWrongAt: gap.question!.lastWrongAt,
        ...(triagemAnterior ? { triagemAnterior } : {}),
      })),
    });
  }

  decks.sort((a, b) => a.deckName.localeCompare(b.deckName, 'pt-BR') || a.aulaTag.localeCompare(b.aulaTag));

  const semDeckImages = baixarImagens && unmappedEntries.length > 0
    ? await deps.downloadQuestionImages(unmappedEntries.map((entry) => entry.gap))
    : {};

  const semDeck: SemDeckErroItem[] = await Promise.all(
    unmappedEntries.map(async ({ gap, status, triagemAnterior, match }) => {
      const q = gap.question!;
      const materiais = await deps.searchApostilas({
        terms: splitTopicsForSearch([gap.topic]),
        area: q.area,
        relatedTopic: gap.topic,
      });
      const imgs = semDeckImages[q.questionId];
      return {
        questionId: q.questionId,
        topic: gap.topic,
        area: q.area,
        status,
        recovered: Boolean(q.recovered),
        recoveredSameSession: Boolean(q.recoveredSameSession),
        wrongCount: q.wrongCount,
        lastWrongAt: q.lastWrongAt,
        candidateDecks: match.candidateDecks ?? [],
        materiais,
        gap,
        ...(triagemAnterior ? { triagemAnterior } : {}),
        ...(imgs?.length ? { downloadedImages: imgs } : {}),
      };
    }),
  );

  // Pré-carrega snapshots de decks candidatos para permitir alocação manual de itens de `semDeck`.
  const presentDecks = new Set(decks.map((d) => d.deckName));
  const extraDeckNames = [...new Set(semDeck.flatMap((item) => item.candidateDecks))].filter(
    (name) => !presentDecks.has(name),
  );
  const extraSnapshots: Record<string, AnkiDeckSnapshot> = {};
  await Promise.all(
    extraDeckNames.map(async (deckName) => {
      const route = MEDQUEST_DECK_ROUTES.find((entry) => entry.deckName === deckName);
      const aulaTag = route?.aulaTag ?? `aula:${sanitizeFsrsDeckKey(deckName.split('::').at(-1) ?? 'geral')}`;
      extraSnapshots[deckName] = await deps.readDeckSnapshot({ deckName, aulaTag });
    }),
  );

  return {
    version: 1,
    generatedAt: now,
    filters: {
      ...(options.desde ? { desde: options.desde } : {}),
      ...(options.deck ? { deck: options.deck } : {}),
      baixarImagens,
    },
    medquestStatus: 'ok',
    ankiStatus: 'ok',
    cargaGlobalAnki: overview.cargaGlobal,
    resumo: {
      totalErrosMedquest: allGaps.length,
      jaCatalogadosEmDia,
      novosNaoCatalogados,
      reincidencias,
      totalPendentes: novosNaoCatalogados + reincidencias,
      comDeck: decks.reduce((acc, item) => acc + item.errosDetalhes.length, 0),
      semDeck: semDeck.length,
      decksAfetados: decks.length,
    },
    decks,
    semDeck,
    extraSnapshots,
  };
}

export function readErrosLotePlan(value: unknown): ErrosLotePlan {
  const obj = readObject(value, 'lote');
  if (Object.hasOwn(obj, 'deckName') && Object.hasOwn(obj, 'operations')) {
    const single = readAulaLotePlan(obj);
    return {
      version: 1,
      createdAt: single.createdAt,
      mode: 'erros',
      decks: [single],
    };
  }
  const root = readObject(obj, 'lote', ['version', 'createdAt', 'mode', 'decks', 'semDeckReportados']);
  if (root.version !== 1) throw new Error('version deve ser 1.');
  const createdAt = readText(root.createdAt, 'createdAt');
  if (!/^\d{4}-\d{2}-\d{2}T/.test(createdAt) || !Number.isFinite(Date.parse(createdAt))) {
    throw new Error('createdAt deve ser uma data ISO.');
  }
  if (root.mode !== 'erros') throw new Error('mode deve ser "erros".');
  const decks = readList(root.decks, 'decks', (item) => readAulaLotePlan(item));
  const semDeckReportados = root.semDeckReportados === undefined
    ? undefined
    : readList(root.semDeckReportados, 'semDeckReportados', (item, at) => {
        const entry = readObject(item, at, ['questionId', 'topic', 'reason']);
        return {
          questionId: readId(entry.questionId, `${at}.questionId`),
          topic: readText(entry.topic, `${at}.topic`),
          reason: readText(entry.reason, `${at}.reason`),
        };
      });
  return { version: 1, createdAt, mode: 'erros', decks, semDeckReportados };
}

function collectReferencedQuestionIds(plan: AulaLotePlan): Set<number> {
  const ids = new Set<number>();
  for (const op of plan.triagemUpdates) ids.add(op.questionId);
  for (const op of plan.operations.add) {
    for (const ref of op.card.exam_refs ?? []) {
      if (!ref.source || ref.source === 'medquest') ids.add(ref.question_id);
    }
  }
  for (const op of plan.operations.update) {
    for (const ref of op.card.exam_refs ?? []) {
      if (!ref.source || ref.source === 'medquest') ids.add(ref.question_id);
    }
  }
  return ids;
}

function buildContextForDeckPlan(
  deckPlan: AulaLotePlan,
  context?: ErrosContextoPayload,
): ErrosDeckContext | undefined {
  if (!context) return undefined;
  const direct = context.decks.find(
    (entry) => entry.deckName === deckPlan.deckName && entry.aulaTag === deckPlan.aulaTag,
  ) ?? context.decks.find((entry) => entry.deckName === deckPlan.deckName);

  const referencedIds = collectReferencedQuestionIds(deckPlan);
  const semDeckGaps = context.semDeck
    .filter((item) => referencedIds.has(item.questionId))
    .map((item) => item.gap);

  if (direct) {
    if (semDeckGaps.length === 0 && direct.query.aulaTag === deckPlan.aulaTag) return direct;
    return {
      ...direct,
      aulaTag: deckPlan.aulaTag,
      query: { ...direct.query, aulaTag: deckPlan.aulaTag },
      medquest: {
        ...direct.medquest,
        bateriaAtual: [...direct.medquest.bateriaAtual, ...semDeckGaps],
      },
    };
  }

  const extraAnki = context.extraSnapshots?.[deckPlan.deckName];
  if (!extraAnki) return undefined;

  return {
    deckName: deckPlan.deckName,
    deckKey: deckPlan.deckKey,
    aulaTag: deckPlan.aulaTag,
    tema: deckPlan.deckName.split('::').at(-1) ?? deckPlan.deckKey,
    generatedAt: context.generatedAt,
    query: {
      tema: deckPlan.deckName.split('::').at(-1) ?? deckPlan.deckKey,
      subtemas: [],
      deckName: deckPlan.deckName,
      aulaTag: deckPlan.aulaTag,
    },
    materiais: { rootDir: '', fichasResumo: [], apoio: [], ambiguidades: [] },
    medquest: {
      status: 'ok',
      bateriaAtual: semDeckGaps,
      historicoSubtema: [],
      datasBateriasDisponiveis: summarizeDates(semDeckGaps),
    },
    anki: extraAnki,
    estadoAnterior: {
      errosJaRegistrados: {},
      aulaPendenteMedquest: false,
      cardsAdiados: [],
    },
    errosDetalhes: [],
  };
}

export interface ErrosValidationIssue {
  code: string;
  message: string;
  deckName?: string;
  aulaTag?: string;
  questionId?: number;
}

export function validateErrosPlan(plan: ErrosLotePlan, context?: ErrosContextoPayload) {
  const issues: ErrosValidationIssue[] = [];
  const deckReports: Array<{ deckName: string; aulaTag: string; report: ReturnType<typeof validateAulaPlan> }> = [];
  const seenKeys = new Set<string>();
  const triagedIds = new Set<number>();

  for (const deckPlan of plan.decks) {
    const key = `${deckPlan.deckName}\0${deckPlan.aulaTag}`;
    if (seenKeys.has(key)) {
      issues.push({
        code: 'LOTE_DUPLICADO_POR_DECK',
        deckName: deckPlan.deckName,
        aulaTag: deckPlan.aulaTag,
        message: `O deck ${deckPlan.deckName} (${deckPlan.aulaTag}) aparece repetido no lote.`,
      });
    }
    seenKeys.add(key);

    for (const entry of deckPlan.triagemUpdates) triagedIds.add(entry.questionId);

    const deckContext = buildContextForDeckPlan(deckPlan, context);
    if (context && !deckContext) {
      issues.push({
        code: 'DECK_FORA_DO_CONTEXTO',
        deckName: deckPlan.deckName,
        aulaTag: deckPlan.aulaTag,
        message: `Não foi encontrado snapshot de contexto para ${deckPlan.deckName} (${deckPlan.aulaTag}).`,
      });
      continue;
    }
    const report = validateAulaPlan(deckPlan, deckContext);
    deckReports.push({ deckName: deckPlan.deckName, aulaTag: deckPlan.aulaTag, report });
  }

  const newIdsByDeck = new Map<string, Set<number>>();
  for (const item of deckReports) {
    const used = newIdsByDeck.get(item.deckName) ?? new Set<number>();
    for (const added of item.report.novosIds) {
      if (used.has(added.cardId)) {
        issues.push({
          code: 'ID_NOVO_DUPLICADO_NO_DECK',
          deckName: item.deckName,
          aulaTag: item.aulaTag,
          message: `O novo card ID ${added.cardId} colidiu entre dois sub-lotes do mesmo deck ${item.deckName}. Informe IDs únicos explícitos.`,
        });
      }
      used.add(added.cardId);
    }
    newIdsByDeck.set(item.deckName, used);
  }

  if (context) {
    for (const deckCtx of context.decks) {
      for (const detail of deckCtx.errosDetalhes) {
        if (!triagedIds.has(detail.questionId)) {
          issues.push({
            code: 'ERRO_COM_DECK_NAO_TRIADO',
            deckName: deckCtx.deckName,
            aulaTag: deckCtx.aulaTag,
            questionId: detail.questionId,
            message: `A questão Q${detail.questionId} (${detail.topic}) tem deck mapeado, mas ficou sem entrada em triagemUpdates.`,
          });
        }
      }
    }

    const reportedSemDeck = new Set((plan.semDeckReportados ?? []).map((item) => item.questionId));
    for (const item of context.semDeck) {
      if (!triagedIds.has(item.questionId) && !reportedSemDeck.has(item.questionId)) {
        issues.push({
          code: 'ERRO_SEM_DECK_NAO_REPORTADO',
          questionId: item.questionId,
          message: `A questão Q${item.questionId} (${item.topic}) está sem deck e não foi nem alocada nem listada em semDeckReportados.`,
        });
      }
    }
  }

  const allDecksValid = deckReports.every((item) => item.report.valid);
  const valid = issues.length === 0 && allDecksValid;
  return {
    valid,
    totalDecks: plan.decks.length,
    totalNovosCards: deckReports.reduce((acc, item) => acc + item.report.saldo.novosCards, 0),
    totalAtualizacoes: plan.decks.reduce((acc, item) => acc + item.operations.update.length, 0),
    totalTriagens: plan.decks.reduce((acc, item) => acc + item.triagemUpdates.length, 0),
    semDeckReportados: plan.semDeckReportados?.length ?? 0,
    decks: deckReports,
    issues,
  };
}

export interface ApplyErrosOptions extends ApplyAnkiOptions {
  context?: ErrosContextoPayload;
}

export async function applyErrosPlan(
  inputPlan: ErrosLotePlan,
  options: ApplyErrosOptions,
  customDeps?: Partial<Pick<ErrosSyncDeps, 'readDeckSnapshot' | 'applyAnkiPlan'>>,
) {
  const deps = {
    readDeckSnapshot: customDeps?.readDeckSnapshot ?? readDeckSnapshot,
    applyAnkiPlan: customDeps?.applyAnkiPlan ?? applyAnkiPlan,
  };
  const plan = readErrosLotePlan(inputPlan);
  const dryRun = options.dryRun === true;
  if (!dryRun && options.confirmAnki !== true) {
    return { status: 'blocked' as const, dryRun, error: 'Use --confirmar-anki para autorizar a escrita.' };
  }

  const validation = validateErrosPlan(plan, options.context);
  if (!validation.valid) {
    return {
      status: 'blocked' as const,
      dryRun,
      validation,
      error: 'O lote multi-deck foi reprovado na validação.',
    };
  }

  if (!dryRun) {
    const missingHash = plan.decks.find((deckPlan) => !deckPlan.expectedAnkiSnapshotHash);
    if (missingHash) {
      return {
        status: 'blocked' as const,
        dryRun,
        validation,
        error: `O plano de ${missingHash.deckName} (${missingHash.aulaTag}) precisa de expectedAnkiSnapshotHash.`,
      };
    }

    // Confere conflito em todos os planos/decks antes de iniciar a primeira escrita.
    for (const deckPlan of plan.decks) {
      const live = await deps.readDeckSnapshot({ deckName: deckPlan.deckName, aulaTag: deckPlan.aulaTag });
      if (live.status !== 'ok' || !live.snapshotHash) {
        return {
          status: 'blocked' as const,
          dryRun,
          validation,
          error: live.error || `Não foi possível ler o snapshot de ${deckPlan.deckName}.`,
        };
      }
      if (live.snapshotHash !== deckPlan.expectedAnkiSnapshotHash) {
        return {
          status: 'conflict' as const,
          dryRun,
          validation,
          error: `O deck ${deckPlan.deckName} mudou no Anki desde a prévia.`,
        };
      }
    }
  }

  if (plan.decks.length === 0) {
    return {
      status: (dryRun ? 'dry-run' : 'applied') as 'dry-run' | 'applied',
      dryRun,
      validation,
      results: [],
      semDeckReportados: plan.semDeckReportados ?? [],
    };
  }

  const results: Array<{ deckName: string; aulaTag: string; result: Awaited<ReturnType<typeof applyAnkiPlan>> }> = [];
  const writtenDecks = new Set<string>();

  for (const deckPlan of plan.decks) {
    let execPlan = deckPlan;
    let execContext = buildContextForDeckPlan(deckPlan, options.context);

    // Se o mesmo deck já recebeu um lote anterior nesta rodada (ex.: subtemas diferentes do mesmo deck),
    // atualiza o snapshot esperado a partir do estado recém-aplicado por nós.
    if (!dryRun && writtenDecks.has(deckPlan.deckName)) {
      const refreshed = await deps.readDeckSnapshot({ deckName: deckPlan.deckName, aulaTag: deckPlan.aulaTag });
      if (refreshed.status !== 'ok' || !refreshed.snapshotHash) {
        return {
          status: 'partial' as const,
          dryRun,
          validation,
          results,
          error: refreshed.error || `Falha ao reler ${deckPlan.deckName} entre lotes da mesma rodada.`,
        };
      }
      execPlan = { ...deckPlan, expectedAnkiSnapshotHash: refreshed.snapshotHash };
      execContext = execContext
        ? { ...execContext, anki: refreshed }
        : {
            deckName: deckPlan.deckName,
            deckKey: deckPlan.deckKey,
            aulaTag: deckPlan.aulaTag,
            tema: deckPlan.deckName,
            generatedAt: new Date().toISOString(),
            query: { tema: deckPlan.deckName, subtemas: [], deckName: deckPlan.deckName, aulaTag: deckPlan.aulaTag },
            materiais: { rootDir: '', fichasResumo: [], apoio: [], ambiguidades: [] },
            medquest: { status: 'ok', bateriaAtual: [], historicoSubtema: [], datasBateriasDisponiveis: [] },
            anki: refreshed,
            estadoAnterior: { errosJaRegistrados: {}, aulaPendenteMedquest: false, cardsAdiados: [] },
            errosDetalhes: [],
          };
    }

    const result = await deps.applyAnkiPlan(execPlan, {
      dryRun,
      confirmAnki: options.confirmAnki,
      context: execContext,
      backupsDir: options.backupsDir,
      statePath: options.statePath,
    });
    results.push({ deckName: deckPlan.deckName, aulaTag: deckPlan.aulaTag, result });

    if (dryRun) {
      if (result.status !== 'dry-run') {
        return { status: result.status, dryRun, validation, results, error: result.error };
      }
      continue;
    }

    if (result.status !== 'applied') {
      return {
        status: (results.length === 1 && result.status === 'conflict' ? 'conflict' : 'partial') as 'conflict' | 'partial',
        dryRun,
        validation,
        results,
        error: result.error,
      };
    }
    writtenDecks.add(deckPlan.deckName);
  }

  return {
    status: (dryRun ? 'dry-run' : 'applied') as 'dry-run' | 'applied',
    dryRun,
    validation,
    results,
    semDeckReportados: plan.semDeckReportados ?? [],
  };
}
