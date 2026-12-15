import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import dotenv from 'dotenv';
import { applyAnkiPlan } from '../server/ankiConnectClient';
import { readAulaLotePlan } from '../server/aulaPlan';

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    lote: { type: 'string' }, contexto: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'confirmar-anki': { type: 'boolean' },
  } });
  if (!values.lote) throw new Error('Informe --lote <plano.json>.');
  if (!values['dry-run'] && !values['confirmar-anki']) throw new Error('Use --dry-run para simular ou --confirmar-anki para autorizar a escrita.');
  const plan = readAulaLotePlan(await readJson(values.lote));
  const defaultContext = `${values.lote.replace(/\.json$/i, '')}.contexto.json`;
  const context = values.contexto ? await readJson(values.contexto) : await readJson(defaultContext).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  });
  dotenv.config({ quiet: true });
  const result = await applyAnkiPlan(plan, { dryRun: Boolean(values['dry-run']), confirmAnki: values['confirmar-anki'], context });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.status !== 'dry-run' && result.status !== 'applied') process.exitCode = 1;
}

main().catch((error) => {
  process.stdout.write(`${JSON.stringify({ status: 'blocked', error: error instanceof Error ? error.message : 'Falha ao aplicar o lote.' }, null, 2)}\n`);
  process.exitCode = 1;
});
