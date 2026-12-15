import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import dotenv from 'dotenv';
import { sanitizeFsrsDeckKey } from '../src/utils/ankiConnectHelpers';
import { readDeckSnapshot, type AnkiDeckSnapshot } from '../server/ankiConnectClient';
import { searchApostilas, type ApostilasMatches } from '../server/apostilasIndex';
import { medquestLocalDate, readMedquestSession, type MedquestSession } from '../server/medquestClient';
import { downloadQuestionImages } from '../server/medquestImages';
import { readTriagemState, type TriagemErrorRecord, type TriagemStateFile } from '../server/triagemState';

export interface AulaContextoPayload {
  generatedAt: string;
  query: { tema: string; subtemas: string[]; area?: string; desde?: string; deckName?: string; aulaTag: string };
  materiais: ApostilasMatches;
  medquest: MedquestSession & { downloadedImages?: Record<number, string[]> };
  anki: AnkiDeckSnapshot;
  estadoAnterior: {
    errosJaRegistrados: Record<number, TriagemErrorRecord>;
    aulaPendenteMedquest: boolean;
    cardsAdiados: Array<{ tempId: string; summary: string; aulaTag: string; savedAt: string }>;
  };
}

async function collectMedquest(query: AulaContextoPayload['query'], download: boolean): Promise<AulaContextoPayload['medquest']> {
  const session = await readMedquestSession(query);
  if (!download || session.status !== 'ok') return session;
  const downloadedImages = await downloadQuestionImages([...session.bateriaAtual, ...session.historicoSubtema]);
  return { ...session, downloadedImages };
}

function previousState(state: TriagemStateFile, aulaTag: string, medquest: AulaContextoPayload['medquest']): AulaContextoPayload['estadoAnterior'] {
  const questionIds = new Set([...medquest.bateriaAtual, ...medquest.historicoSubtema].map((gap) => gap.question?.questionId));
  return {
    errosJaRegistrados: Object.fromEntries(Object.entries(state.errorsByQuestionId).filter(([, item]) =>
      item.aulaTags.includes(aulaTag) || questionIds.has(item.questionId)
    )),
    aulaPendenteMedquest: Object.hasOwn(state.pendingMedquestAulas, aulaTag),
    cardsAdiados: state.deferredCards.filter((item) => item.aulaTag === aulaTag).map(({ tempId, card, savedAt }) => ({
      tempId, summary: card.topic || card.question, aulaTag, savedAt,
    })),
  };
}

async function main(): Promise<void> {
  dotenv.config({ quiet: true });
  const { values } = parseArgs({
    options: {
      tema: { type: 'string' }, subtemas: { type: 'string' }, area: { type: 'string' },
      desde: { type: 'string' }, deck: { type: 'string' }, tag: { type: 'string' },
      'baixar-imagens': { type: 'boolean' }, out: { type: 'string' },
      // Aceita a marca explícita para o piloto. O acesso ao Anki sempre é somente leitura.
      'dry-run': { type: 'boolean' },
    },
  });
  const tema = values.tema?.trim();
  if (!tema) throw new Error('Informe --tema "nome da aula".');
  const desde = values.desde;
  if (desde !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || medquestLocalDate(`${desde}T12:00:00Z`) !== desde)) {
    throw new Error('Use uma data válida em --desde no formato AAAA-MM-DD.');
  }

  const subtemas = [...new Set((values.subtemas ?? '').split(',').map((item) => item.trim()).filter(Boolean))];
  const terms = subtemas.length ? subtemas : tema.split(/,|\s+e\s+/i).map((item) => item.trim()).filter(Boolean);
  const area = values.area?.trim() || undefined;
  const deckName = values.deck?.trim() || undefined;
  const tagText = values.tag?.trim().replace(/^aula:/i, '') || terms.join('_');
  const aulaTag = `aula:${sanitizeFsrsDeckKey(tagText)}`;
  const query = { tema, subtemas, area, desde, deckName, aulaTag };
  const [materiais, medquest, anki, state] = await Promise.all([
    searchApostilas({ terms: [tema, ...terms], area, relatedTopic: deckName?.split('::').at(-1) ?? tema }),
    collectMedquest(query, Boolean(values['baixar-imagens'])),
    readDeckSnapshot({ deckName, aulaTag }),
    readTriagemState(),
  ]);
  const payload: AulaContextoPayload = {
    generatedAt: new Date().toISOString(), query, materiais, medquest, anki,
    estadoAnterior: previousState(state, aulaTag, medquest),
  };
  const json = `${JSON.stringify(payload, null, 2)}\n`;
  if (values.out) await writeFile(values.out, json, { mode: 0o600 });
  else process.stdout.write(json);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Falha ao montar contexto da aula.');
  process.exitCode = 1;
});
