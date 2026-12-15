import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { readAulaLotePlan } from '../server/aulaPlan';
import { validateAulaPlan } from '../server/aulaValidation';

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { lote: { type: 'string' }, contexto: { type: 'string' } } });
  if (!values.lote) throw new Error('Informe --lote <plano.json>.');
  const [lote, contexto] = await Promise.all([
    readJson(values.lote), values.contexto === undefined ? undefined : readJson(values.contexto),
  ]);
  const result = validateAulaPlan(readAulaLotePlan(lote), contexto);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.valid) process.exitCode = 1;
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : 'Falha ao validar o lote.';
  process.stdout.write(`${JSON.stringify({ valid: false, issues: [{ code: 'ENTRADA_INVALIDA', message }] }, null, 2)}\n`);
  process.exitCode = 1;
});
