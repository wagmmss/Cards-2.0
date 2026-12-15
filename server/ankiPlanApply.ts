import { createHash } from 'node:crypto';
import { appendFile, mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CanonicalCard } from '../src/types/deck';
import {
  buildAnkiConnectFsrsTag,
  convertFieldHtmlForAnkiConnect,
  extractBase64FromDataUri,
} from '../src/utils/ankiConnectHelpers';
import type { AnkiDeckSnapshot, AnkiInvoker, AnkiNoteSnapshot, readDeckSnapshot } from './ankiConnectClient';
import { readAulaLotePlan, readObject, type AulaLotePlan } from './aulaPlan';
import { prepareAulaPlan } from './aulaValidation';
import { readResponseBufferWithLimit, safeFetchWithRedirectValidation } from './httpFetch';
import { getLocalMediaIndex, resolveSafeLocalMediaPath } from './localMediaIndex';
import { isExplanationImagePath } from './medquestClient';
import { readTriagemState, writeTriagemState, type TriagemStateFile } from './triagemState';

const BACKUPS_DIR = fileURLToPath(new URL('../data/backups/', import.meta.url));
const IMAGE_CACHE_DIR = resolve(fileURLToPath(new URL('../data/cache_imagens/', import.meta.url)));
const BASIC_MODEL = 'Med_Basic_Inverted_v2';
const CLOZE_MODEL = 'Med_Cloze_Inverted_v2';
const MIME_TO_EXT = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/jpg', 'jpg'],
  ['image/webp', 'webp'], ['image/gif', 'gif'], ['image/svg+xml', 'svg'],
]);

export class AnkiActionRejectedError extends Error {}

export interface ApplyAnkiOptions {
  dryRun: boolean;
  confirmAnki?: boolean;
  context?: unknown;
  backupsDir?: string;
  statePath?: string;
}

interface Access {
  invoke: AnkiInvoker;
  readDeckSnapshot: typeof readDeckSnapshot;
  hashAnkiNotes: (notes: AnkiNoteSnapshot[]) => string;
}

type Step =
  | { action: 'storeMediaFile'; filename: string; dataBase64: string; bytes: number }
  | { action: 'updateNoteFields'; noteId: number; fields: Record<string, string> }
  | { action: 'addNote'; tempId: string; cardId: number; fields: Record<string, string>; tags: string[]; modelName: string; fsrsTag: string }
  | { action: 'addTags' | 'removeTags'; noteId: number; tags: string[] }
  | { action: 'suspend' | 'unsuspend'; noteId: number; cardIds: number[] };

type Progress = {
  seq: number;
  action: Step['action'];
  noteId?: number;
  tempId?: string;
  filename?: string;
  bytes?: number;
  fields?: string[];
  tags?: string[];
  cardIds?: number[];
  status: 'pendente' | 'em_andamento' | 'confirmado' | 'falhou' | 'incerto';
  error?: string;
};

type Preparation = ReturnType<typeof prepareAulaPlan>;

interface ApplyAnkiResult {
  status: 'blocked' | 'conflict' | 'dry-run' | 'partial' | 'applied';
  dryRun: boolean;
  validation?: Preparation['report'];
  backupPath?: string;
  journalPath?: string;
  progress?: Progress[];
  snapshotHash?: string;
  changedNotes?: ReturnType<typeof noteChanges>;
  verification?: ReturnType<typeof postCheck>;
  adiados?: string[];
  triagem?: AulaLotePlan['triagemUpdates'];
  error?: string;
}

function notesIn(snapshot: AnkiDeckSnapshot): AnkiNoteSnapshot[] {
  return [...snapshot.ativosNaAula, ...snapshot.suspensosNaAula, ...snapshot.outrosNoDeck];
}

function noteChanges(before: AnkiNoteSnapshot[], after: AnkiNoteSnapshot[], hash: Access['hashAnkiNotes']) {
  const old = new Map(before.map((note) => [note.noteId, note]));
  const current = new Map(after.map((note) => [note.noteId, note]));
  return [...new Set([...old.keys(), ...current.keys()])].sort((a, b) => a - b).flatMap((noteId) => {
    const previous = old.get(noteId);
    const next = current.get(noteId);
    if (!previous) return [{ noteId, tipo: 'adicionada' }];
    if (!next) return [{ noteId, tipo: 'removida' }];
    const moved = previous.cards.some((card, index) => card.deckName !== next.cards[index]?.deckName);
    return moved || hash([previous]) !== hash([next]) ? [{ noteId, tipo: 'alterada' }] : [];
  });
}

interface PendingMedia {
  filename: string;
  dataBase64: string;
  bytes: number;
}

function sanitizeMediaFilename(raw: string, fallbackBase: string, fallbackExt: string): string {
  const clean = basename(String(raw || '').split('?')[0].split('#')[0].replace(/\\/g, '/'))
    .replace(/[^\w.\-áàâãéêíóôõúçÁÀÂÃÉÊÍÓÔÕÚÇ]/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!clean || clean === '.' || clean === '..' || clean.includes('..')) {
    return `${fallbackBase}.${fallbackExt}`;
  }
  return extname(clean) ? clean : `${clean}.${fallbackExt}`;
}

function findLocalDiskMedia(filename: string): string | null {
  const direct = resolveSafeLocalMediaPath(filename);
  if (direct) return direct;
  const lower = filename.toLowerCase();
  const indexed = getLocalMediaIndex().find((entry) => entry.filename.toLowerCase() === lower);
  if (indexed) return indexed.absPath;
  if (!filename.includes('/') && !filename.includes('\\') && !filename.includes('..')) {
    const cached = resolve(IMAGE_CACHE_DIR, filename);
    if (cached.startsWith(IMAGE_CACHE_DIR + sep)) return cached;
  }
  return null;
}

async function resolveFieldHtmlAndMedia(
  rawHtml: string,
  originalHtml: string | undefined,
  mediaQueue: Map<string, PendingMedia>,
): Promise<string> {
  const normalized = convertFieldHtmlForAnkiConnect(rawHtml);
  const originalNormalized = originalHtml ? convertFieldHtmlForAnkiConnect(originalHtml) : '';
  const register = (filename: string, dataBase64: string) => {
    const key = filename.toLowerCase();
    if (!mediaQueue.has(key)) {
      mediaQueue.set(key, { filename, dataBase64, bytes: Buffer.from(dataBase64, 'base64').length });
    }
  };

  for (const match of normalized.matchAll(/\[sound:([^\]]+)\]/gi)) {
    const soundFile = match[1]?.trim();
    if (!soundFile || originalNormalized.toLowerCase().includes(`[sound:${soundFile.toLowerCase()}]`)) continue;
    const diskPath = resolveSafeLocalMediaPath(soundFile);
    if (diskPath) {
      const buf = await readFile(diskPath);
      register(basename(diskPath), buf.toString('base64'));
    }
  }

  const imgRegex = /<img\b[^>]*>/gi;
  const matches = [...normalized.matchAll(imgRegex)];
  if (matches.length === 0) return normalized;

  let out = '';
  let lastIndex = 0;
  for (const match of matches) {
    const tag = match[0];
    const index = match.index ?? 0;
    out += normalized.slice(lastIndex, index);
    lastIndex = index + tag.length;

    const srcMatch = /\bsrc=(["'])([^"']+)\1/i.exec(tag);
    if (!srcMatch) {
      out += tag;
      continue;
    }
    const quote = srcMatch[1];
    const src = srcMatch[2].trim();
    const ankiFileMatch = /\bdata-anki-file=(["'])([^"']+)\1/i.exec(tag);
    const preferredName = ankiFileMatch?.[2]?.trim() || '';

    if (/^data:image\//i.test(src)) {
      const mime = (src.slice(5, src.indexOf(',')) || '').split(';')[0].trim().toLowerCase();
      const ext = MIME_TO_EXT.get(mime) || 'png';
      const dataBase64 = extractBase64FromDataUri(src);
      if (!dataBase64) throw new Error('Imagem data:image inválida ou vazia no card.');
      const hash = createHash('sha256').update(dataBase64).digest('hex').slice(0, 10);
      const filename = sanitizeMediaFilename(preferredName, `med_img_${hash}`, ext);
      register(filename, dataBase64);
      const rewritten = tag
        .replace(srcMatch[0], `src=${quote}${filename}${quote}`)
        .replace(/\s+\bdata-anki-file=(["'])[^"']*\1/gi, '');
      out += rewritten;
      continue;
    }

    if (src.startsWith('/api/media/local-file?')) {
      const parsed = new URL(src, 'http://localhost');
      const rel = parsed.searchParams.get('rel') || '';
      const diskPath = resolveSafeLocalMediaPath(rel, { imagesOnly: true });
      if (!diskPath) throw new Error(`Arquivo de mídia local não encontrado: ${rel || src}.`);
      const buf = await readFile(diskPath);
      const filename = sanitizeMediaFilename(preferredName || basename(diskPath), 'med_img', 'png');
      register(filename, buf.toString('base64'));
      const rewritten = tag
        .replace(srcMatch[0], `src=${quote}${filename}${quote}`)
        .replace(/\s+\bdata-anki-file=(["'])[^"']*\1/gi, '');
      out += rewritten;
      continue;
    }

    if (/^https?:\/\//i.test(src)) {
      if (isExplanationImagePath(src)) throw new Error('Imagem de explicação bloqueada para envio ao Anki.');
      const response = await safeFetchWithRedirectValidation(
        src,
        { signal: AbortSignal.timeout(10_000) },
        3,
        (target) => !isExplanationImagePath(target),
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Falha ao baixar imagem externa para o Anki (HTTP ${response.status}).`);
      }
      const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const ext = MIME_TO_EXT.get(mime) || extname(new URL(src).pathname).replace(/^\./, '').toLowerCase() || 'png';
      const buf = await readResponseBufferWithLimit(response, 10 * 1024 * 1024);
      if (buf.length === 0) throw new Error('Imagem externa vazia.');
      const dataBase64 = buf.toString('base64');
      const hash = createHash('sha256').update(buf).digest('hex').slice(0, 10);
      const filename = sanitizeMediaFilename(preferredName || new URL(src).pathname, `med_img_${hash}`, ext);
      register(filename, dataBase64);
      const rewritten = tag
        .replace(srcMatch[0], `src=${quote}${filename}${quote}`)
        .replace(/\s+\bdata-anki-file=(["'])[^"']*\1/gi, '');
      out += rewritten;
      continue;
    }

    // Nome de arquivo simples: preserva o HTML e agenda upload se for mídia nova encontrada localmente.
    if (!originalNormalized.toLowerCase().includes(src.toLowerCase())) {
      const diskPath = findLocalDiskMedia(src);
      if (diskPath) {
        try {
          const buf = await readFile(diskPath);
          register(basename(src), buf.toString('base64'));
        } catch {
          // Ausente no disco local: assume que já reside em collection.media do Anki.
        }
      }
    }
    out += tag;
  }
  out += normalized.slice(lastIndex);
  return out;
}

async function fieldsForCard(
  card: CanonicalCard,
  fieldNames: string[],
  prep: Preparation,
  mediaQueue: Map<string, PendingMedia>,
  original?: CanonicalCard,
): Promise<Record<string, string>> {
  const fields: Record<string, string> = {
    Question: await resolveFieldHtmlAndMedia(card.question, original?.question, mediaQueue),
    Answer: card.answer,
    Topic: card.topic,
    Hint: await resolveFieldHtmlAndMedia(card.hint, original?.hint, mediaQueue),
  };
  const missing = Object.keys(fields).filter((key) => !fieldNames.includes(key));
  if (missing.length) throw new Error(`Card ${card.id}: campos que o modelo do Anki não possui (${missing.join(', ')}).`);
  const examField = fieldNames.find((field) => field === 'exam_refs' || field === 'ExamRefs');
  if (examField && card.exam_refs?.length) fields[examField] = JSON.stringify(card.exam_refs);
  if (!examField) {
    const untracked = (card.exam_refs ?? []).find((ref) =>
      !original?.exam_refs?.some((previous) => previous.question_id === ref.question_id && previous.source === ref.source) &&
      ((ref.source && ref.source !== 'medquest') || prep.resolvedTriagemCardIds.get(ref.question_id) !== card.id));
    if (untracked) throw new Error(`Card ${card.id}: sem campo ExamRefs no modelo, a referência ${untracked.question_id} exige vínculo na triagem.`);
  }
  const imageModeField = fieldNames.find((field) => field === 'image_mode' || field === 'ImageMode');
  if (imageModeField && card.image_mode !== undefined) fields[imageModeField] = card.image_mode;
  return fields;
}

function missingTags(before: string[], after: string[]): string[] {
  const known = new Set(before.map((tag) => tag.toLowerCase()));
  return after.filter((tag) => !known.has(tag.toLowerCase()));
}

async function makeSteps(plan: AulaLotePlan, prep: Preparation, old: AnkiNoteSnapshot[], invoke: AnkiInvoker) {
  const mediaQueue = new Map<string, PendingMedia>();
  const edit: Step[] = [];
  const add: Step[] = [];
  const suspend: Step[] = [];
  const unsuspend: Step[] = [];
  const tag: Step[] = [];
  const affected = new Set(Object.values(plan.operations).flatMap((ops) => ops.flatMap((op) => 'ankiNoteId' in op ? [op.ankiNoteId] : [])));
  const shared = new Set(prep.report.notasCompartilhadasComRemocaoDeTag);
  const existingFields = new Map<number, Record<string, string>>();
  const previousNotes = new Map(old.map((note) => [note.noteId, note]));

  for (const noteId of affected) {
    const note = previousNotes.get(noteId)!;
    const desired = prep.existing.get(noteId)!;
    if (desired.updated) {
      const requested = await fieldsForCard(desired.card, Object.keys(note.fields), prep, mediaQueue, desired.original);
      const changes = Object.fromEntries(Object.entries(requested).filter(([key, value]) => note.fields[key] !== value));
      existingFields.set(noteId, changes);
      if (Object.keys(changes).length) edit.push({ action: 'updateNoteFields', noteId, fields: changes });
    }

    const wantedTags = desired.card.tags ?? [];
    const added = missingTags(note.tags, wantedTags);
    const removed = missingTags(wantedTags, note.tags);
    if ([...added, ...removed].some((value) => /^fsrs_id:/i.test(value))) throw new Error(`A nota ${noteId} precisa preservar suas tags FSRS.`);
    const lessonRemoved = removed.filter((value) => shared.has(noteId) && value.toLowerCase() === plan.aulaTag);
    const otherRemoved = removed.filter((value) => !lessonRemoved.includes(value));
    if (shared.has(noteId) && otherRemoved.some((value) => value.toLowerCase().startsWith('aula:'))) {
      throw new Error(`A nota compartilhada ${noteId} precisa preservar as tags das outras aulas.`);
    }
    const tagSteps = desired.reactivated ? unsuspend : desired.updated ? edit : tag;
    if (added.length) tagSteps.push({ action: 'addTags', noteId, tags: added });
    if (lessonRemoved.length) suspend.push({ action: 'removeTags', noteId, tags: lessonRemoved });
    if (otherRemoved.length) tagSteps.push({ action: 'removeTags', noteId, tags: otherRemoved });
    if (desired.reactivated) {
      const cardIds = note.cards.filter((card) => card.suspended).map((card) => card.cardId);
      if (cardIds.length) unsuspend.push({ action: 'unsuspend', noteId, cardIds });
    } else if (desired.suspended && !desired.wasSuspended) {
      const cardIds = note.cards.filter((card) => !card.suspended).map((card) => card.cardId);
      if (cardIds.length) suspend.push({ action: 'suspend', noteId, cardIds });
    }
  }

  const additions = prep.additions.filter((op) => !op.deferred);
  if (additions.length) {
    const decks = await invoke<string[]>('deckNames', {});
    if (!decks.includes(plan.deckName)) throw new Error(`Deck do Anki não encontrado: ${plan.deckName}.`);
    const fieldsByModel = new Map<string, string[]>();
    for (const { card, tempId } of additions) {
      const modelName = card.type === 'cloze' ? CLOZE_MODEL : BASIC_MODEL;
      if (!fieldsByModel.has(modelName)) fieldsByModel.set(modelName, await invoke<string[]>('modelFieldNames', { modelName }));
      const fsrsTag = buildAnkiConnectFsrsTag(plan.deckKey, card.id);
      const tags = card.tags ?? [];
      if (tags.some((tag) => /^fsrs_id:/i.test(tag) && tag.toLowerCase() !== fsrsTag)) {
        throw new Error(`O card ${tempId} tem uma tag FSRS incompatível com o ID atribuído.`);
      }
      if ((await invoke<number[]>('findNotes', { query: `tag:${fsrsTag}` })).length) throw new Error(`O ID FSRS do card ${tempId} já existe no Anki.`);
      const fields = await fieldsForCard(card, fieldsByModel.get(modelName)!, prep, mediaQueue);
      add.push({ action: 'addNote', tempId, cardId: card.id, modelName, fields, fsrsTag, tags: [...tags.filter((tag) => !/^fsrs_id:/i.test(tag)), fsrsTag] });
    }
  }

  const media: Step[] = [];
  if (mediaQueue.size > 0) {
    const existingMedia = new Set(
      (await invoke<string[]>('getMediaFilesNames', { pattern: '*' })).map((name) => name.toLowerCase()),
    );
    for (const [key, item] of mediaQueue) {
      if (!existingMedia.has(key)) {
        media.push({ action: 'storeMediaFile', filename: item.filename, dataBase64: item.dataBase64, bytes: item.bytes });
      }
    }
  }
  return { steps: [...media, ...edit, ...add, ...suspend, ...unsuspend, ...tag], existingFields };
}

function describe(step: Step, index: number): Progress {
  const base: Progress = { seq: index + 1, action: step.action, status: 'pendente' };
  if (step.action === 'storeMediaFile') return { ...base, filename: step.filename, bytes: step.bytes };
  if (step.action === 'addNote') return { ...base, tempId: step.tempId, tags: step.tags, fields: Object.keys(step.fields) };
  if (step.action === 'updateNoteFields') return { ...base, noteId: step.noteId, fields: Object.keys(step.fields) };
  if ('tags' in step) return { ...base, noteId: step.noteId, tags: step.tags };
  return { ...base, noteId: step.noteId, cardIds: step.cardIds };
}

async function send(step: Step, deckName: string, invoke: AnkiInvoker): Promise<number | undefined> {
  if (step.action === 'storeMediaFile') {
    await invoke('storeMediaFile', { filename: step.filename, data: step.dataBase64 });
    return undefined;
  }
  if (step.action === 'addNote') {
    const noteId = await invoke<number>('addNote', { note: {
      deckName, modelName: step.modelName, fields: step.fields, tags: step.tags, options: { allowDuplicate: false },
    } });
    if (!Number.isSafeInteger(noteId) || noteId <= 0) throw new Error('O AnkiConnect não informou o ID da nova nota.');
    return noteId;
  }
  if (step.action === 'updateNoteFields') {
    await invoke('updateNoteFields', { note: { id: step.noteId, fields: step.fields } });
  } else if ('tags' in step) {
    await invoke(step.action, { notes: [step.noteId], tags: step.tags.join(' ') });
  } else {
    const result = await invoke(step.action, { cards: step.cardIds });
    if (result === false) throw new AnkiActionRejectedError('O AnkiConnect não confirmou a mudança de suspensão.');
  }
  return step.noteId;
}

function verifyStep(step: Step, note: AnkiNoteSnapshot | undefined, before?: AnkiNoteSnapshot): boolean | undefined {
  if (step.action === 'storeMediaFile') return undefined;
  if (!note) return step.action === 'addNote' ? false : undefined;
  if (step.action === 'addNote') return fieldsMatch(note.fields, step.fields) && missingTags(note.tags, step.tags).length === 0 ? true : undefined;
  const actualTags = new Set(note.tags.map((tag) => tag.toLowerCase()));
  let matches: boolean[];
  let unchanged: boolean[];
  if (step.action === 'updateNoteFields') {
    matches = Object.entries(step.fields).map(([key, value]) => note.fields[key] === value);
    unchanged = Object.keys(step.fields).map((key) => note.fields[key] === before?.fields[key]);
  } else if ('tags' in step) {
    matches = step.tags.map((tag) => actualTags.has(tag.toLowerCase()) === (step.action === 'addTags'));
    unchanged = matches.map((match) => !match);
  } else {
    const cards = new Map(note.cards.map((card) => [card.cardId, card]));
    matches = step.cardIds.map((id) => cards.get(id)?.suspended === (step.action === 'suspend'));
    unchanged = step.cardIds.map((id) => cards.get(id)?.suspended === (step.action !== 'suspend'));
  }
  if (matches.every(Boolean)) return true;
  if (unchanged.every(Boolean)) return false;
}

function fieldsMatch(actual: Record<string, string>, expected: Record<string, string>): boolean {
  return Object.entries(expected).every(([key, value]) => actual[key] === value);
}

function postCheck(plan: AulaLotePlan, prep: Preparation, before: AnkiNoteSnapshot[], after: AnkiDeckSnapshot,
  steps: Step[], progress: Progress[], existingFields: Map<number, Record<string, string>>) {
  const found = new Map(notesIn(after).map((note) => [note.noteId, note]));
  const expectedActive = new Set<number>();
  const bad = new Set<number>();
  for (const original of before) {
    const actual = found.get(original.noteId);
    const desired = prep.existing.get(original.noteId)!;
    const tags = desired.card.tags ?? [];
    if (!desired.suspended && tags.some((tag) => tag.toLowerCase() === plan.aulaTag)) expectedActive.add(original.noteId);
    const requestedSuspension = desired.reactivated && !desired.suspended ? false : desired.suspended && !desired.wasSuspended ? true : undefined;
    const oldCardStatus = new Map(original.cards.map((card) => [card.cardId, card.suspended]));
    if (!actual || !fieldsMatch(actual.fields, { ...original.fields, ...existingFields.get(original.noteId) }) ||
      missingTags(actual.tags, tags).length || missingTags(tags, actual.tags).length ||
      actual.cards.length !== original.cards.length || actual.cards.some((card) =>
        !oldCardStatus.has(card.cardId) || card.suspended !== (requestedSuspension ?? oldCardStatus.get(card.cardId)))) bad.add(original.noteId);
  }
  for (const [index, step] of steps.entries()) {
    if (step.action !== 'addNote') continue;
    const noteId = progress[index].noteId!;
    const actual = found.get(noteId);
    expectedActive.add(noteId);
    if (!actual || !verifyStep(step, actual) || actual.suspended || actual.cards.length === 0 ||
      actual.cards.some((card) => card.deckName !== plan.deckName)) bad.add(noteId);
  }
  const actualActive = new Set(after.ativosNaAula.map((note) => note.noteId));
  for (const id of expectedActive) if (!actualActive.has(id)) bad.add(id);
  for (const id of actualActive) if (!expectedActive.has(id)) bad.add(id);
  return { noteIdsDivergentes: [...bad].sort((a, b) => a - b), ativos: actualActive.size };
}

async function saveTriage(plan: AulaLotePlan, prep: Preparation, state: TriagemStateFile, medquest: Record<string, unknown>,
  tema: string, path?: string) {
  const now = new Date().toISOString();
  for (const { questionId, cardId, outcome, note } of plan.triagemUpdates) {
    const previous = state.errorsByQuestionId[questionId];
    state.errorsByQuestionId[questionId] = {
      questionId, aulaTags: [...new Set([...(previous?.aulaTags ?? []), plan.aulaTag])], outcome,
      cardId: prep.resolvedTriagemCardIds.get(questionId) ?? cardId, note, updatedAt: now,
    };
  }
  const tempIds = new Set(prep.additions.map((op) => op.tempId));
  state.deferredCards = state.deferredCards.filter((item) => item.aulaTag !== plan.aulaTag || !tempIds.has(item.tempId));
  for (const { tempId, card, deferred } of prep.additions) {
    if (deferred) state.deferredCards.push({ tempId, card, deckName: plan.deckName, aulaTag: plan.aulaTag, savedAt: now });
  }
  if (medquest.status === 'ok') delete state.pendingMedquestAulas[plan.aulaTag];
  else if (medquest.status === 'error' && typeof medquest.error === 'string') {
    state.pendingMedquestAulas[plan.aulaTag] = { tema, lastError: medquest.error, savedAt: now };
  }
  state.updatedAt = now;
  await writeTriagemState(state, path);
}

export async function executeAnkiPlan(input: AulaLotePlan, options: ApplyAnkiOptions, access: Access): Promise<ApplyAnkiResult> {
  const plan = readAulaLotePlan(input);
  const dryRun = options.dryRun === true;
  if (!dryRun && options.confirmAnki !== true) return { status: 'blocked', dryRun, error: 'Use --confirmar-anki para autorizar a escrita.' };
  if (!dryRun && !plan.expectedAnkiSnapshotHash) return { status: 'blocked', dryRun, error: 'O lote precisa de expectedAnkiSnapshotHash.' };
  const backupDir = options.backupsDir ?? BACKUPS_DIR;
  const lockPath = join(backupDir, '.aula-aplicar.lock');
  let lock: Awaited<ReturnType<typeof open>> | undefined;
  let backupPath: string | undefined;
  let journalPath: string | undefined;
  let progress: Progress[] = [];
  let writesStarted = false;
  let validation: Preparation['report'] | undefined;
  const common = () => ({ dryRun, validation, backupPath, journalPath, progress });
  const journal = async (record: object) => {
    if (journalPath) await appendFile(journalPath, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`, { mode: 0o600, flush: true });
  };
  const snapshot = (additionalNoteIds?: number[], includeBackupRecords = false) => access.readDeckSnapshot({
    deckName: plan.deckName, aulaTag: plan.aulaTag, additionalNoteIds, includeBackupRecords,
  });

  try {
    if (!dryRun) {
      await mkdir(backupDir, { recursive: true });
      try { lock = await open(lockPath, 'wx', 0o600); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`Já existe um bloqueio de aplicação local: ${lockPath}. Consulte o diário da execução anterior.`);
        throw error;
      }
      await lock.writeFile(`${process.pid}\n`);
    }

    const context = options.context === undefined ? undefined : readObject(options.context, 'contexto');
    const medquest = context ? readObject(context.medquest, 'contexto.medquest') : { bateriaAtual: [], historicoSubtema: [] };
    let baseline: AnkiNoteSnapshot[] | undefined;
    if (context) {
      validation = prepareAulaPlan(plan, context).report;
      if (!validation.valid) return { status: 'blocked', ...common(), error: 'O plano foi reprovado pela validação da Fase 2.' };
      const anki = context.anki as AnkiDeckSnapshot;
      baseline = notesIn(anki);
      if (plan.expectedAnkiSnapshotHash && access.hashAnkiNotes(baseline) !== plan.expectedAnkiSnapshotHash) {
        throw new Error('O conteúdo do contexto não corresponde ao hash da prévia.');
      }
    } else if (plan.expectedAnkiSnapshotHash) {
      throw new Error('Informe --contexto com o JSON da prévia para conferir o hash e identificar as notas alteradas.');
    }

    const current = await snapshot(undefined, !dryRun);
    if (current.status !== 'ok' || !current.snapshotHash) throw new Error(current.error || 'Não foi possível ler o snapshot do Anki.');
    const before = notesIn(current);
    const changes = baseline ? noteChanges(baseline, before, access.hashAnkiNotes) : [];
    if (changes.length || (plan.expectedAnkiSnapshotHash && current.snapshotHash !== plan.expectedAnkiSnapshotHash)) {
      return { status: 'conflict', ...common(), error: 'O Anki mudou desde a prévia.', changedNotes: changes };
    }

    const state = await readTriagemState(options.statePath);
    const prep = prepareAulaPlan(plan, {
      query: { aulaTag: plan.aulaTag, deckName: plan.deckName }, anki: current, medquest,
      estadoAnterior: { errosJaRegistrados: state.errorsByQuestionId },
    });
    validation = prep.report;
    if (!validation.valid) return { status: 'blocked', ...common(), error: 'O plano foi reprovado pela validação da Fase 2.' };
    const { steps, existingFields } = await makeSteps(plan, prep, before, access.invoke);
    progress = steps.map(describe);
    if (dryRun) return { status: 'dry-run', ...common(), snapshotHash: current.snapshotHash,
      adiados: prep.additions.filter((op) => op.deferred).map((op) => op.tempId),
      triagem: plan.triagemUpdates.map(({ questionId, outcome, cardId }) => ({
        questionId, outcome, cardId: prep.resolvedTriagemCardIds.get(questionId) ?? cardId,
      })) };

    if (!current.backupRecords) throw new Error('O Anki não retornou os registros necessários para o backup.');
    const reviews: Record<string, unknown> = {};
    const cardIds = current.backupRecords.cards.map((card) => card.cardId);
    for (let offset = 0; offset < cardIds.length; offset += 100) {
      Object.assign(reviews, await access.invoke('getReviewsOfCards', { cards: cardIds.slice(offset, offset + 100) }));
    }
    const time = new Date().toISOString();
    const base = join(backupDir, `${plan.deckKey}_${time.replace(/[:.]/g, '-')}`);
    await writeFile(`${base}.json`, `${JSON.stringify({ version: 1, generatedAt: time, deckName: plan.deckName,
      planHash: prep.report.planHash, snapshot: current, reviews }, null, 2)}\n`, { flag: 'wx', mode: 0o600, flush: true });
    backupPath = `${base}.json`;
    await writeFile(`${base}.jsonl`, '', { flag: 'wx', mode: 0o600 });
    journalPath = `${base}.jsonl`;
    await journal({ event: 'inicio', planHash: prep.report.planHash, backupPath, progress });

    const latest = await snapshot();
    if (latest.status !== 'ok') throw new Error(latest.error || 'Não foi possível reconferir o snapshot do Anki.');
    const concurrent = noteChanges(before, notesIn(latest), access.hashAnkiNotes);
    if (concurrent.length || latest.snapshotHash !== current.snapshotHash) {
      await journal({ event: 'conflito', changedNotes: concurrent });
      return { status: 'conflict', ...common(), error: 'O Anki mudou antes da primeira operação.', changedNotes: concurrent };
    }

    for (const [index, step] of steps.entries()) {
      const item = progress[index];
      if (step.action === 'updateNoteFields' || step.action === 'suspend') {
        const [note] = await access.invoke<Array<{ noteId: number; tags: string[]; cards: number[]; fields: Record<string, { value: string }> }>>(
          'notesInfo', { notes: [step.noteId] },
        );
        const original = before.find((entry) => entry.noteId === step.noteId);
        const safe = note?.noteId === step.noteId && (step.action === 'updateNoteFields'
          ? Object.keys(step.fields).every((key) => note.fields[key]?.value === original?.fields[key])
          : !note.tags.some((tag) => tag.toLowerCase().startsWith('aula:') && tag.toLowerCase() !== plan.aulaTag) &&
            step.cardIds.every((id) => note.cards.includes(id)));
        if (!safe) throw new Error(`A nota ${step.noteId} mudou antes da operação ${step.action}. Gere outra prévia.`);
      }
      item.status = 'em_andamento';
      await journal({ event: 'operacao', ...item });
      writesStarted = true;
      try {
        item.noteId = await send(step, plan.deckName, access.invoke);
        item.status = 'confirmado';
      } catch (error) {
        item.error = error instanceof Error ? error.message : String(error);
        item.status = 'incerto';
        if (step.action === 'storeMediaFile') {
          try {
            const existingFiles = await access.invoke<string[]>('getMediaFilesNames', { pattern: step.filename });
            if (existingFiles.some((name) => name.toLowerCase() === step.filename.toLowerCase())) {
              item.status = 'confirmado';
            } else if (error instanceof AnkiActionRejectedError) {
              item.status = 'falhou';
            }
          } catch {
            if (error instanceof AnkiActionRejectedError) item.status = 'falhou';
          }
        } else {
          const observed = await snapshot('noteId' in step ? [step.noteId] : []);
          if (observed.status === 'ok') {
            const note = notesIn(observed).find((note) => step.action === 'addNote'
              ? note.tags.some((tag) => tag.toLowerCase() === step.fsrsTag) : note.noteId === step.noteId);
            const effect = verifyStep(step, note, before.find((note) => note.noteId === item.noteId));
            if (effect === true) {
              item.status = 'confirmado';
              item.noteId = note?.noteId;
            } else if (effect === false && error instanceof AnkiActionRejectedError) item.status = 'falhou';
          }
        }
        await journal({ event: 'operacao', ...item });
        return { status: 'partial', ...common(), error: item.error };
      }
      await journal({ event: 'operacao', ...item });
    }

    const after = await snapshot([...before.map((note) => note.noteId), ...progress.flatMap((item) => item.noteId ? [item.noteId] : [])]);
    if (after.status !== 'ok') throw new Error(after.error || 'Não foi possível reler o Anki após o lote.');
    const verification = postCheck(plan, prep, before, after, steps, progress, existingFields);
    if (verification.noteIdsDivergentes.length || verification.ativos !== prep.report.saldo.ativos_depois) {
      await journal({ event: 'divergencia_final', verification });
      return { status: 'partial', ...common(), verification, error: 'IDs, campos, tags, suspensão ou saldo divergiram na pós-verificação.' };
    }
    const tema = context ? readObject(context.query, 'contexto.query').tema : undefined;
    await journal({ event: 'triagem_iniciada' });
    writesStarted = true;
    await saveTriage(plan, prep, state, medquest, typeof tema === 'string' ? tema : plan.aulaTag, options.statePath);
    await journal({ event: 'concluido', verification, snapshotHash: after.snapshotHash });
    return { status: 'applied', ...common(), verification, snapshotHash: after.snapshotHash };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await journal({ event: 'erro', error: message }).catch(() => undefined);
    return { status: writesStarted ? 'partial' : 'blocked', ...common(), error: message };
  } finally {
    if (lock) {
      try { await lock.close(); } finally { await unlink(lockPath); }
    }
  }
}
