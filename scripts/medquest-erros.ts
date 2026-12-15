/**
 * Lista seus erros do MedQuest para criar cards de uma aula (somente leitura).
 *
 *   npm run erros -- --tema "asma" --desde 2026-11-30
 *   npm run erros -- --resumo
 *
 * Opções: --tema, --area, --desde AAAA-MM-DD, --so-abertos, --resumo (só contagens)
 */
import { parseArgs } from 'node:util';
import dotenv from 'dotenv';
import type { LearningGap } from '../src/types/deck';
import { fetchMedquestErrors, loadMedquestConfig } from '../server/medquestClient';

dotenv.config({ quiet: true });

async function main() {
  const { values } = parseArgs({
    options: {
      tema: { type: 'string' },
      area: { type: 'string' },
      desde: { type: 'string' },
      'so-abertos': { type: 'boolean', default: false },
      resumo: { type: 'boolean', default: false },
    },
  });
  if (values.desde && !/^\d{4}-\d{2}-\d{2}$/.test(values.desde)) {
    throw new Error('Use --desde no formato AAAA-MM-DD.');
  }

  const config = loadMedquestConfig();
  const gaps: LearningGap[] = [];
  for (;;) {
    const page = await fetchMedquestErrors(config, {
      area: values.area,
      search: values.tema,
      since: values.desde ? new Date(`${values.desde}T00:00:00`).toISOString() : undefined,
      includeRecovered: !values['so-abertos'],
      limit: 50,
      excludeIds: gaps.flatMap((g) => (g.question ? [g.question.questionId] : [])),
    });
    gaps.push(...page.gaps);
    if (page.gaps.length === 0 || page.gaps.length >= page.total) break;
  }

  if (!values.resumo) {
    console.log(JSON.stringify(gaps, null, 2));
    return;
  }
  const byTopic: Record<string, number> = {};
  for (const gap of gaps) {
    const key = `${gap.question?.area} > ${gap.topic}`;
    byTopic[key] = (byTopic[key] || 0) + 1;
  }
  console.log({
    total: gaps.length,
    aindaErradas: gaps.filter((g) => !g.question?.recovered).length,
    acertadasDepois: gaps.filter((g) => g.question?.recovered).length,
    discursivas: gaps.filter((g) => g.question?.isDiscursive).length,
    comImagem: gaps.filter((g) => g.question?.hasImage).length,
  });
  for (const [topic, count] of Object.entries(byTopic).sort((a, b) => b[1] - a[1])) {
    console.log(String(count).padStart(4), topic);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'Falha ao buscar erros.');
  process.exitCode = 1;
});
