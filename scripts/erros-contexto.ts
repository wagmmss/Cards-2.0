import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import dotenv from 'dotenv';
import { collectErrosContext } from '../server/errosSync';
import { medquestLocalDate } from '../server/medquestClient';

async function main(): Promise<void> {
  dotenv.config({ quiet: true });
  const { values } = parseArgs({
    options: {
      desde: { type: 'string' },
      deck: { type: 'string' },
      'baixar-imagens': { type: 'boolean', default: false },
      resumo: { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });

  const desde = values.desde?.trim();
  if (desde !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || medquestLocalDate(`${desde}T12:00:00Z`) !== desde)) {
    throw new Error('Use uma data válida em --desde no formato AAAA-MM-DD.');
  }

  const payload = await collectErrosContext({
    desde,
    deck: values.deck?.trim() || undefined,
    baixarImagens: Boolean(values['baixar-imagens']),
  });

  const output = values.resumo
    ? {
        generatedAt: payload.generatedAt,
        medquestStatus: payload.medquestStatus,
        medquestError: payload.medquestError,
        ankiStatus: payload.ankiStatus,
        ankiError: payload.ankiError,
        cargaGlobalAnki: payload.cargaGlobalAnki,
        resumo: payload.resumo,
        decks: payload.decks.map((d) => ({
          deckName: d.deckName,
          aulaTag: d.aulaTag,
          pendentes: d.errosDetalhes.length,
          ativosNoDeck: d.anki.ativosNaAula.length + d.anki.outrosNoDeck.filter((n) => !n.suspended).length,
          erros: d.errosDetalhes.map((e) => ({
            questionId: e.questionId,
            topic: e.topic,
            status: e.status,
            recovered: e.recovered,
            wrongCount: e.wrongCount,
          })),
        })),
        semDeck: payload.semDeck.map((s) => ({
          questionId: s.questionId,
          area: s.area,
          topic: s.topic,
          status: s.status,
          recovered: s.recovered,
          wrongCount: s.wrongCount,
          candidateDecks: s.candidateDecks,
        })),
      }
    : payload;

  const json = `${JSON.stringify(output, null, 2)}\n`;
  if (values.out) {
    await writeFile(values.out, json, { mode: 0o600 });
  } else {
    process.stdout.write(json);
  }

  if (payload.medquestStatus !== 'ok' || payload.ankiStatus !== 'ok') {
    const reasons = [payload.medquestError, payload.ankiError].filter(Boolean).join(' | ');
    if (values.out && reasons) console.error(reasons);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Falha ao coletar contexto de erros.');
  process.exitCode = 1;
});
