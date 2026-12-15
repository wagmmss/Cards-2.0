import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { LearningGap } from '../src/types/deck';
import { applyAnkiPlan, readDeckSnapshot } from './ankiConnectClient';
import {
  applyErrosPlan,
  collectErrosContext,
  readErrosLotePlan,
  validateErrosPlan,
  type ErrosLotePlan,
} from './errosSync';
import { resolveDeckForGap } from './medquestDeckMap';
import type { TriagemStateFile } from './triagemState';

const DECK_ABDOME = '5º Ano::Cirurgia Geral::Abdome Agudo Inflamatório';
const DECK_VITALIDADE = '5º Ano::Ginecologia e Obstetrícia::Obstretícia Geral::Vitalidade Fetal, CTG e Doppler';
const DECK_INFECCOES = '5º Ano::Ginecologia e Obstetrícia::Obstretícia Geral::Infecções na Gestação';

const VALID_HINT =
  '<b>Comentário:</b> A <b>tomografia contrastada</b> confirma complicações locais como abscesso periapendicular, diferenciando casos que exigem drenagem dos quadros iniciais não complicados.';

function makeGap(
  questionId: number,
  topic: string,
  area: string,
  overrides: Partial<NonNullable<LearningGap['question']>> = {},
): LearningGap {
  return {
    id: `medquest-${questionId}`,
    source: 'medquest',
    topic,
    note: '',
    question: {
      questionId,
      institution: 'HC-FMUSP',
      year: 2025,
      area,
      stem: `Enunciado clínico simulado exclusivo da questão ${questionId} sobre manejo prático no plantão.`,
      alternatives: [
        { letter: 'A', text: 'Conduta incorreta alfa' },
        { letter: 'B', text: 'Conduta correta beta' },
      ],
      correctLetter: 'B',
      selectedLetter: 'A',
      wrongCount: 1,
      lastWrongAt: '2026-12-08T20:00:00Z',
      hasImage: false,
      recovered: false,
      recoveredSameSession: false,
      imageUrls: [],
      isDiscursive: false,
      ...overrides,
    },
  };
}

function makeNote(noteId: number, deckName: string, tags: string[], topic: string) {
  return {
    noteId,
    deckName,
    tags,
    cards: [noteId * 100],
    queue: 2,
    fields: {
      Topic: topic,
      Question: `<b>Enfermaria:</b> Qual conduta imediata define o plano inicial do cenário ${noteId}?`,
      Answer: `Conduta padrão ${noteId}.`,
      Hint: VALID_HINT,
    },
  };
}

async function setupMultiDeckEnv(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'cards-erros-sync-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const notes = new Map([
    [10, makeNote(10, DECK_ABDOME, ['aula:abdome_agudo_inflamatorio', 'fsrs_id:abdome_agudo_inflamatorio:10'], 'Apendicite aguda - Conduta')],
    [20, makeNote(20, DECK_ABDOME, ['aula:pancreatite_aguda_complicacoes', 'fsrs_id:abdome_agudo_inflamatorio:20'], 'Pancreatite aguda - Gravidade')],
    [30, makeNote(30, DECK_VITALIDADE, ['aula:vitalidade_fetal_ctg', 'fsrs_id:vitalidade_fetal_ctg:30'], 'CTG - Categoria II')],
    [40, makeNote(40, DECK_INFECCOES, ['aula:infeccoes_na_gestacao', 'fsrs_id:infeccoes_na_gestacao:40'], 'Sífilis na gestação - Conduta')],
  ]);
  const allDecks = [
    '5º Ano',
    '5º Ano::Cirurgia Geral',
    DECK_ABDOME,
    '5º Ano::Ginecologia e Obstetrícia',
    '5º Ano::Ginecologia e Obstetrícia::Obstretícia Geral',
    DECK_VITALIDADE,
    DECK_INFECCOES,
    'Padrão',
  ];
  const mutations: string[] = [];

  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    const { action, params } = JSON.parse(String(init?.body));
    const ok = (result: unknown) => Response.json({ result, error: null });

    if (action === 'deckNames') return ok(allDecks);
    if (action === 'findCards') return ok([]);
    if (action === 'modelFieldNames') return ok(['Question', 'Answer', 'Topic', 'Hint']);
    if (action === 'getMediaFilesNames') return ok([]);
    if (action === 'findNotes') {
      const q = String(params.query ?? '');
      if (q.startsWith('tag:fsrs_id:')) {
        const tag = q.slice(4);
        return ok([...notes.values()].filter((n) => n.tags.includes(tag)).map((n) => n.noteId));
      }
      const deckMatch = /deck:"([^"]+)"/.exec(q);
      const tagMatch = /tag:"([^"]+)"/.exec(q);
      return ok(
        [...notes.values()]
          .filter((n) => (deckMatch && n.deckName === deckMatch[1]) || (tagMatch && n.tags.includes(tagMatch[1])))
          .map((n) => n.noteId),
      );
    }
    if (action === 'notesInfo') {
      return ok(
        params.notes.map((id: number) => {
          const n = notes.get(id);
          return n
            ? {
                noteId: n.noteId,
                tags: n.tags,
                cards: n.cards,
                fields: Object.fromEntries(Object.entries(n.fields).map(([k, v]) => [k, { value: v }])),
              }
            : {};
        }),
      );
    }
    if (action === 'cardsInfo') {
      return ok(
        params.cards.map((cid: number) => {
          const n = notes.get(Math.floor(cid / 100)) ?? [...notes.values()].find((entry) => entry.cards.includes(cid))!;
          return { cardId: cid, deckName: n.deckName, queue: n.queue, reps: 4, lapses: 0, interval: 7, due: 12 };
        }),
      );
    }
    if (action === 'getReviewsOfCards') {
      return ok(Object.fromEntries(params.cards.map((cid: number) => [cid, []])));
    }

    mutations.push(action);
    if (action === 'addNote') {
      const nextId = Math.max(...notes.keys()) + 1;
      notes.set(nextId, {
        noteId: nextId,
        deckName: params.note.deckName,
        tags: params.note.tags,
        cards: [nextId * 100],
        queue: 0,
        fields: params.note.fields,
      });
      return ok(nextId);
    }
    if (action === 'updateNoteFields') {
      Object.assign(notes.get(params.note.id)!.fields, params.note.fields);
      return ok(null);
    }
    if (action === 'addTags') {
      const n = notes.get(params.notes[0])!;
      n.tags = [...new Set([...n.tags, ...String(params.tags).split(' ')])];
      return ok(null);
    }
    throw new Error(`Ação inesperada: ${action}`);
  });

  return {
    dir,
    notes,
    allDecks,
    mutations,
    backupsDir: join(dir, 'backups'),
    statePath: join(dir, 'triagem_state.json'),
  };
}

test('resolveDeckForGap tolera Obstretícia->Obstetrícia, aloca IST gestacional e faz match dinâmico de novos decks', () => {
  const renamedLeafDecks = [
    '5º Ano::Ginecologia e Obstetrícia::Obstetrícia Geral::Vitalidade Fetal, CTG e Doppler',
    '5º Ano::Ginecologia e Obstetrícia::Obstetrícia Geral::Infecções na Gestação',
    '5º Ano::Ginecologia e Obstetrícia::Ginecologia Geral::Úlceras Genitais',
  ];

  const vitalidade = resolveDeckForGap(
    makeGap(1, 'Avaliação da Vitalidade Fetal, Cardiotocografia e Sofrimento Fetal', 'Ginecologia e Obstetrícia'),
    renamedLeafDecks,
  );
  assert.equal(vitalidade.matched, true);
  assert.equal(vitalidade.deckName, '5º Ano::Ginecologia e Obstetrícia::Obstetrícia Geral::Vitalidade Fetal, CTG e Doppler');

  // Com deck novo "Úlceras Genitais" no Anki, faz match dinâmico usando a aulaTag existente.
  const tagsMap = new Map([['5º Ano::Ginecologia e Obstetrícia::Ginecologia Geral::Úlceras Genitais', ['aula:ulceras_genitais']]]);
  const ulceraComDeck = resolveDeckForGap(
    makeGap(2, 'Úlceras Genitais e Infecções Sexualmente Transmissíveis na Mulher', 'Ginecologia e Obstetrícia'),
    renamedLeafDecks,
    tagsMap,
  );
  assert.equal(ulceraComDeck.matched, true);
  assert.equal(ulceraComDeck.aulaTag, 'aula:ulceras_genitais');

  // Sem o deck de Úlceras Genitais: caso em gestante vai para Infecções na Gestação; caso não gestante vai para semDeck.
  const onlyObstetrics = [renamedLeafDecks[0], renamedLeafDecks[1]];
  const istGestante = resolveDeckForGap(
    makeGap(3, 'Úlceras Genitais e Infecções Sexualmente Transmissíveis na Mulher', 'Ginecologia e Obstetrícia', {
      stem: 'Gestante de 22 semanas em pré-natal apresenta úlcera indolor e VDRL reagente.',
    }),
    onlyObstetrics,
  );
  assert.equal(istGestante.matched, true);
  assert.equal(istGestante.deckName, renamedLeafDecks[1]);
  assert.equal(istGestante.matchReason, 'alocacao_gestacional');

  const istNaoGestante = resolveDeckForGap(
    makeGap(4, 'Úlceras Genitais e Infecções Sexualmente Transmissíveis na Mulher', 'Ginecologia e Obstetrícia', {
      stem: 'Mulher não gestante com múltiplas úlceras dolorosas de base suja e adenopatia inguinal.',
    }),
    onlyObstetrics,
  );
  assert.equal(istNaoGestante.matched, false);
});

test('collectErrosContext separa catalogados, novos, reincidências UTC e erros sem deck', async (t) => {
  const env = await setupMultiDeckEnv(t);
  const state: TriagemStateFile = {
    version: 1,
    updatedAt: '2026-12-07T00:00:00Z',
    errorsByQuestionId: {
      1001: {
        questionId: 1001,
        aulaTags: ['aula:vitalidade_fetal_ctg'],
        outcome: 'linked_card',
        cardId: 30,
        updatedAt: '2026-12-07T18:00:00Z',
      },
      1002: {
        questionId: 1002,
        aulaTags: ['aula:abdome_agudo_inflamatorio'],
        outcome: 'updated_card',
        cardId: 10,
        updatedAt: '2026-12-07T18:00:00Z',
      },
    },
    pendingMedquestAulas: {},
    deferredCards: [],
  };

  const gaps: LearningGap[] = [
    // Já catalogada e sem novo erro posterior -> deve ficar fora
    makeGap(1001, 'Avaliação da Vitalidade Fetal, Cardiotocografia e Sofrimento Fetal', 'Ginecologia e Obstetrícia', {
      lastWrongAt: '2026-12-05T15:00:00Z',
    }),
    // Reincidência após triagem (timestamp estilo SQLite UTC sem sufixo Z!)
    makeGap(1002, 'Abdome Agudo Inflamatório (Apendicite e Diverticulite Aguda)', 'Cirurgia', {
      lastWrongAt: '2026-12-09 12:00:00',
    }),
    // Novo erro não catalogado em Vitalidade Fetal
    makeGap(1003, 'Avaliação da Vitalidade Fetal, Cardiotocografia e Sofrimento Fetal', 'Ginecologia e Obstetrícia', {
      lastWrongAt: '2026-12-08T23:00:00Z',
    }),
    // Novo erro sem deck no Anki
    makeGap(1004, 'Avaliação de Testes Diagnósticos e Curva ROC', 'Medicina Preventiva', {
      lastWrongAt: '2026-12-08T10:00:00Z',
    }),
  ];

  const context = await collectErrosContext({}, {
    fetchMedquestErrorsAll: async () => gaps,
    readTriagemState: async () => state,
    readDeckSnapshot,
    searchApostilas: async () => ({ rootDir: env.dir, fichasResumo: [], apoio: [], ambiguidades: [] }),
    downloadQuestionImages: async () => ({}),
  });

  assert.equal(context.medquestStatus, 'ok');
  assert.equal(context.ankiStatus, 'ok');
  assert.deepEqual(context.resumo, {
    totalErrosMedquest: 4,
    jaCatalogadosEmDia: 1,
    novosNaoCatalogados: 2,
    reincidencias: 1,
    totalPendentes: 3,
    comDeck: 2,
    semDeck: 1,
    decksAfetados: 2,
  });
  assert.equal(context.decks[0].errosDetalhes[0].status, 'reincidencia');
  assert.equal(context.decks[0].errosDetalhes[0].triagemAnterior?.cardId, 10);
  assert.equal(context.decks[1].errosDetalhes[0].status, 'nao_catalogado');
  assert.equal(context.semDeck[0].questionId, 1004);
});

test('validateErrosPlan exige cobertura de erros com deck e permite alocar semDeck manualmente', async (t) => {
  const env = await setupMultiDeckEnv(t);
  const gaps: LearningGap[] = [
    makeGap(2001, 'Avaliação da Vitalidade Fetal, Cardiotocografia e Sofrimento Fetal', 'Ginecologia e Obstetrícia'),
    makeGap(2002, 'Úlceras Genitais e Infecções Sexualmente Transmissíveis na Mulher', 'Ginecologia e Obstetrícia', {
      stem: 'Paciente com úlcera genital em investigação ambulatorial de rotina ginecológica.',
    }),
  ];
  const context = await collectErrosContext({}, {
    fetchMedquestErrorsAll: async () => gaps,
    readTriagemState: async () => ({ version: 1, updatedAt: new Date(0).toISOString(), errorsByQuestionId: {}, pendingMedquestAulas: {}, deferredCards: [] }),
    readDeckSnapshot,
    searchApostilas: async () => ({ rootDir: env.dir, fichasResumo: [], apoio: [], ambiguidades: [] }),
    downloadQuestionImages: async () => ({}),
  });

  const vitalidadeCtx = context.decks[0];
  const incompletePlan: ErrosLotePlan = {
    version: 1,
    createdAt: '2026-12-09T19:00:00Z',
    mode: 'erros',
    decks: [
      {
        version: 1,
        createdAt: '2026-12-09T19:00:00Z',
        aulaTag: vitalidadeCtx.aulaTag,
        deckName: vitalidadeCtx.deckName,
        deckKey: vitalidadeCtx.deckKey,
        expectedAnkiSnapshotHash: vitalidadeCtx.anki.snapshotHash,
        clinicalReview: { checkedSources: ['MedQuest'], pendingItems: [] },
        operations: {
          add: [
            {
              tempId: 'N1',
              tags: [vitalidadeCtx.aulaTag, 'Internato'],
              card: {
                id: 31,
                type: 'basic',
                topic: 'Vitalidade Fetal - Conduta imediata',
                question: '<b>Plantão Obstétrico:</b> Gestante a termo com bradicardia fetal sustentada na cardiotocografia. Qual a conduta imediata inicial?',
                answer: 'Decúbito lateral esquerdo e oxigênio.',
                hint: '<b>Comentário:</b> Na <b>categoria III</b>, realiza-se ressuscitação intrauterina imediata (DLE, suspensão de ocitocina e hidratação) preparando resolução obstétrica rápida.',
                exam_refs: [{ institution: 'HC-FMUSP', year: 2025, question_id: 2001, source: 'medquest' }],
              },
            },
          ],
          update: [],
          suspend: [],
          unsuspend: [],
          tagOnly: [],
        },
        triagemUpdates: [{ questionId: 2001, outcome: 'created_card', cardId: 31 }],
      },
    ],
  };

  // Falta reportar 2002 em semDeckReportados -> deve falhar
  const missingSemDeck = validateErrosPlan(readErrosLotePlan(incompletePlan), context);
  assert.equal(missingSemDeck.valid, false);
  assert.ok(missingSemDeck.issues.some((i) => i.code === 'ERRO_SEM_DECK_NAO_REPORTADO' && i.questionId === 2002));

  // Reportando 2002 em semDeckReportados -> deve passar com 0 erros e 0 avisos
  const complete = validateErrosPlan(
    readErrosLotePlan({
      ...incompletePlan,
      semDeckReportados: [{ questionId: 2002, topic: 'Úlceras Genitais', reason: 'Sem deck no Anki.' }],
    }),
    context,
  );
  assert.equal(complete.valid, true, JSON.stringify(complete));
});

test('applyErrosPlan aplica múltiplos decks e 2 sub-lotes no mesmo deck sem falso conflito e aborta se algo mudou antes', async (t) => {
  const env = await setupMultiDeckEnv(t);
  const gaps: LearningGap[] = [
    makeGap(3001, 'Abdome Agudo Inflamatório (Apendicite e Diverticulite Aguda)', 'Cirurgia'),
    makeGap(3002, 'Pancreatites Aguda e Crônica e Pseudocistos Pancreáticos', 'Cirurgia'),
    makeGap(3003, 'Avaliação da Vitalidade Fetal, Cardiotocografia e Sofrimento Fetal', 'Ginecologia e Obstetrícia'),
  ];
  const emptyState: TriagemStateFile = {
    version: 1,
    updatedAt: new Date(0).toISOString(),
    errorsByQuestionId: {},
    pendingMedquestAulas: {},
    deferredCards: [],
  };

  const context = await collectErrosContext({}, {
    fetchMedquestErrorsAll: async () => gaps,
    readTriagemState: async () => emptyState,
    readDeckSnapshot,
    searchApostilas: async () => ({ rootDir: env.dir, fichasResumo: [], apoio: [], ambiguidades: [] }),
    downloadQuestionImages: async () => ({}),
  });

  assert.equal(context.decks.length, 3);
  const ctxApendicite = context.decks.find((d) => d.aulaTag === 'aula:abdome_agudo_inflamatorio')!;
  const ctxPancreatite = context.decks.find((d) => d.aulaTag === 'aula:pancreatite_aguda_complicacoes')!;
  const ctxVitalidade = context.decks.find((d) => d.aulaTag === 'aula:vitalidade_fetal_ctg')!;

  const plan: ErrosLotePlan = {
    version: 1,
    createdAt: '2026-12-09T19:30:00Z',
    mode: 'erros',
    decks: [
      {
        version: 1,
        createdAt: '2026-12-09T19:30:00Z',
        aulaTag: ctxApendicite.aulaTag,
        deckName: ctxApendicite.deckName,
        deckKey: ctxApendicite.deckKey,
        expectedAnkiSnapshotHash: ctxApendicite.anki.snapshotHash,
        clinicalReview: { checkedSources: ['MedQuest'], pendingItems: [] },
        operations: {
          add: [
            {
              tempId: 'N_AP',
              tags: [ctxApendicite.aulaTag, 'Internato'],
              card: {
                id: 1798000000001,
                type: 'basic',
                topic: 'Diverticulite aguda - Manejo',
                question: '<b>Pronto-Socorro Cirúrgico:</b> Paciente estável com diverticulite Hinchey Ia e abscesso menor que 3 cm. Qual a conduta inicial indicada?',
                answer: 'Antibioticoterapia e suporte clínico.',
                hint: '<b>Comentário:</b> Na <b>diverticulite não complicada ou Hinchey Ia</b>, indica-se tratamento conservador sem drenagem, ao contrário de abscessos ≥ 4 cm (Hinchey Ib/II) que exigem punção guiada.',
                exam_refs: [{ institution: 'HC-FMUSP', year: 2025, question_id: 3001, source: 'medquest' }],
              },
            },
          ],
          update: [],
          suspend: [],
          unsuspend: [],
          tagOnly: [],
        },
        triagemUpdates: [{ questionId: 3001, outcome: 'created_card', cardId: 1798000000001 }],
      },
      {
        version: 1,
        createdAt: '2026-12-09T19:30:00Z',
        aulaTag: ctxPancreatite.aulaTag,
        deckName: ctxPancreatite.deckName,
        deckKey: ctxPancreatite.deckKey,
        expectedAnkiSnapshotHash: ctxPancreatite.anki.snapshotHash,
        clinicalReview: { checkedSources: ['MedQuest'], pendingItems: [] },
        operations: {
          add: [
            {
              tempId: 'N_PA',
              tags: [ctxPancreatite.aulaTag, 'Internato'],
              card: {
                id: 1798000000002,
                type: 'basic',
                topic: 'Pancreatite aguda - Hidratação',
                question: '<b>Pronto-Socorro Cirúrgico:</b> Paciente com pancreatite aguda leve recebe cristaloides nas primeiras 24 horas. Qual solução é preferível para evitar acidose hiperclorêmica?',
                answer: 'Ringer lactato em reposição moderada.',
                hint: '<b>Comentário:</b> O <b>Ringer lactato</b> reduz acidose hiperclorêmica e resposta inflamatória comparado ao SF 0,9%, evitando sobrecarga agressiva que piora congestão pulmonar.',
                exam_refs: [{ institution: 'HC-FMUSP', year: 2025, question_id: 3002, source: 'medquest' }],
              },
            },
          ],
          update: [],
          suspend: [],
          unsuspend: [],
          tagOnly: [],
        },
        triagemUpdates: [{ questionId: 3002, outcome: 'created_card', cardId: 1798000000002 }],
      },
      {
        version: 1,
        createdAt: '2026-12-09T19:30:00Z',
        aulaTag: ctxVitalidade.aulaTag,
        deckName: ctxVitalidade.deckName,
        deckKey: ctxVitalidade.deckKey,
        expectedAnkiSnapshotHash: ctxVitalidade.anki.snapshotHash,
        clinicalReview: { checkedSources: ['MedQuest'], pendingItems: [] },
        operations: {
          add: [],
          update: [],
          suspend: [],
          unsuspend: [],
          tagOnly: [],
        },
        triagemUpdates: [{ questionId: 3003, outcome: 'linked_card', cardId: 30, note: 'Já coberto no card 30.' }],
      },
    ],
  };

  // 1) Se Vitalidade Fetal mudou antes da rodada, deve abortar ANTES de escrever em Abdome Agudo!
  const originalQuestion = env.notes.get(30)!.fields.Question;
  env.notes.get(30)!.fields.Question = 'Alteração concorrente manual no Anki';
  const conflict = await applyErrosPlan(plan, {
    dryRun: false,
    confirmAnki: true,
    context,
    backupsDir: env.backupsDir,
    statePath: env.statePath,
  });
  assert.equal(conflict.status, 'conflict');
  assert.deepEqual(env.mutations, []);

  // Restaura e aplica de verdade os 3 sub-lotes (2 no mesmo deck Abdome Agudo + 1 em Vitalidade Fetal)
  env.notes.get(30)!.fields.Question = originalQuestion;
  const applied = await applyErrosPlan(plan, {
    dryRun: false,
    confirmAnki: true,
    context,
    backupsDir: env.backupsDir,
    statePath: env.statePath,
  }, {
    readDeckSnapshot,
    applyAnkiPlan,
  });

  assert.equal(applied.status, 'applied', JSON.stringify(applied));
  assert.equal(applied.results?.length, 3);
  assert.deepEqual(env.mutations, ['addNote', 'addNote']);

  // Verifica que ambos os cards novos ganharam suas tags cirúrgicas individuais no mesmo deck
  const allNotes = [...env.notes.values()];
  const apCard = allNotes.find((n) => n.tags.includes('fsrs_id:abdome_agudo_inflamatorio:1798000000001'));
  const paCard = allNotes.find((n) => n.tags.includes('fsrs_id:pancreatite_aguda_complicacoes:1798000000002'));
  assert.ok(apCard?.tags.includes('aula:abdome_agudo_inflamatorio'));
  assert.ok(!apCard?.tags.includes('aula:pancreatite_aguda_complicacoes'));
  assert.ok(paCard?.tags.includes('aula:pancreatite_aguda_complicacoes'));
  assert.ok(!paCard?.tags.includes('aula:abdome_agudo_inflamatorio'));

  // Verifica triagem_state.json gravado com todos os 3 questionIds
  const savedState = JSON.parse(await readFile(env.statePath, 'utf8')) as TriagemStateFile;
  assert.equal(savedState.errorsByQuestionId['3001'].outcome, 'created_card');
  assert.equal(savedState.errorsByQuestionId['3002'].outcome, 'created_card');
  assert.equal(savedState.errorsByQuestionId['3003'].outcome, 'linked_card');
  assert.ok((await readdir(env.backupsDir)).some((name) => name.endsWith('.json')));
});
