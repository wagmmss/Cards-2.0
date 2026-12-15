import { createHash } from 'node:crypto';
import type { CanonicalCard, ExtractedDeckMetadata, LearningGap } from '../src/types/deck';
import { copiesSourceQuestion } from '../src/utils/learningGaps';
import {
  curateAndRebalanceDeck, extractCardMediaReferences, extractMediaFromString, lintDeck,
  reconcileDeckIdsAndMedia, runInternatoSelfAudit, type DeckAuditWarning,
} from '../src/utils/wozniakLinter';
import { type AulaLotePlan, readExamRefs, readId, readList, readObject, readText } from './aulaPlan';

interface SnapshotNote {
  noteId: number;
  fields: Record<string, string>;
  tags: string[];
  canonicalId?: number;
  suspended: boolean;
}

interface ValidationIssue {
  code: string;
  message: string;
  cardId?: number;
  cardIds?: number[];
  ankiNoteId?: number;
  questionId?: number;
}

interface ExistingCard {
  noteId: number;
  original: CanonicalCard;
  card: CanonicalCard;
  hasExamRefsField: boolean;
  wasSuspended: boolean;
  suspended: boolean;
  updated: boolean;
  reactivated: boolean;
}

function planHash(plan: AulaLotePlan): string {
  const content = JSON.stringify(plan, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])) : value);
  return createHash('sha256').update(content).digest('hex');
}

function readSnapshotNote(value: unknown, path: string): SnapshotNote {
  const note = readObject(value, path);
  const fields = readObject(note.fields, `${path}.fields`);
  if (typeof note.suspended !== 'boolean') throw new Error(`${path}.suspended deve ser um booleano.`);
  return {
    noteId: readId(note.noteId, `${path}.noteId`),
    canonicalId: note.canonicalId === undefined ? undefined : readId(note.canonicalId, `${path}.canonicalId`),
    fields: Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, readText(value, `${path}.fields.${key}`, true)])),
    tags: readList(note.tags, `${path}.tags`, readText),
    suspended: note.suspended,
  };
}

function readContext(plan: AulaLotePlan, value: unknown): { notes: SnapshotNote[]; gaps: LearningGap[]; registered: Map<number, number> } {
  const registered = new Map<number, number>();
  if (value === undefined) {
    if (plan.expectedAnkiSnapshotHash) throw new Error('Informe --contexto para verificar expectedAnkiSnapshotHash.');
    return { notes: [], gaps: [], registered };
  }
  const context = readObject(value, 'contexto');
  const query = readObject(context.query, 'contexto.query');
  if (query.aulaTag !== plan.aulaTag || (query.deckName && query.deckName !== plan.deckName)) {
    throw new Error('A tag ou o deck do contexto diverge do lote.');
  }
  const anki = readObject(context.anki, 'contexto.anki');
  if (anki.status !== 'ok') throw new Error('O contexto precisa de um snapshot disponível do Anki para calcular o saldo.');
  if (anki.deckName && anki.deckName !== plan.deckName) throw new Error('O deck do snapshot do Anki diverge do lote.');
  if (plan.expectedAnkiSnapshotHash && plan.expectedAnkiSnapshotHash !== anki.snapshotHash) {
    throw new Error('O hash do snapshot do Anki diverge do valor esperado no lote.');
  }
  const notes = ['ativosNaAula', 'suspensosNaAula', 'outrosNoDeck'].flatMap((key) =>
    readList(anki[key], `contexto.anki.${key}`, readSnapshotNote)
  );
  const medquest = readObject(context.medquest, 'contexto.medquest');
  const gaps = ['bateriaAtual', 'historicoSubtema'].flatMap((key) => readList(medquest[key], `contexto.medquest.${key}`, (value, path) => {
    const gap = readObject(value, path);
    const q = readObject(gap.question, `${path}.question`);
    const questionId = readId(q.questionId, `${path}.question.questionId`);
    const stem = readText(q.stem, `${path}.question.stem`);
    const alternatives = readList(q.alternatives, `${path}.question.alternatives`, (value, path) => {
      const alt = readObject(value, path);
      return { letter: readText(alt.letter, `${path}.letter`, true), text: readText(alt.text, `${path}.text`, true) };
    });
    return { ...gap, question: { ...q, questionId, stem, alternatives } } as unknown as LearningGap;
  }));
  if (context.estadoAnterior !== undefined) {
    const state = readObject(context.estadoAnterior, 'contexto.estadoAnterior');
    const records = readObject(state.errosJaRegistrados, 'contexto.estadoAnterior.errosJaRegistrados');
    for (const [key, value] of Object.entries(records)) {
      const record = readObject(value, `estadoAnterior.errosJaRegistrados.${key}`);
      if (record.cardId === undefined || !['linked_card', 'created_card', 'updated_card'].includes(String(record.outcome))) continue;
      registered.set(readId(record.questionId, `triagem.${key}.questionId`), readId(record.cardId, `triagem.${key}.cardId`));
    }
  }
  return { notes, gaps, registered };
}

function fromSnapshot(note: SnapshotNote): CanonicalCard {
  const { Question = '', Answer = '', Topic = '', Hint = '' } = note.fields;
  const mode = note.fields.image_mode || note.fields.ImageMode;
  const refs = note.fields.exam_refs || note.fields.ExamRefs;
  const id = note.canonicalId ?? note.noteId;
  return {
    id, type: /\{\{c\d+::/i.test(Question) ? 'cloze' : 'basic',
    question: Question, answer: Answer, topic: Topic, hint: Hint, tags: note.tags,
    image_mode: mode === 'feedback' || mode === 'recognition' ? mode : /<img\b/i.test(Question) ? 'recognition' : undefined,
    exam_refs: refs ? readExamRefs(JSON.parse(refs), `card ${id}.exam_refs`) : undefined,
  };
}

function applyTags(card: CanonicalCard, add: string[] = [], remove: string[] = []): CanonicalCard {
  const tags = new Map(card.tags?.map((tag) => [tag.toLowerCase(), tag]));
  for (const tag of remove) tags.delete(tag.toLowerCase());
  for (const tag of add) if (!tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag);
  return { ...card, tags: [...tags.values()] };
}

function mediaReferences(card: CanonicalCard) {
  return extractCardMediaReferences({ ...card, hint: `${card.hint} ${card.answer} ${card.topic}` });
}

function compareMedia(original: CanonicalCard, card: CanonicalCard): string[] {
  const retained = new Set(mediaReferences(card).map((ref) => `${ref.kind}:${ref.sourceUrl}`));
  return [...new Set(mediaReferences(original)
    .filter((ref) => !retained.has(`${ref.kind}:${ref.sourceUrl}`)).map((ref) => ref.filename))];
}

function auditCards(cards: CanonicalCard[], metadata: ExtractedDeckMetadata, issues: ValidationIssue[]) {
  const { detectedDeckKey: deckKey, mediaTags } = metadata;
  const reconciled = reconcileDeckIdsAndMedia(cards, metadata, deckKey, { availableMediaNames: mediaTags, preserveLocalAudio: true });
  const curated = curateAndRebalanceDeck(reconciled, metadata, deckKey, null, {
    skipTemplateGapAdditions: true, availableMediaNames: mediaTags, preserveLocalAudio: true,
  }).cards;
  const output = new Map(curated.map((card) => [card.id, card]));
  for (const card of cards) {
    const processed = output.get(card.id);
    if (!processed) {
      issues.push({ code: 'CURADORIA_ALTEROU_CONJUNTO', cardId: card.id,
        message: 'A curadoria descartaria este card ou alteraria seu ID. Ajuste explicitamente o lote.' });
      continue;
    }
    const removed = compareMedia(card, processed);
    if (removed.length) issues.push({ code: 'CURADORIA_REMOVEU_MIDIA', cardId: card.id, message: `A curadoria removeria: ${removed.join(', ')}.` });
  }

  const lintIssues = new Map<string, DeckAuditWarning>();
  const selfAudits = [cards, curated].map((deck) => {
    const lint = lintDeck(deck, mediaTags, deckKey);
    for (const issue of lint.allIssues) {
      const key = JSON.stringify([issue.severity, issue.code, issue.cardId, issue.cardIds, issue.field, issue.src]);
      if (!lintIssues.has(key)) lintIssues.set(key, issue);
    }
    return runInternatoSelfAudit(deck, mediaTags, deckKey);
  });
  const multipleAudio = new Set(selfAudits.flatMap((audit) => audit.multiAudioCardIds));
  for (const card of cards) {
    if (mediaReferences(card).filter((ref) => ref.kind === 'audio').length > 1) multipleAudio.add(card.id);
  }
  for (const cardId of multipleAudio) {
    issues.push({ code: 'MULTIPLOS_AUDIOS', cardId, message: 'O card excede o limite de um áudio.' });
  }
  const avisos = [...lintIssues.values()];
  return {
    passed: selfAudits.every((audit) => audit.passed) && !multipleAudio.size,
    errorCount: avisos.filter((issue) => issue.severity === 'error').length,
    warningCount: avisos.filter((issue) => issue.severity === 'warning').length,
    issues: avisos,
  };
}

export function prepareAulaPlan(plan: AulaLotePlan, context?: unknown) {
  const { notes, gaps, registered } = readContext(plan, context);
  const { add, update, suspend, unsuspend, tagOnly } = plan.operations;
  const issues: ValidationIssue[] = [];
  const hasLesson = (card: CanonicalCard) => card.tags?.some((tag) => tag.toLowerCase() === plan.aulaTag) ?? false;
  const existing = new Map<number, ExistingCard>();
  for (const note of notes) {
    const card = fromSnapshot(note);
    const prior = existing.get(note.noteId);
    if (prior) {
      if (prior.original.id !== card.id) throw new Error(`A nota ${note.noteId} tem IDs diferentes no snapshot.`);
      continue;
    }
    existing.set(note.noteId, {
      noteId: note.noteId, original: card, card,
      hasExamRefsField: Object.hasOwn(note.fields, 'exam_refs') || Object.hasOwn(note.fields, 'ExamRefs'),
      wasSuspended: note.suspended, suspended: note.suspended, updated: false, reactivated: false,
    });
  }
  const originals = [...existing.values()].map((note) => note.original);
  for (const card of originals) {
    for (const ref of card.exam_refs ?? []) {
      if (ref.source === 'medquest') registered.set(ref.question_id, card.id);
    }
  }
  const originalIds = new Set(originals.map((card) => card.id));
  if (originalIds.size !== originals.length) throw new Error('Há IDs canônicos duplicados no snapshot do Anki.');
  const metadata: ExtractedDeckMetadata = {
    existingIds: [...originalIds], rawCards: originals, detectedDeckKey: plan.deckKey,
    mediaTags: [...new Set(originals.flatMap((card) =>
      [card.question, card.answer, card.hint, card.topic].flatMap(extractMediaFromString)))],
  };

  for (const [kind, operations] of Object.entries({ update, suspend, unsuspend, tagOnly })) {
    const seen = new Set<number>();
    for (const { ankiNoteId } of operations) {
      if (!existing.has(ankiNoteId)) issues.push({ code: 'NOTA_FORA_DO_SNAPSHOT', ankiNoteId,
        message: `A operação ${kind} exige a nota ${ankiNoteId} no snapshot do Anki.` });
      if (seen.has(ankiNoteId)) issues.push({ code: 'OPERACAO_DUPLICADA', ankiNoteId, message: `Operação ${kind} repetida.` });
      seen.add(ankiNoteId);
    }
  }
  const toSuspend = new Set(suspend.map((op) => op.ankiNoteId));
  for (const { ankiNoteId } of unsuspend) {
    if (toSuspend.has(ankiNoteId)) issues.push({ code: 'OPERACOES_CONFLITANTES', ankiNoteId, message: 'A nota tem suspensão e reativação no mesmo lote.' });
  }

  for (const { ankiNoteId, card, addTags, removeTags, allowMediaChange } of update) {
    const note = existing.get(ankiNoteId);
    if (!note) continue;
    if (note.original.id !== card.id || note.original.type !== card.type) {
      issues.push({ code: 'IDENTIDADE_ALTERADA', ankiNoteId, cardId: note.original.id,
        message: 'A atualização deve preservar o ID e o tipo da nota existente.' });
      continue;
    }
    const removed = compareMedia(note.original, card);
    if (removed.length && !allowMediaChange) issues.push({ code: 'MIDIA_REMOVIDA', ankiNoteId, cardId: card.id, message: `A atualização remove: ${removed.join(', ')}.` });
    const refs = [...(card.exam_refs ?? [])];
    for (const ref of note.original.exam_refs ?? []) {
      if (!refs.some((entry) => entry.question_id === ref.question_id && entry.source === ref.source)) refs.push(ref);
    }
    note.card = applyTags({ ...card, tags: note.original.tags, exam_refs: refs }, addTags, removeTags);
    note.updated = true;
  }
  for (const { ankiNoteId, addTags } of unsuspend) {
    const note = existing.get(ankiNoteId);
    if (!note) continue;
    note.card = applyTags(note.card, [...(addTags ?? []), plan.aulaTag]);
    note.suspended = false;
    note.reactivated = true;
  }
  for (const { ankiNoteId, addTags, removeTags } of tagOnly) {
    const note = existing.get(ankiNoteId);
    if (note) note.card = applyTags(note.card, addTags, removeTags);
  }
  const preserveSharedNotes: number[] = [];
  for (const { ankiNoteId } of suspend) {
    const note = existing.get(ankiNoteId);
    if (!note) continue;
    const otherLesson = [...(note.original.tags ?? []), ...(note.card.tags ?? [])]
      .some((tag) => tag.toLowerCase().startsWith('aula:') && tag.toLowerCase() !== plan.aulaTag);
    if (otherLesson) {
      note.card = applyTags(note.card, [], [plan.aulaTag]);
      preserveSharedNotes.push(ankiNoteId);
    } else note.suspended = true;
  }

  const tempIds = new Set<string>();
  const requestedNewIds = new Set<number>();
  for (const op of add) {
    if (tempIds.has(op.tempId)) issues.push({ code: 'TEMP_ID_DUPLICADO', message: `tempId repetido: ${op.tempId}.` });
    if (op.card.id && (originalIds.has(op.card.id) || requestedNewIds.has(op.card.id))) {
      issues.push({ code: 'ID_NOVO_DUPLICADO', cardId: op.card.id, message: 'Um novo card usa um ID já reservado.' });
    }
    tempIds.add(op.tempId);
    requestedNewIds.add(op.card.id);
    if (!op.tags.some((tag) => tag.toLowerCase() === plan.aulaTag)) {
      issues.push({ code: 'TAG_DA_AULA_AUSENTE', message: `O card ${op.tempId} precisa da tag ${plan.aulaTag} em operations.add.tags.` });
    }
  }
  const assigned = reconcileDeckIdsAndMedia(add.map((op) => op.card), metadata, plan.deckKey);
  for (const card of assigned) {
    if (!Number.isSafeInteger(card.id)) issues.push({ code: 'ID_NOVO_INVALIDO', message: 'Não foi possível atribuir um ID inteiro seguro ao novo card.' });
  }
  const additions = add.map((op, index) => ({ ...op,
    card: applyTags({ ...op.card, id: assigned[index].id, tags: [] }, op.tags),
  }));
  const activeAdditions = additions.filter((op) => !op.deferred && hasLesson(op.card));
  const byExistingId = new Map([...existing.values()].map((note) => [note.card.id, note]));
  const byAddedId = new Map<number, typeof additions[number]>();
  for (const [index, op] of additions.entries()) {
    byAddedId.set(op.card.id, op);
    if (add[index].card.id && !originalIds.has(add[index].card.id)) byAddedId.set(add[index].card.id, op);
  }

  let ativos_antes = 0;
  let suspensoes = 0;
  let reativacoes = 0;
  let entradasPorTag = 0;
  let saidasPorTag = 0;
  const active = new Map<number, CanonicalCard>();
  for (const note of existing.values()) {
    const before = !note.wasSuspended && hasLesson(note.original);
    const after = !note.suspended && hasLesson(note.card);
    if (before) ativos_antes++;
    if (after) active.set(note.card.id, note.card);
    if (before && !after) {
      suspensoes++;
      if (!note.suspended) saidasPorTag++;
    }
    if (!before && after) {
      if (note.wasSuspended) reativacoes++;
      else entradasPorTag++;
    }
  }
  for (const { card } of activeAdditions) active.set(card.id, card);
  const novos_ativos = entradasPorTag + activeAdditions.length;
  const excedentes = plan.targetMaxActive === undefined ? 0 : Math.max(0, active.size - plan.targetMaxActive);
  const activeByTempId = new Map(activeAdditions.map(({ tempId, card }) => [tempId, card]));
  const justified = new Set<number>();
  for (const item of plan.exceededJustification ?? []) {
    const ref = item.cardIdOrTempId;
    const card = typeof ref === 'number' ? active.get(ref) ?? byAddedId.get(ref)?.card : activeByTempId.get(ref);
    if (!card || !active.has(card.id) || justified.has(card.id)) {
      issues.push({ code: 'JUSTIFICATIVA_INVALIDA', message: `O identificador ${ref} deve apontar para um card ativo distinto.` });
    } else justified.add(card.id);
  }
  if (plan.targetMaxActive !== undefined && justified.size < excedentes) issues.push({ code: 'LIMITE_ATIVOS_EXCEDIDO',
    message: `Há ${active.size} ativos para um limite de ${plan.targetMaxActive}. Faltam ${excedentes - justified.size} justificativas individuais.` });

  for (const { ankiNoteId, coveredByCardId } of suspend) {
    if (coveredByCardId === undefined) continue;
    const cover = byAddedId.get(coveredByCardId)?.card ?? byExistingId.get(coveredByCardId)?.card;
    if (!cover || !active.has(cover.id) || existing.get(ankiNoteId)?.card.id === cover.id) {
      issues.push({ code: 'COBERTURA_INVALIDA', ankiNoteId, cardId: coveredByCardId, message: 'O card de cobertura precisa ser outro card ativo da aula.' });
    }
  }

  const gapById = new Map(gaps.map((gap) => [gap.question!.questionId, gap]));
  const triaged = new Set<number>();
  const verifySource = new Map<CanonicalCard, Set<number>>();
  const resolvedTriagemCardIds = new Map<number, number>();
  const checkedNewLinks = new Set<string>();
  const checkNewLink = (cardId: number, questionId: number) => {
    const key = `${cardId}:${questionId}`;
    if (checkedNewLinks.has(key)) return;
    checkedNewLinks.add(key);
    const prior = registered.get(questionId);
    if (prior !== undefined && prior !== cardId) {
      issues.push({ code: 'QUESTAO_JA_VINCULADA', cardId, questionId,
        message: `A questão já está vinculada ao card ${prior}. Reaproveite o ID registrado.` });
    } else registered.set(questionId, cardId);
  };
  const addSource = (card: CanonicalCard, questionId: number) => {
    const questions = verifySource.get(card) ?? new Set<number>();
    questions.add(questionId);
    verifySource.set(card, questions);
  };
  for (const entry of plan.triagemUpdates) {
    const { questionId, outcome, cardId } = entry;
    if (triaged.has(questionId)) issues.push({ code: 'TRIAGEM_DUPLICADA', questionId, message: 'A questão aparece mais de uma vez na triagem.' });
    triaged.add(questionId);
    if (outcome !== 'linked_card' && outcome !== 'created_card' && outcome !== 'updated_card') continue;
    const added = cardId === undefined ? undefined : byAddedId.get(cardId);
    const note = cardId === undefined ? undefined : byExistingId.get(cardId);
    const card = note?.card ?? (!added?.deferred ? added?.card : undefined);
    if (!card || (outcome === 'created_card' && !added) || (outcome === 'updated_card' && !note?.updated)) {
      issues.push({ code: 'TRIAGEM_SEM_CARD', cardId, questionId, message: `A triagem ${outcome} precisa apontar para o card correspondente no lote.` });
      continue;
    }
    const requiresCardExamRef = outcome !== 'linked_card' || !note || note.hasExamRefsField;
    if (
      requiresCardExamRef &&
      !card.exam_refs?.some((ref) => ref.question_id === questionId && (!ref.source || ref.source === 'medquest'))
    ) {
      issues.push({ code: 'EXAM_REF_AUSENTE', cardId: card.id, questionId, message: 'O card precisa registrar o question_id em exam_refs.' });
    }
    resolvedTriagemCardIds.set(questionId, card.id);
    if (outcome === 'created_card') checkNewLink(card.id, questionId);
    addSource(card, questionId);
  }
  const updatedNotes = [...existing.values()].filter((note) => note.updated);
  const edited = updatedNotes.map((note) => note.card);
  const checked = [...new Map([...active.values(), ...edited,
    ...[...existing.values()].filter((note) => note.reactivated).map((note) => note.card),
  ].map((card) => [card.id, card])).values()];
  for (const { card } of activeAdditions) {
    for (const ref of card.exam_refs ?? []) {
      if (ref.source === 'medquest') {
        checkNewLink(card.id, ref.question_id);
        addSource(card, ref.question_id);
      }
    }
  }
  for (const { card, original } of updatedNotes) {
    for (const ref of card.exam_refs ?? []) {
      if (ref.source !== 'medquest') continue;
      const existingRef = original.exam_refs?.some((entry) => entry.question_id === ref.question_id && entry.source === ref.source);
      if (!existingRef || gapById.has(ref.question_id)) addSource(card, ref.question_id);
    }
  }
  for (const [card, questions] of verifySource) {
    for (const questionId of questions) {
      const gap = gapById.get(questionId);
      if (!gap) issues.push({ code: 'QUESTAO_FORA_DO_CONTEXTO', cardId: card.id, questionId,
        message: 'Inclua a questão do MedQuest no contexto para verificar a origem e eventual cópia.' });
      else if (copiesSourceQuestion(card, [gap])) issues.push({ code: 'COPIA_DE_QUESTAO', cardId: card.id, questionId,
        message: 'O card reproduz um trecho do enunciado ou das alternativas do MedQuest.' });
    }
  }

  const audit = auditCards(checked, metadata, issues);
  const report = {
    valid: issues.length === 0 && audit.passed && audit.errorCount === 0 && audit.warningCount === 0,
    planHash: planHash(plan),
    aulaTag: plan.aulaTag,
    deckName: plan.deckName,
    contexto: context === undefined ? 'simulacao_sem_snapshot' : 'snapshot_informado',
    saldo: {
      ativos_antes, suspensoes, reativacoes, novos_ativos, ativos_depois: active.size, targetMaxActive: plan.targetMaxActive,
      saidasPorTag, entradasPorTag, novosCards: activeAdditions.length, excedentes, justificados: justified.size,
    },
    novosIds: additions.map(({ tempId, card, deferred }) => ({ tempId, cardId: card.id, deferred: Boolean(deferred) })),
    notasCompartilhadasComRemocaoDeTag: preserveSharedNotes,
    audit,
    issues,
  };
  return { report, existing, additions, resolvedTriagemCardIds };
}

export function validateAulaPlan(plan: AulaLotePlan, context?: unknown) {
  return prepareAulaPlan(plan, context).report;
}
