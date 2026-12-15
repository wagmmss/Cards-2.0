import { createHash } from 'node:crypto';
import { buildAnkiConnectFsrsTag, extractAudioRefsFromHtml, sanitizeFsrsDeckKey } from '../src/utils/ankiConnectHelpers';
import type { AulaLotePlan } from './aulaPlan';
import { AnkiActionRejectedError, executeAnkiPlan, type ApplyAnkiOptions } from './ankiPlanApply';

const DEFAULT_URL = 'http://127.0.0.1:8765';
const TIMEOUT_MS = 5_000;
type ReadAction = 'findCards' | 'findNotes' | 'notesInfo' | 'cardsInfo' | 'deckNames' | 'modelFieldNames' | 'getReviewsOfCards' | 'getMediaFilesNames';
type WriteAction = 'updateNoteFields' | 'addNote' | 'addTags' | 'removeTags' | 'suspend' | 'unsuspend' | 'storeMediaFile';
export type AnkiInvoker = <R>(action: ReadAction | WriteAction, params: Record<string, unknown>) => Promise<R>;

interface AnkiNoteInfo {
  noteId: number;
  cards: number[];
  fields: Record<string, { value: string }>;
  tags: string[];
}

interface AnkiCardInfo {
  cardId: number;
  deckName: string;
  queue: number;
  lapses: number;
  reps: number;
  interval: number;
}

export interface AnkiNoteSnapshot {
  noteId: number;
  cardIds: number[];
  fields: Record<string, string>;
  tags: string[];
  /** Nota suspensa quando todos os seus cartões estão suspensos. */
  suspended: boolean;
  cards: Array<Omit<AnkiCardInfo, 'queue'> & { suspended: boolean }>;
  canonicalId?: number;
  audioRefs: string[];
}

export interface AnkiDeckSnapshot {
  status: 'ok' | 'unavailable' | 'error';
  error?: string;
  deckName?: string;
  snapshotHash?: string;
  carga: {
    vencidosAntesDeHoje: number;
    previstosParaHoje: number;
    vencidosAntesDeHojeNoDeck: number;
    previstosParaHojeNoDeck: number;
    alertaAcumulo: boolean;
  };
  ativosNaAula: AnkiNoteSnapshot[];
  suspensosNaAula: AnkiNoteSnapshot[];
  outrosNoDeck: AnkiNoteSnapshot[];
  backupRecords?: { notes: AnkiNoteInfo[]; cards: AnkiCardInfo[] };
}

class AnkiUnavailableError extends Error {}

async function invoke<R>(action: ReadAction | WriteAction, params: Record<string, unknown>): Promise<R> {
  const url = new URL(process.env.ANKI_CONNECT_URL || DEFAULT_URL);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Endereço do AnkiConnect inválido.');

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, version: 6, params }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new AnkiUnavailableError('AnkiConnect inacessível. Verifique se o Anki está aberto e o complemento está ativo.');
  }
  if (!response.ok) throw new Error(`AnkiConnect respondeu com HTTP ${response.status}.`);
  const reply = await response.json() as { result?: R; error?: unknown };
  if (reply.error || reply.result === undefined) {
    const detail = typeof reply.error === 'string' ? ` ${reply.error}` : '';
    throw new AnkiActionRejectedError(`O AnkiConnect recusou ${action}.${detail}`);
  }
  return reply.result;
}

function exactSearchValue(value: string): string {
  return `"${value.replace(/[\\"*_%]/g, '\\$&')}"`;
}

function findCanonicalId(tags: string[], deckName: string | undefined): number | undefined {
  const deckKeys = deckName ? [deckName, deckName.split('::').at(-1)!].map(sanitizeFsrsDeckKey) : [];
  const ids = new Set<number>();
  for (const tag of tags) {
    const match = /^fsrs_id:([a-z0-9_]+):(\d+)$/i.exec(tag);
    if (!match) continue;
    const id = Number(match[2]);
    if (!Number.isSafeInteger(id)) continue;
    if (deckKeys.some((key) => buildAnkiConnectFsrsTag(key, id) === tag.toLowerCase())) return id;
    ids.add(id);
  }
  return ids.size === 1 ? ids.values().next().value : undefined;
}

export async function readDeckSnapshot(options: {
  deckName?: string;
  aulaTag: string;
  backlogThreshold?: number;
  includeBackupRecords?: boolean;
  additionalNoteIds?: number[];
}): Promise<AnkiDeckSnapshot> {
  const { deckName, aulaTag, backlogThreshold = 15 } = options;
  const empty: AnkiDeckSnapshot = {
    status: 'ok', deckName,
    carga: {
      vencidosAntesDeHoje: 0,
      previstosParaHoje: 0,
      vencidosAntesDeHojeNoDeck: 0,
      previstosParaHojeNoDeck: 0,
      alertaAcumulo: false,
    },
    ativosNaAula: [], suspensosNaAula: [], outrosNoDeck: [],
  };

  try {
    const tagQuery = `tag:${exactSearchValue(aulaTag)}`;
    const query = deckName ? `(${tagQuery} OR deck:${exactSearchValue(deckName)})` : tagQuery;
    const [noteIds, overdue, today] = await Promise.all([
      invoke<number[]>('findNotes', { query }),
      invoke<number[]>('findCards', { query: 'prop:due<0 -is:suspended' }),
      invoke<number[]>('findCards', { query: 'prop:due=0 -is:suspended' }),
    ]);
    const notes: AnkiNoteSnapshot[] = [];
    const requested = [...new Set([...noteIds, ...(options.additionalNoteIds ?? [])])];
    const backupRecords: AnkiDeckSnapshot['backupRecords'] = options.includeBackupRecords ? { notes: [], cards: [] } : undefined;
    for (let start = 0; start < requested.length; start += 100) {
      const idsToRead = requested.slice(start, start + 100);
      const batch = await invoke<AnkiNoteInfo[]>('notesInfo', { notes: idsToRead });
      if (batch.length !== idsToRead.length || batch.some((note) => !note.cards)) {
        throw new Error('O Anki mudou durante a leitura das notas.');
      }
      const ids = batch.flatMap((note) => note.cards);
      const cards = ids.length > 0 ? await invoke<AnkiCardInfo[]>('cardsInfo', { cards: ids }) : [];
      backupRecords?.notes.push(...batch);
      backupRecords?.cards.push(...cards);
      const byId = new Map(cards.map((card) => [card.cardId, card]));

      for (const note of batch) {
        const cardIds = [...note.cards].sort((a, b) => a - b);
        const noteCards = cardIds.map((id) => {
          const card = byId.get(id);
          if (!card || typeof card.queue !== 'number') throw new Error('O Anki não retornou o estado de todos os cartões.');
          const { cardId, deckName, queue, lapses, reps, interval } = card;
          return { cardId, deckName, lapses, reps, interval, suspended: queue === -1 };
        });
        const fields = Object.fromEntries(Object.keys(note.fields).sort().map((key) => [key, note.fields[key].value]));
        const tags = [...note.tags].sort();
        const audioRefs = [...new Set(Object.values(fields).flatMap((field) =>
          extractAudioRefsFromHtml(field).audioItems.map((audio) => audio.filename)
        ))];
        notes.push({
          noteId: note.noteId, cardIds, fields, tags, cards: noteCards, audioRefs,
          suspended: noteCards.length > 0 && noteCards.every((card) => card.suspended),
          canonicalId: findCanonicalId(tags, deckName),
        });
      }
    }

    notes.sort((a, b) => a.noteId - b.noteId);
    const snapshotHash = hashAnkiNotes(notes);
    const inLesson = (note: AnkiNoteSnapshot) => note.tags.some((tag) => tag.toLowerCase() === aulaTag.toLowerCase());
    const overdueSet = new Set(overdue);
    const todaySet = new Set(today);
    let vencidosAntesDeHojeNoDeck = 0;
    let previstosParaHojeNoDeck = 0;
    for (const note of notes) {
      for (const card of note.cards) {
        if (card.suspended) continue;
        if (overdueSet.has(card.cardId)) vencidosAntesDeHojeNoDeck++;
        if (todaySet.has(card.cardId)) previstosParaHojeNoDeck++;
      }
    }
    return {
      ...empty,
      snapshotHash,
      ...(backupRecords ? { backupRecords } : {}),
      carga: {
        vencidosAntesDeHoje: overdue.length,
        previstosParaHoje: today.length,
        vencidosAntesDeHojeNoDeck,
        previstosParaHojeNoDeck,
        alertaAcumulo: backlogThreshold === 0 ? overdue.length > 0 : overdue.length >= backlogThreshold,
      },
      ativosNaAula: notes.filter((note) => inLesson(note) && !note.suspended),
      suspensosNaAula: notes.filter((note) => inLesson(note) && note.suspended),
      outrosNoDeck: notes.filter((note) => !inLesson(note)),
    };
  } catch (error) {
    return {
      ...empty,
      status: error instanceof AnkiUnavailableError ? 'unavailable' : 'error',
      error: error instanceof URIError || error instanceof TypeError || error instanceof SyntaxError
        ? 'Configuração ou resposta do AnkiConnect inválida.'
        : error instanceof Error ? error.message : 'Falha ao ler o AnkiConnect.',
    };
  }
}

function hashAnkiNotes(notes: AnkiNoteSnapshot[]): string {
  const content = [...notes].sort((a, b) => a.noteId - b.noteId).map(({ noteId, fields, tags, cards }) => [
    noteId, Object.fromEntries(Object.keys(fields).sort().map((key) => [key, fields[key]])), [...tags].sort(),
    [...cards].sort((a, b) => a.cardId - b.cardId).map(({ cardId, suspended }) => [cardId, suspended]),
  ]);
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

export function applyAnkiPlan(plan: AulaLotePlan, options: ApplyAnkiOptions) {
  return executeAnkiPlan(plan, options, { invoke, readDeckSnapshot, hashAnkiNotes });
}

export interface AnkiOverviewResult {
  status: 'ok' | 'unavailable' | 'error';
  error?: string;
  allDecks: string[];
  leafDecks: string[];
  cargaGlobal: {
    vencidosAntesDeHoje: number;
    previstosParaHoje: number;
  };
}

const IGNORED_EMPTY_DEFAULT_DECKS = new Set(['padrão', 'padrao', 'default']);

/** Lista os decks folha da coleção e a carga global atual do Anki (somente leitura). */
export async function readAnkiOverview(): Promise<AnkiOverviewResult> {
  const empty: AnkiOverviewResult = {
    status: 'ok',
    allDecks: [],
    leafDecks: [],
    cargaGlobal: { vencidosAntesDeHoje: 0, previstosParaHoje: 0 },
  };
  try {
    const [allDecks, overdue, today] = await Promise.all([
      invoke<string[]>('deckNames', {}),
      invoke<number[]>('findCards', { query: 'prop:due<0 -is:suspended' }),
      invoke<number[]>('findCards', { query: 'prop:due=0 -is:suspended' }),
    ]);
    const leafDecks = allDecks
      .filter((deck) => {
        if (IGNORED_EMPTY_DEFAULT_DECKS.has(deck.toLowerCase())) return false;
        return !allDecks.some((other) => other.startsWith(`${deck}::`));
      })
      .sort((a, b) => a.localeCompare(b, 'pt-BR'));
    return {
      status: 'ok',
      allDecks,
      leafDecks,
      cargaGlobal: { vencidosAntesDeHoje: overdue.length, previstosParaHoje: today.length },
    };
  } catch (error) {
    return {
      ...empty,
      status: error instanceof AnkiUnavailableError ? 'unavailable' : 'error',
      error: error instanceof URIError || error instanceof TypeError || error instanceof SyntaxError
        ? 'Configuração ou resposta do AnkiConnect inválida.'
        : error instanceof Error ? error.message : 'Falha ao ler o AnkiConnect.',
    };
  }
}

/** Lê apenas as tags `aula:*` já presentes em um deck específico do Anki. */
export async function readDeckAulaTags(deckName: string): Promise<string[]> {
  const noteIds = await invoke<number[]>('findNotes', { query: `deck:${exactSearchValue(deckName)}` });
  if (noteIds.length === 0) return [];
  const tags = new Set<string>();
  for (let start = 0; start < noteIds.length; start += 100) {
    const batch = await invoke<AnkiNoteInfo[]>('notesInfo', { notes: noteIds.slice(start, start + 100) });
    for (const note of batch) {
      for (const tag of note.tags ?? []) {
        if (tag.toLowerCase().startsWith('aula:')) tags.add(tag);
      }
    }
  }
  return [...tags].sort();
}
