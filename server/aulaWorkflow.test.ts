import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import initSqlJs from 'sql.js';
import { buildExamRefs, getMedquestQuestionIdsInDeck } from '../src/utils/learningGaps';
import { applyAnkiPlan, readDeckSnapshot } from './ankiConnectClient';
import { searchApostilas } from './apostilasIndex';
import { readAulaLotePlan, type AulaLotePlan } from './aulaPlan';
import type { ApplyAnkiOptions } from './ankiPlanApply';
import { validateAulaPlan } from './aulaValidation';
import { readMedquestSession } from './medquestClient';

const deckName = '5º Ano::Cirurgia Geral::Abdome Agudo Inflamatório';
const aulaTag = 'aula:apendicite_diverticulite';
const otherLesson = 'aula:abdome_agudo';
const hint = '<b>Comentário:</b> A <b>tomografia</b> permite avaliar a extensão da inflamação e identificar coleções, que exigem avaliação diferente do quadro inicial sem complicações.';
const medquestConfig = { baseUrl: 'https://turso.example.test', userId: 'user_mock', token: 'token-simulado' };
const medquestQuery = { tema: 'Apendicite', subtemas: [] };

function makePlan(expectedAnkiSnapshotHash?: string): AulaLotePlan {
  return {
    version: 1, createdAt: '2026-12-01T00:00:00Z', deckName, aulaTag, deckKey: 'abdome_agudo_inflamatorio',
    expectedAnkiSnapshotHash,
    clinicalReview: { checkedSources: [], pendingItems: [] },
    operations: { add: [], update: [], suspend: [], unsuspend: [], tagOnly: [] }, triagemUpdates: [],
  };
}

function note(noteId: number, tags: string[], fields: Record<string, string>, queue = 2) {
  const noteFields: Record<string, string> = { ...fields, Extra: 'campo fora do lote' };
  return { noteId, tags, fields: noteFields, cards: [noteId * 100], queue };
}

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'cards-anki-plan-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const notes = new Map([
    [10, note(10, [aulaTag], {
      Topic: 'Apendicite aguda - Investigação',
      Question: '<b>Pronto-Socorro:</b> Adulto com dor há seis dias em fossa ilíaca direita e massa palpável localizada. Qual exame imediato define a extensão do processo?',
      Answer: 'Tomografia de abdome.', Hint: `${hint} [sound:caso.mp3]`,
    })],
    [20, note(20, [], {
      Topic: 'Diverticulite aguda - Avaliação inicial',
      Question: '<b>Pronto-Socorro:</b> Idoso com dor à esquerda, febre e defesa localizada. Qual exame avalia a presença de complicações?',
      Answer: 'TC de abdome e pelve.', Hint: hint,
    })],
  ]);
  const mutations: string[] = [];
  const storedMedia = new Map<string, string>();
  let failOn = 0;
  let beforeWrite = async () => {};
  let duringBackup = () => {};
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const { action, params } = JSON.parse(String(init?.body));
    const read = (result: unknown) => Response.json({ result, error: null });
    if (action === 'findNotes') {
      if (params.query.startsWith('tag:fsrs_id:')) {
        const tag = params.query.slice(4);
        return read([...notes.values()].filter((n) => n.tags.includes(tag)).map((n) => n.noteId));
      }
      return read([...notes.keys()]);
    }
    if (action === 'findCards') return read([]);
    if (action === 'getMediaFilesNames') return read([...storedMedia.keys()]);
    if (action === 'notesInfo') return read(params.notes.map((id: number) => {
      const n = notes.get(id);
      return n ? { ...n, fields: Object.fromEntries(Object.entries(n.fields).map(([key, value]) => [key, { value }])) } : {};
    }));
    if (action === 'cardsInfo') return read(params.cards.map((id: number) => {
      const n = notes.get(id / 100)!;
      return { cardId: id, deckName, queue: n.queue, reps: 7, lapses: 1, interval: 14, due: 19 };
    }));
    if (action === 'getReviewsOfCards') {
      duringBackup();
      return read(Object.fromEntries(params.cards.map((id: number) => [id, [{ id: id + 100_000, ivl: 14 }]])));
    }
    if (action === 'deckNames') return read([deckName]);
    if (action === 'modelFieldNames') return read(['Question', 'Answer', 'Topic', 'Hint']);

    mutations.push(action);
    if (mutations.length === 1) await beforeWrite();
    if (failOn === mutations.length) return Response.json({ result: null, error: 'falha simulada antes da gravação' });
    if (action === 'storeMediaFile') {
      storedMedia.set(params.filename, params.data);
      return read(params.filename);
    } else if (action === 'updateNoteFields') Object.assign(notes.get(params.note.id)!.fields, params.note.fields);
    else if (action === 'addNote') {
      notes.set(30, note(30, params.note.tags, params.note.fields, 0));
      return read(30);
    } else if (action === 'addTags' || action === 'removeTags') {
      const n = notes.get(params.notes[0])!;
      const requested = params.tags.split(' ');
      n.tags = action === 'addTags' ? [...new Set([...n.tags, ...requested])] : n.tags.filter((tag) => !requested.includes(tag));
    } else if (action === 'suspend' || action === 'unsuspend') {
      for (const id of params.cards) notes.get(id / 100)!.queue = action === 'suspend' ? -1 : 2;
      return read(true);
    } else throw new Error(`Ação inesperada no AnkiConnect simulado: ${action}`);
    return read(null);
  });

  const context = async () => ({ query: { deckName, aulaTag }, anki: await readDeckSnapshot({ deckName, aulaTag }),
    medquest: { status: 'ok', bateriaAtual: [], historicoSubtema: [] } });
  const initial = await context();
  const plan = makePlan(initial.anki.snapshotHash);
  const backupsDir = join(directory, 'backups');
  const statePath = join(directory, 'triagem_state.json');
  return { notes, plan, initial, context, directory, backupsDir, statePath, mutations, storedMedia,
    apply: (options: ApplyAnkiOptions) => applyAnkiPlan(plan, { ...options, backupsDir, statePath }),
    setFailure(step: number) { failOn = step; }, checkBeforeWrite(check: () => Promise<void>) { beforeWrite = check; },
    changeDuringBackup(change: () => void) { duringBackup = change; },
  };
}

function updateFor(f: Awaited<ReturnType<typeof setup>>) {
  const { Topic, Question, Answer, Hint } = f.notes.get(10)!.fields;
  return { ankiNoteId: 10, reason: 'Ajuste no tópico para testar a edição em lugar.', card: {
    id: 10, type: 'basic' as const, topic: `${Topic} por imagem`, question: Question, answer: Answer, hint: Hint,
  } };
}

test('Anki: dry-run apresenta operações sem backup, triagem ou requisições de escrita', async (t) => {
  const f = await setup(t);
  f.plan.operations.update.push(updateFor(f));
  const result = await f.apply({ dryRun: true, context: f.initial });
  assert.equal(result.status, 'dry-run', JSON.stringify(result));
  assert.deepEqual(result.progress?.map((item) => [item.action, item.status]), [['updateNoteFields', 'pendente']]);
  assert.deepEqual(f.mutations, []);
  assert.deepEqual(await readdir(f.directory), []);
});

test('Anki: exige confirmação explícita para sair do dry-run', async (t) => {
  const f = await setup(t);
  const result = await f.apply({ dryRun: false, context: f.initial });
  assert.equal(result.status, 'blocked');
  assert.match(result.error ?? '', /confirmar-anki/);
  assert.deepEqual(f.mutations, []);
  assert.deepEqual(await readdir(f.directory), []);
});

test('Anki: cria backup antes de escrever e preserva campos, áudio e IDs da nota', async (t) => {
  const f = await setup(t);
  f.plan.operations.update.push(updateFor(f));
  f.plan.triagemUpdates.push({ questionId: 505, outcome: 'practice' });
  f.checkBeforeWrite(async () => {
    const files = await readdir(f.backupsDir);
    const backup = JSON.parse(await readFile(join(f.backupsDir, files.find((file) => file.endsWith('.json'))!), 'utf8'));
    assert.equal(backup.snapshot.backupRecords.notes.length, 2);
    assert.equal(backup.snapshot.backupRecords.cards[0].due, 19);
    assert.equal(backup.reviews['1000'][0].ivl, 14);
    assert.match(backup.snapshot.backupRecords.notes[0].fields.Hint.value, /\[sound:caso\.mp3\]/);
    assert.equal(backup.snapshot.backupRecords.notes[0].fields.Extra.value, 'campo fora do lote');
  });
  const result = await f.apply({ dryRun: false, confirmAnki: true, context: f.initial });
  assert.equal(result.status, 'applied', JSON.stringify(result));
  assert.deepEqual(f.mutations, ['updateNoteFields']);
  assert.match(f.notes.get(10)!.fields.Hint, /\[sound:caso\.mp3\]/);
  assert.equal(f.notes.get(10)!.fields.Extra, 'campo fora do lote');
  assert.deepEqual(f.notes.get(10)!.cards, [1000]);
  assert.equal(JSON.parse(await readFile(f.statePath, 'utf8')).errorsByQuestionId[505].outcome, 'practice');
});

test('Anki: aponta IDs alterados, removidos e adicionados e aborta antes de gravar', async (t) => {
  const f = await setup(t);
  f.plan.operations.update.push(updateFor(f));
  f.notes.get(10)!.fields.Extra = 'mudou depois da prévia';
  f.notes.delete(20);
  f.notes.set(30, note(30, [], { Topic: 'Outro card' }));
  const result = await f.apply({ dryRun: false, confirmAnki: true, context: f.initial });
  assert.equal(result.status, 'conflict', JSON.stringify(result));
  assert.deepEqual('changedNotes' in result && result.changedNotes, [
    { noteId: 10, tipo: 'alterada' }, { noteId: 20, tipo: 'removida' }, { noteId: 30, tipo: 'adicionada' },
  ]);
  assert.deepEqual(f.mutations, []);
  assert.deepEqual(await readdir(f.backupsDir), []);
});

test('Anki: reconfere a coleção após o backup e antes da primeira escrita', async (t) => {
  const f = await setup(t);
  f.plan.operations.update.push(updateFor(f));
  f.changeDuringBackup(() => { f.notes.get(10)!.fields.Extra = 'mudou durante o backup'; });
  const result = await f.apply({ dryRun: false, confirmAnki: true, context: f.initial });
  assert.equal(result.status, 'conflict', JSON.stringify(result));
  assert.deepEqual(result.changedNotes, [{ noteId: 10, tipo: 'alterada' }]);
  assert.ok(result.backupPath);
  assert.deepEqual(f.mutations, []);
});

test('Anki: suspensão de nota compartilhada remove somente a tag da aula do lote', async (t) => {
  const f = await setup(t);
  f.notes.get(10)!.tags.push(otherLesson);
  const context = await f.context();
  f.plan.expectedAnkiSnapshotHash = context.anki.snapshotHash;
  f.plan.operations.suspend.push({ ankiNoteId: 10, reason: 'O card continua relevante para outra aula.' });
  const result = await f.apply({ dryRun: false, confirmAnki: true, context });
  assert.equal(result.status, 'applied', JSON.stringify(result));
  assert.deepEqual(f.mutations, ['removeTags']);
  assert.deepEqual(f.notes.get(10)!.tags, [otherLesson]);
  assert.equal(f.notes.get(10)!.queue, 2);
});

test('Anki: falha no meio do lote indica etapa confirmada, falha e pendência no diário', async (t) => {
  const f = await setup(t);
  f.plan.operations.update.push(updateFor(f));
  f.plan.operations.tagOnly.push({ ankiNoteId: 10, addTags: ['aula:transversal'] }, { ankiNoteId: 20, addTags: [aulaTag] });
  f.plan.triagemUpdates.push({ questionId: 505, outcome: 'practice' });
  f.setFailure(2);
  const result = await f.apply({ dryRun: false, confirmAnki: true, context: f.initial });
  assert.equal(result.status, 'partial', JSON.stringify(result));
  assert.deepEqual(result.progress?.map((item) => item.status), ['confirmado', 'falhou', 'pendente']);
  assert.deepEqual(f.mutations, ['updateNoteFields', 'addTags']);
  const log = (await readFile(result.journalPath!, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(log[0].progress.map((item: { status: string }) => item.status), ['pendente', 'pendente', 'pendente']);
  assert.equal(log.at(-1).status, 'falhou');
  await assert.rejects(readFile(f.statePath), { code: 'ENOENT' });
});

test('Anki: adiciona com tag FSRS e guarda o card adiado somente na triagem local', async (t) => {
  const f = await setup(t);
  const { Topic, Question, Answer, Hint } = f.notes.get(20)!.fields;
  const card = { id: 21, type: 'basic' as const, topic: Topic, question: Question, answer: Answer, hint: Hint };
  f.plan.operations.add.push({ tempId: 'novo', card, tags: [aulaTag] }, { tempId: 'adiado', card: { ...card, id: 22 }, tags: [aulaTag], deferred: true });
  const result = await f.apply({ dryRun: false, confirmAnki: true, context: f.initial });
  assert.equal(result.status, 'applied', JSON.stringify(result));
  assert.deepEqual(f.mutations, ['addNote']);
  assert.deepEqual(f.notes.get(30)!.tags, [aulaTag, 'fsrs_id:abdome_agudo_inflamatorio:21']);
  const state = JSON.parse(await readFile(f.statePath, 'utf8'));
  assert.deepEqual(state.deferredCards.map((item: { tempId: string }) => item.tempId), ['adiado']);
});

test('Anki: reativa o cartão existente e vincula a tag da aula', async (t) => {
  const f = await setup(t);
  f.notes.get(20)!.queue = -1;
  const context = await f.context();
  f.plan.expectedAnkiSnapshotHash = context.anki.snapshotHash;
  f.plan.operations.unsuspend.push({ ankiNoteId: 20, reason: 'Reativar um card existente para a aula.' });
  const result = await f.apply({ dryRun: false, confirmAnki: true, context });
  assert.equal(result.status, 'applied', JSON.stringify(result));
  assert.deepEqual(f.mutations, ['addTags', 'unsuspend']);
  assert.deepEqual(f.notes.get(20)!.cards, [2000]);
  assert.deepEqual(f.notes.get(20)!.tags, [aulaTag]);
  assert.equal(result.verification?.ativos, 2);
});

async function mockTurso(t: TestContext) {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  t.after(() => db.close());
  db.run(`
    CREATE TABLE questions (id INTEGER, year INTEGER, institution_label TEXT, topic TEXT, stem TEXT,
      correct_letter TEXT, area TEXT, subtema TEXT, status TEXT);
    CREATE TABLE alternatives (question_id INTEGER, letter TEXT, text TEXT, is_correct INTEGER);
    CREATE TABLE question_images (id INTEGER PRIMARY KEY, question_id INTEGER, file_path TEXT, order_index INTEGER);
    CREATE TABLE attempts (id INTEGER PRIMARY KEY, question_id INTEGER, selected_letter TEXT,
      is_correct INTEGER, answered_at TEXT, confidence TEXT, user_id TEXT);
    INSERT INTO questions VALUES
      (101, NULL, '', 'Abdome Agudo', 'Enunciado fictício sem ano', 'B', 'Cirurgia', 'Apendicite', 'active'),
      (102, 2024, 'Banca Simulada', 'Abdome Agudo', 'Enunciado fictício com ano', 'B', 'Cirurgia', 'Apendicite', 'active');
    INSERT INTO alternatives VALUES (101, 'A', 'Alternativa A', 0), (101, 'B', 'Alternativa B', 1),
      (102, 'A', 'Alternativa A', 0), (102, 'B', 'Alternativa B', 1);
    INSERT INTO attempts VALUES
      (1, 101, 'A', 0, '2026-11-01T22:00:00Z', 'certeza', 'user_mock'),
      (2, 101, 'B', 1, '2026-11-02T01:30:00Z', 'certeza', 'user_mock'),
      (3, 102, 'A', 0, '2026-11-02T15:00:00Z', 'certeza', 'user_mock'),
      (4, 102, 'B', 1, '2026-11-03T15:00:00Z', 'certeza', 'user_mock');
    INSERT INTO question_images VALUES
      (1, 101, 'images/figura.png', 0), (2, 101, 'Question_Explanation_Images/comentario.png', 1),
      (3, 102, 'https://cdn.example.test/%71uestion_explanation_images/comentario.png', 0);
  `);
  const statements: string[] = [];
  const otherFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url: string, init?: RequestInit) => {
    if (url !== `${medquestConfig.baseUrl}/v2/pipeline`) return otherFetch(url, init);
    const { requests } = JSON.parse(String(init?.body));
    const { sql, args } = requests[0].stmt;
    statements.push(sql);
    const [result] = db.exec(sql, args.map((arg: { type: string; value: string }) => arg.type === 'integer' ? Number(arg.value) : arg.value));
    return Promise.resolve(Response.json({ results: [{ type: 'ok', response: { result: {
      cols: (result?.columns ?? []).map((name) => ({ name })),
      rows: (result?.values ?? []).map((row) => row.map((value) => value === null ? { type: 'null' }
        : { type: typeof value === 'number' ? 'integer' : 'text', value: String(value) })),
    } } }] }));
  });
  return statements;
}

function coreCard(id: number): AulaLotePlan['operations']['add'][number] {
  return { tempId: `teste-${id}`, tags: [aulaTag], card: {
    id, type: 'basic', topic: 'Treino - Revisão',
    question: `<b>Enfermaria:</b> Qual palavra identifica o cenário de teste ${id}?`, answer: `Marcador ${id}.`,
    hint: '<b>Comentário:</b> O <b>código individual</b> distingue este caso dos demais da coleção de teste e permite verificar a contagem de cartões sem depender de informações externas.',
  } };
}

test('Aula sem erros no período mantém MedQuest disponível e valida o núcleo sozinho', async (t) => {
  const f = await setup(t);
  await mockTurso(t);
  const session = await readMedquestSession({ ...medquestQuery, desde: '2026-12-01' }, medquestConfig);
  assert.equal(session.status, 'ok');
  assert.deepEqual(session.bateriaAtual, []);
  assert.equal(session.historicoSubtema.length, 2);
  const empty = await readMedquestSession({ tema: 'outro assunto', subtemas: [] }, medquestConfig);
  assert.deepEqual(empty, { status: 'ok', bateriaAtual: [], historicoSubtema: [], datasBateriasDisponiveis: [] });
  f.plan.operations.add.push(coreCard(31));
  const validation = validateAulaPlan(f.plan, { ...f.initial, medquest: session });
  assert.equal(validation.valid, true, JSON.stringify(validation));
  assert.equal(validation.saldo.novosCards, 1);
});

test('MedQuest indisponível permite o núcleo e registra a pendência de leitura', async (t) => {
  const f = await setup(t);
  const ankiFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url: string | URL, init?: RequestInit) => {
    if (url === `${medquestConfig.baseUrl}/v2/pipeline`) throw new TypeError('fetch failed');
    return ankiFetch(url, init);
  });
  const session = await readMedquestSession(medquestQuery, medquestConfig);
  assert.equal(session.status, 'error');
  assert.match(session.error ?? '', /Turso/);
  assert.deepEqual(session.bateriaAtual, []);
  f.plan.operations.add.push(coreCard(31));
  const context = { ...f.initial, query: { ...f.initial.query, tema: medquestQuery.tema }, medquest: session };
  const result = await f.apply({ dryRun: false, confirmAnki: true, context });
  assert.equal(result.status, 'applied', JSON.stringify(result));
  const state = JSON.parse(await readFile(f.statePath, 'utf8'));
  assert.equal(state.pendingMedquestAulas[aulaTag].tema, medquestQuery.tema);
  assert.equal(state.pendingMedquestAulas[aulaTag].lastError, session.error);
  assert.deepEqual(state.errorsByQuestionId, {});
});

test('MedQuest diferencia recuperação na mesma sessão e em outro dia', async (t) => {
  await mockTurso(t);
  const session = await readMedquestSession(medquestQuery, medquestConfig);
  const current = session.bateriaAtual[0].question!;
  const prior = session.historicoSubtema[0].question!;
  assert.deepEqual([current.questionId, current.recovered, current.recoveredSameSession], [102, true, false]);
  assert.deepEqual([prior.questionId, prior.recovered, prior.recoveredSameSession], [101, true, true]);
  assert.equal(prior.firstCorrectAfterAt, '2026-11-02T01:30:00Z');
  assert.deepEqual(session.datasBateriasDisponiveis, [{ date: '2026-11-02', count: 1 }, { date: '2026-11-01', count: 1 }]);
});

test('MedQuest preserva referência sem ano e bloqueia recriação do card em outro lote', async (t) => {
  const f = await setup(t);
  await mockTurso(t);
  const session = await readMedquestSession(medquestQuery, medquestConfig);
  const source = session.historicoSubtema[0];
  const refs = buildExamRefs([source, source]);
  assert.deepEqual(refs, [{ institution: 'MedQuest', year: null, question_id: 101, source: 'medquest' }]);
  const first = coreCard(31);
  first.card.exam_refs = refs;
  f.plan.operations.add.push(first);
  f.plan.triagemUpdates.push({ outcome: 'created_card', questionId: 101, cardId: 31 });
  const result = await f.apply({ dryRun: false, confirmAnki: true, context: { ...f.initial, medquest: session } });
  assert.equal(result.status, 'applied', JSON.stringify(result));
  const state = JSON.parse(await readFile(f.statePath, 'utf8'));
  assert.equal(state.errorsByQuestionId[101].cardId, 31);
  assert.deepEqual([...getMedquestQuestionIdsInDeck([first.card])], [101]);

  const next = await f.context();
  f.plan.expectedAnkiSnapshotHash = next.anki.snapshotHash;
  f.plan.operations.add = [{ ...coreCard(32), card: { ...coreCard(32).card, exam_refs: refs } }];
  f.plan.triagemUpdates[0].cardId = 32;
  const blocked = await f.apply({ dryRun: false, confirmAnki: true, context: { ...next, medquest: session } });
  assert.equal(blocked.status, 'blocked', JSON.stringify(blocked));
  assert.ok(blocked.validation?.issues.some((issue) => issue.code === 'QUESTAO_JA_VINCULADA' && issue.questionId === 101));
  assert.deepEqual(f.mutations, ['addNote']);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(f.statePath, 'utf8')).errorsByQuestionId), ['101']);
});

test('MedQuest só retorna imagens do enunciado, inclusive diante de caminhos codificados', async (t) => {
  const statements = await mockTurso(t);
  const session = await readMedquestSession(medquestQuery, medquestConfig);
  assert.deepEqual(session.historicoSubtema[0].question?.imageUrls, ['/api/images/figura.png']);
  assert.equal(session.historicoSubtema[0].question?.hasImage, true);
  assert.deepEqual(session.bateriaAtual[0].question?.imageUrls, []);
  assert.equal(session.bateriaAtual[0].question?.hasImage, false);
  assert.ok(statements.some((sql) => /FROM question_images/i.test(sql)));
  assert.ok(statements.every((sql) => !/\b(?:explanations|insert|update|delete|replace\s+into|drop)\b/i.test(sql)));
});

test('Apostilas separa fichas e materiais de apoio e identifica fichas de especialidades diferentes', async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), 'cards-apostilas-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  for (const [folder, name] of [
    ['Cirurgia Digestiva/Fichas Resumo', 'Apendicite.pdf'],
    ['Pediatria', 'Ficha de Apendicite.md'],
    ['Cirurgia Digestiva/Apostilas', 'Apendicite.pdf'],
    ['Radiologia', 'Atlas de Apendicite.pdf'],
    ['Cirurgia Digestiva/Checklists', 'Apendicite.txt'],
    ['Hepatologia/Fichas Resumo', 'Colangite.pdf'],
  ]) {
    const dir = join(rootDir, folder);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, name), 'Material simulado');
  }
  const result = await searchApostilas({ rootDir, terms: ['Apendicite'], area: 'Cirurgia Digestiva' });
  assert.deepEqual(result.fichasResumo.map((item) => item.areaDir), ['Cirurgia Digestiva', 'Pediatria']);
  assert.deepEqual(result.apoio.map((item) => item.kind).sort(), ['apostila', 'atlas', 'checklist']);
  assert.match(result.ambiguidades.join(' '), /Cirurgia Digestiva, Pediatria/);
});

test('Validação bloqueia aviso e permite volume orgânico sem limite fixo (com teto opcional)', () => {
  const plan = makePlan();
  plan.operations.add = [coreCard(1)];
  plan.operations.add[0].card.answer = 'Marcador 1';
  const warning = validateAulaPlan(plan);
  assert.equal(warning.valid, false);
  assert.equal(warning.audit.errorCount, 0);
  assert.deepEqual(warning.audit.issues.map((item) => item.code), ['ANSWER_MISSING_PERIOD']);

  plan.operations.add = Array.from({ length: 35 }, (_, index) => coreCard(index + 1));
  const organic = validateAulaPlan(plan);
  assert.equal(organic.valid, true);
  assert.equal(organic.audit.errorCount + organic.audit.warningCount, 0);

  plan.targetMaxActive = 30;
  const overOptionalLimit = validateAulaPlan(plan);
  assert.equal(overOptionalLimit.valid, false);
  assert.deepEqual(overOptionalLimit.issues.map((item) => item.code), ['LIMITE_ATIVOS_EXCEDIDO']);
});

test('Triagem linked_card em nota existente sem campo ExamRefs valida e persiste o vínculo', async (t) => {
  const f = await setup(t);
  await mockTurso(t);
  const session = await readMedquestSession(medquestQuery, medquestConfig);
  f.plan.triagemUpdates.push({ outcome: 'linked_card', questionId: 101, cardId: 10 });
  const result = await f.apply({ dryRun: false, confirmAnki: true, context: { ...f.initial, medquest: session } });
  assert.equal(result.status, 'applied', JSON.stringify(result));
  assert.deepEqual(f.mutations, []);
  const state = JSON.parse(await readFile(f.statePath, 'utf8'));
  assert.equal(state.errorsByQuestionId[101].outcome, 'linked_card');
  assert.equal(state.errorsByQuestionId[101].cardId, 10);
});

test('MedQuest separa tema composto em termos independentes mesmo fora da ordem literal', async (t) => {
  await mockTurso(t);
  const session = await readMedquestSession({ tema: 'diverticulite e apendicite', subtemas: [] }, medquestConfig);
  assert.equal(session.status, 'ok');
  assert.equal(session.bateriaAtual.length + session.historicoSubtema.length, 2);
});

test('Anki: converte <audio> e envia imagem nova via storeMediaFile antes de gravar o card sem vazar base64 no diário', async (t) => {
  const f = await setup(t);
  const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';
  const card = {
    id: 21,
    type: 'basic' as const,
    topic: 'Dor em FID - Conduta operatória',
    question: '<b>Pronto-Socorro:</b> Jovem com dor em fossa ilíaca direita faz tomografia abdominal confirmando quadro não complicado. Qual conduta inicial está indicada?',
    answer: 'Apendicectomia laparoscópica precoce.',
    hint: `<img src="data:image/png;base64,${pngBase64}" data-anki-file="tc_nova_apendice.png"><br><i>Tomografia axial de abdome evidenciando apêndice distendido com borramento periapendicular.</i><br><br>${hint} <audio src="caso.mp3"></audio>`,
    image_mode: 'feedback' as const,
  };
  f.plan.operations.add.push({ tempId: 'novo-midia', card, tags: [aulaTag] });
  const result = await f.apply({ dryRun: false, confirmAnki: true, context: f.initial });
  assert.equal(result.status, 'applied', JSON.stringify(result));
  assert.deepEqual(f.mutations, ['storeMediaFile', 'addNote']);
  assert.equal(f.storedMedia.get('tc_nova_apendice.png'), pngBase64);
  assert.match(f.notes.get(30)!.fields.Hint, /src="tc_nova_apendice\.png"/);
  assert.match(f.notes.get(30)!.fields.Hint, /\[sound:caso\.mp3\]/);
  const journalRaw = await readFile(result.journalPath!, 'utf8');
  assert.ok(!journalRaw.includes(pngBase64), 'O diário não pode gravar payload base64 da imagem.');
});

test('Validação: update bloqueia remoção de mídia por padrão e libera apenas com allowMediaChange: true', async (t) => {
  const f = await setup(t);
  const baseUpdate = updateFor(f);
  f.plan.operations.update.push({ ...baseUpdate, card: { ...baseUpdate.card, hint } });

  const blocked = validateAulaPlan(f.plan, f.initial);
  assert.equal(blocked.valid, false);
  assert.deepEqual(blocked.issues.map((item) => item.code), ['MIDIA_REMOVIDA']);

  assert.throws(
    () => readAulaLotePlan({ ...f.plan, operations: { ...f.plan.operations, update: [{ ...baseUpdate, allowMediaChange: 'sim' }] } }),
    /allowMediaChange/,
  );

  f.plan.operations.update[0] = { ...f.plan.operations.update[0], allowMediaChange: true };
  const allowed = validateAulaPlan(readAulaLotePlan(f.plan), f.initial);
  assert.equal(allowed.valid, true, JSON.stringify(allowed));
});
