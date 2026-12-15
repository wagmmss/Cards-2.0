import type { CanonicalCard, ExamReference } from '../src/types/deck';
import type { TriagemErrorRecord } from './triagemState';

interface TagChanges { addTags?: string[]; removeTags?: string[] }
interface NoteOperation { ankiNoteId: number }

export interface AulaLotePlan {
  version: 1;
  createdAt: string;
  aulaTag: string;
  deckName: string;
  deckKey: string;
  expectedAnkiSnapshotHash?: string;
  targetMaxActive?: number;
  exceededJustification?: Array<{ cardIdOrTempId: number | string; reason: string; tradeoffCandidate?: string }>;
  clinicalReview: {
    checkedSources: string[];
    pendingItems: Array<{ ref: string; reason: string }>;
  };
  operations: {
    add: Array<{ tempId: string; card: CanonicalCard; tags: string[]; deferred?: boolean }>;
    update: Array<NoteOperation & TagChanges & { card: CanonicalCard; reason: string; allowMediaChange?: boolean }>;
    suspend: Array<NoteOperation & { reason: string; coveredByCardId?: number }>;
    unsuspend: Array<NoteOperation & Pick<TagChanges, 'addTags'> & { reason: string }>;
    tagOnly: Array<NoteOperation & TagChanges>;
  };
  triagemUpdates: Array<{ questionId: number; outcome: TriagemErrorRecord['outcome']; cardId?: number; note?: string }>;
}

function invalid(path: string, expected: string): never {
  throw new Error(`${path} deve ser ${expected}.`);
}

export function readObject(value: unknown, path: string, keys?: string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'um objeto');
  const object = value as Record<string, unknown>;
  const unexpected = keys && Object.keys(object).find((key) => !keys.includes(key));
  if (unexpected) throw new Error(`${path}.${unexpected} é um campo desconhecido.`);
  return object;
}

export function readList<T>(value: unknown, path: string, read: (item: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) invalid(path, 'uma lista');
  return value.map((item, index) => read(item, `${path}[${index}]`));
}

export function readText(value: unknown, path: string, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) invalid(path, 'um texto válido');
  return value;
}

export function readId(value: unknown, path: string, min = 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) invalid(path, `um inteiro ≥ ${min}`);
  return value;
}

function optional<T>(value: unknown, path: string, read: (value: unknown, path: string) => T): T | undefined {
  return value === undefined ? undefined : read(value, path);
}

function readEnum<const T extends string>(value: unknown, path: string, values: readonly T[]): T {
  if (typeof value !== 'string' || !values.includes(value as T)) invalid(path, `um de ${values.join(', ')}`);
  return value as T;
}

function readTags(value: unknown, path: string): string[] {
  return readList(value, path, (item, at) => {
    const tag = readText(item, at);
    if (/\s/.test(tag)) invalid(at, 'uma tag sem espaços');
    return tag;
  });
}

export function readExamRefs(value: unknown, path: string): ExamReference[] {
  return readList(value, path, (item, at) => {
    const ref = readObject(item, at, ['institution', 'year', 'question_id', 'source']);
    return {
      institution: readText(ref.institution, `${at}.institution`),
      year: ref.year === null ? null : optional(ref.year, `${at}.year`, readId),
      question_id: readId(ref.question_id, `${at}.question_id`),
      source: optional(ref.source, `${at}.source`, readText),
    };
  });
}

function readCard(value: unknown, at: string, adding = false): CanonicalCard {
  const card = readObject(value, at, [
    'id', 'type', 'topic', 'question', 'answer', 'hint', 'tags', 'image_mode', 'exam_refs', 'last_synced_hash',
    'priority', 'deck_key',
  ]);
  return {
    id: readId(card.id, `${at}.id`, adding ? 0 : 1),
    type: readEnum(card.type, `${at}.type`, ['basic', 'cloze']),
    topic: readText(card.topic, `${at}.topic`),
    question: readText(card.question, `${at}.question`),
    answer: readText(card.answer, `${at}.answer`, true),
    hint: readText(card.hint, `${at}.hint`, true),
    tags: optional(card.tags, `${at}.tags`, readTags),
    image_mode: optional(card.image_mode, `${at}.image_mode`, (v, p) => readEnum(v, p, ['recognition', 'feedback'])),
    exam_refs: optional(card.exam_refs, `${at}.exam_refs`, readExamRefs),
    last_synced_hash: optional(card.last_synced_hash, `${at}.last_synced_hash`, readText),
    priority: optional(card.priority, `${at}.priority`, (v, p) => readEnum(v, p, ['P1', 'P2', 'P3', 'P4'])),
    deck_key: optional(card.deck_key, `${at}.deck_key`, readText),
  };
}

function readTagChanges(object: Record<string, unknown>, at: string): TagChanges {
  const addTags = optional(object.addTags, `${at}.addTags`, readTags);
  const removeTags = optional(object.removeTags, `${at}.removeTags`, readTags);
  if (addTags?.some((tag) => removeTags?.some((other) => other.toLowerCase() === tag.toLowerCase()))) {
    throw new Error(`${at} adiciona e remove a mesma tag.`);
  }
  return { addTags, removeTags };
}

export function readAulaLotePlan(value: unknown): AulaLotePlan {
  const plan = readObject(value, 'lote', [
    'version', 'createdAt', 'aulaTag', 'deckName', 'deckKey', 'expectedAnkiSnapshotHash', 'targetMaxActive',
    'exceededJustification', 'clinicalReview', 'operations', 'triagemUpdates',
  ]);
  if (plan.version !== 1) invalid('version', '1');
  const createdAt = readText(plan.createdAt, 'createdAt');
  if (!/^\d{4}-\d{2}-\d{2}T/.test(createdAt) || !Number.isFinite(Date.parse(createdAt))) invalid('createdAt', 'uma data ISO');
  const aulaTag = readText(plan.aulaTag, 'aulaTag');
  if (!/^aula:[a-z0-9_]+$/.test(aulaTag)) invalid('aulaTag', 'uma tag normalizada aula:<slug>');
  const deckKey = readText(plan.deckKey, 'deckKey');
  if (!/^[a-z0-9_]+$/.test(deckKey)) invalid('deckKey', 'um slug normalizado');
  const expectedAnkiSnapshotHash = optional(plan.expectedAnkiSnapshotHash, 'expectedAnkiSnapshotHash', readText);
  if (expectedAnkiSnapshotHash && !/^[a-f0-9]{64}$/.test(expectedAnkiSnapshotHash)) invalid('expectedAnkiSnapshotHash', 'um SHA-256 hexadecimal');
  const targetMaxActive = plan.targetMaxActive === undefined ? undefined : readId(plan.targetMaxActive, 'targetMaxActive', 0);

  const review = readObject(plan.clinicalReview, 'clinicalReview', ['checkedSources', 'pendingItems']);
  const ops = readObject(plan.operations, 'operations', ['add', 'update', 'suspend', 'unsuspend', 'tagOnly']);
  return {
    version: 1, createdAt, aulaTag, deckKey, targetMaxActive, expectedAnkiSnapshotHash,
    deckName: readText(plan.deckName, 'deckName'),
    exceededJustification: optional(plan.exceededJustification, 'exceededJustification', (v, p) => readList(v, p, (item, at) => {
      const entry = readObject(item, at, ['cardIdOrTempId', 'reason', 'tradeoffCandidate']);
      return {
        cardIdOrTempId: typeof entry.cardIdOrTempId === 'number'
          ? readId(entry.cardIdOrTempId, `${at}.cardIdOrTempId`) : readText(entry.cardIdOrTempId, `${at}.cardIdOrTempId`),
        reason: readText(entry.reason, `${at}.reason`),
        tradeoffCandidate: optional(entry.tradeoffCandidate, `${at}.tradeoffCandidate`, readText),
      };
    })),
    clinicalReview: {
      checkedSources: readList(review.checkedSources, 'clinicalReview.checkedSources', readText),
      pendingItems: readList(review.pendingItems, 'clinicalReview.pendingItems', (item, at) => {
        const detail = readObject(item, at, ['ref', 'reason']);
        return { ref: readText(detail.ref, `${at}.ref`), reason: readText(detail.reason, `${at}.reason`) };
      }),
    },
    operations: {
      add: readList(ops.add, 'operations.add', (item, at) => {
        const op = readObject(item, at, ['tempId', 'card', 'tags', 'deferred']);
        if (op.deferred !== undefined && typeof op.deferred !== 'boolean') invalid(`${at}.deferred`, 'um booleano');
        return {
          tempId: readText(op.tempId, `${at}.tempId`), card: readCard(op.card, `${at}.card`, true),
          tags: readTags(op.tags, `${at}.tags`), deferred: op.deferred as boolean | undefined,
        };
      }),
      update: readList(ops.update, 'operations.update', (item, at) => {
        const op = readObject(item, at, ['ankiNoteId', 'card', 'reason', 'addTags', 'removeTags', 'allowMediaChange']);
        if (op.allowMediaChange !== undefined && typeof op.allowMediaChange !== 'boolean') {
          invalid(`${at}.allowMediaChange`, 'um booleano');
        }
        return {
          ankiNoteId: readId(op.ankiNoteId, `${at}.ankiNoteId`), card: readCard(op.card, `${at}.card`),
          reason: readText(op.reason, `${at}.reason`), allowMediaChange: op.allowMediaChange as boolean | undefined,
          ...readTagChanges(op, at),
        };
      }),
      suspend: readList(ops.suspend, 'operations.suspend', (item, at) => {
        const op = readObject(item, at, ['ankiNoteId', 'reason', 'coveredByCardId']);
        return {
          ankiNoteId: readId(op.ankiNoteId, `${at}.ankiNoteId`), reason: readText(op.reason, `${at}.reason`),
          coveredByCardId: optional(op.coveredByCardId, `${at}.coveredByCardId`, readId),
        };
      }),
      unsuspend: readList(ops.unsuspend, 'operations.unsuspend', (item, at) => {
        const op = readObject(item, at, ['ankiNoteId', 'reason', 'addTags']);
        return {
          ankiNoteId: readId(op.ankiNoteId, `${at}.ankiNoteId`), reason: readText(op.reason, `${at}.reason`),
          addTags: optional(op.addTags, `${at}.addTags`, readTags),
        };
      }),
      tagOnly: readList(ops.tagOnly, 'operations.tagOnly', (item, at) => {
        const op = readObject(item, at, ['ankiNoteId', 'addTags', 'removeTags']);
        return { ankiNoteId: readId(op.ankiNoteId, `${at}.ankiNoteId`), ...readTagChanges(op, at) };
      }),
    },
    triagemUpdates: readList(plan.triagemUpdates, 'triagemUpdates', (item, at) => {
      const entry = readObject(item, at, ['questionId', 'outcome', 'cardId', 'note']);
      return {
        questionId: readId(entry.questionId, `${at}.questionId`),
        outcome: readEnum(entry.outcome, `${at}.outcome`, ['linked_card', 'created_card', 'updated_card', 'practice', 'consult', 'ignored', 'deferred']),
        cardId: optional(entry.cardId, `${at}.cardId`, readId), note: optional(entry.note, `${at}.note`, readText),
      };
    }),
  };
}
