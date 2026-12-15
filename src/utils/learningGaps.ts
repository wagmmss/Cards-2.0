import type {
  CanonicalCard,
  ClinicalMapItem,
  ClinicalMapResponse,
  ExamReference,
  LearningDestination,
  LearningGap,
  LearningGapCause,
} from '../types/deck';

export const MAX_GAPS_PER_ROUND = 20;
export const MAX_CORE_SUGGESTIONS = 5;
export const DEFAULT_NEW_CARD_LIMIT = 10;
export const MAX_NEW_CARD_LIMIT = 20;
/** Sequência mínima de palavras idênticas para considerar que o card copiou a questão. */
const VERBATIM_RUN_WORDS = 12;

export const GAP_CAUSE_LABELS: Record<LearningGapCause, string> = {
  memory: 'Memória',
  confusion: 'Confusão',
  reasoning: 'Raciocínio',
  attention: 'Desatenção',
};

export const DESTINATION_LABELS: Record<LearningDestination, string> = {
  memorize: 'Memorizar',
  consult: 'Consultar/Praticar',
  known: 'Já domino',
};

export function clampNewCardLimit(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_NEW_CARD_LIMIT;
  return Math.min(n, MAX_NEW_CARD_LIMIT);
}

/** Só falhas de memória ou confusão viram card; raciocínio e desatenção pedem outro treino. */
export function isCardEligibleGap(gap: LearningGap): boolean {
  return gap.cause === 'memory' || gap.cause === 'confusion';
}

export function getEligibleGaps(gaps: LearningGap[]): LearningGap[] {
  return gaps.filter(isCardEligibleGap);
}

/** Identifica para quais lacunas o mapa foi montado, para detectar um mapa desatualizado. */
export function computeGapSignature(gaps: LearningGap[]): string {
  return getEligibleGaps(gaps)
    .map((g) => JSON.stringify([g.id, g.cause, g.topic.trim(), g.note.trim()]))
    .sort()
    .join('|');
}

function toText(value: unknown, maxLen: number): string {
  return String(value ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/** Valida o que chega do navegador e descarta tudo que não pode virar card. */
export function sanitizeGapsForPrompt(raw: unknown): LearningGap[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: LearningGap[] = [];
  for (const entry of raw as Array<Partial<LearningGap> | null>) {
    if (!entry || typeof entry !== 'object') continue;
    const id = toText(entry.id, 80);
    if (!id || seen.has(id)) continue;
    const gap: LearningGap = {
      id,
      source: entry.source === 'medquest' ? 'medquest' : 'manual',
      topic: toText(entry.topic, 160),
      note: toText(entry.note, 600),
      cause: entry.cause,
    };
    const q = entry.question;
    if (gap.source === 'medquest' && q && Number.isInteger(Number(q.questionId))) {
      gap.question = {
        questionId: Number(q.questionId),
        institution: toText(q.institution, 120),
        year: Number.isInteger(q.year) ? (q.year as number) : null,
        area: toText(q.area, 80),
        stem: toText(q.stem, 4500),
        alternatives: (Array.isArray(q.alternatives) ? q.alternatives : [])
          .slice(0, 6)
          .map((a) => ({ letter: toText(a?.letter, 2), text: toText(a?.text, 700) })),
        correctLetter: toText(q.correctLetter, 12),
        selectedLetter: toText(q.selectedLetter, 2),
        wrongCount: Math.max(1, Number(q.wrongCount) || 1),
        lastWrongAt: toText(q.lastWrongAt, 40),
        hasImage: Boolean(q.hasImage),
        recovered: Boolean(q.recovered),
        ...(q.firstCorrectAfterAt === null || typeof q.firstCorrectAfterAt === 'string'
          ? { firstCorrectAfterAt: q.firstCorrectAfterAt === null ? null : toText(q.firstCorrectAfterAt, 40) }
          : {}),
        ...(typeof q.recoveredSameSession === 'boolean'
          ? { recoveredSameSession: q.recoveredSameSession }
          : {}),
        ...(Array.isArray(q.imageUrls)
          ? {
              imageUrls: q.imageUrls.filter((url) =>
                typeof url === 'string' && /^(?:https?:\/\/|\/[^/])/i.test(url) &&
                !/question_explanation_images/i.test(url)
              ),
            }
          : {}),
        isDiscursive: Boolean(q.isDiscursive),
      };
      if (gap.question.isDiscursive) {
        Object.assign(gap.question, { alternatives: [], correctLetter: '', selectedLetter: '' });
      }
    }
    if (!isCardEligibleGap(gap) || (!gap.note && !gap.question)) continue;
    seen.add(id);
    out.push(gap);
  }
  return out;
}

export function formatGapsForPrompt(gaps: LearningGap[]): string {
  return JSON.stringify(
    gaps.map((g) => ({
      gapId: g.id,
      causa: g.cause === 'confusion' ? 'confusão entre opções' : 'falha de memória',
      tema: g.topic,
      ...(g.note ? { anotacaoDoEstudante: g.note } : {}),
      ...(g.question
        ? {
            questaoErrada: {
              enunciado: g.question.stem,
              ...(g.question.isDiscursive
                ? { tipo: 'discursiva, sem gabarito: use apenas os PDFs e as diretrizes' }
                : {
                    alternativas: g.question.alternatives,
                    gabarito: g.question.correctLetter,
                    marcada: g.question.selectedLetter,
                  }),
              acertouDepois: Boolean(g.question.recovered),
              vezesErrada: g.question.wrongCount,
              dependeDeImagemNaoEnviada: g.question.hasImage,
            },
          }
        : {}),
    })),
    null,
    1
  );
}

/**
 * Aplica as regras de seleção sem depender da obediência do modelo:
 * lacuna real → memorizar; sem lacuna, só P1 e no máximo MAX_CORE_SUGGESTIONS.
 * A IA nunca decide que o estudante já domina algo.
 */
export function normalizeSelectiveItems(
  rawItems: unknown,
  gaps: LearningGap[],
  idPrefix: string
): { items: ClinicalMapItem[]; uncoveredGapIds: string[] } {
  const knownGapIds = new Set(gaps.map((g) => g.id));
  const claimedGapIds = new Set<string>();
  let coreCount = 0;

  const items = (Array.isArray(rawItems) ? rawItems : [])
    .filter(
      (it): it is Record<string, unknown> =>
        Boolean(it && typeof it === 'object' && toText((it as ClinicalMapItem).concept, 10))
    )
    .map((it, idx): ClinicalMapItem => {
      const priority = (['P1', 'P2', 'P3', 'P4'] as const).find((p) => p === it.priority) || 'P3';
      const gapIds = Array.from(
        new Set((Array.isArray(it.gapIds) ? it.gapIds : []).map((id) => String(id)))
      ).filter((id) => knownGapIds.has(id) && !claimedGapIds.has(id));
      gapIds.forEach((id) => claimedGapIds.add(id));

      const isCore =
        gapIds.length === 0 &&
        it.destination === 'memorize' &&
        priority === 'P1' &&
        coreCount < MAX_CORE_SUGGESTIONS;
      if (isCore) coreCount++;
      const destination: LearningDestination =
        gapIds.length > 0 || isCore ? 'memorize' : 'consult';

      return {
        id: `${idPrefix}-${idx + 1}`,
        priority,
        subtopic: toText(it.subtopic, 120) || 'Subtema clínico',
        concept: toText(it.concept, 500),
        guidelineNote: toText(it.guidelineNote, 400),
        targetCardType: it.targetCardType === 'cloze' ? 'cloze' : 'basic',
        checked: destination === 'memorize',
        destination,
        destinationReason:
          destination === 'consult' && it.destination === 'memorize'
            ? 'Fora do núcleo inicial: não é um erro seu nem uma das prioridades P1 sugeridas.'
            : toText(it.destinationReason, 240),
        gapIds,
      };
    });

  return {
    items,
    uncoveredGapIds: gaps.map((g) => g.id).filter((id) => !claimedGapIds.has(id)),
  };
}

export function setItemDestination(
  item: ClinicalMapItem,
  destination: LearningDestination
): ClinicalMapItem {
  return { ...item, destination, checked: destination === 'memorize' };
}

/** Itens marcados para memorizar que ainda não têm card no baralho. */
export function getPendingMemorizeItems(
  map: ClinicalMapResponse | null,
  cards: Array<Pick<CanonicalCard, 'id'>>
): ClinicalMapItem[] {
  if (!map || map.mode !== 'selective') return [];
  const ids = new Set(cards.map((c) => Number(c.id)));
  return map.items.filter(
    (i) =>
      i.destination === 'memorize' && !(i.generatedCardId && ids.has(Number(i.generatedCardId)))
  );
}

function toWords(text: string): string[] {
  return toText(text.replace(/\{\{c\d+::([\s\S]*?)\}\}/g, '$1'), 20_000)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Detecta cópia literal de trecho longo do enunciado ou das alternativas. */
export function copiesSourceQuestion(
  card: { question?: unknown; answer?: unknown; hint?: unknown },
  gaps: LearningGap[]
): boolean {
  const sourceRuns = new Set<string>();
  for (const gap of gaps) {
    if (!gap.question) continue;
    for (const text of [gap.question.stem, ...gap.question.alternatives.map((a) => a.text)]) {
      const words = toWords(text);
      for (let i = 0; i + VERBATIM_RUN_WORDS <= words.length; i++) {
        sourceRuns.add(words.slice(i, i + VERBATIM_RUN_WORDS).join(' '));
      }
    }
  }
  if (sourceRuns.size === 0) return false;
  return [card.question, card.answer, card.hint].some((field) => {
    const words = toWords(String(field ?? ''));
    for (let i = 0; i + VERBATIM_RUN_WORDS <= words.length; i++) {
      if (sourceRuns.has(words.slice(i, i + VERBATIM_RUN_WORDS).join(' '))) return true;
    }
    return false;
  });
}

/** Rastreabilidade até a questão de origem (nunca vem da IA). */
export function buildExamRefs(gaps: LearningGap[]): ExamReference[] {
  const refs = new Map<number, ExamReference>();
  for (const { question } of gaps) {
    if (!question || refs.has(question.questionId)) continue;
    refs.set(question.questionId, {
      institution: question.institution || 'MedQuest',
      year: question.year,
      question_id: question.questionId,
      source: 'medquest',
    });
  }
  return [...refs.values()];
}

export function getMedquestQuestionIdsInDeck(cards: CanonicalCard[]): Set<number> {
  return new Set(
    cards.flatMap((c) =>
      (c.exam_refs || []).filter((r) => r.source === 'medquest').map((r) => Number(r.question_id))
    )
  );
}
