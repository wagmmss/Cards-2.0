import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CanonicalCard } from '../src/types/deck';

const STATE_PATH = fileURLToPath(new URL('../data/triagem_state.json', import.meta.url));

export interface TriagemErrorRecord {
  questionId: number;
  aulaTags: string[];
  outcome: 'linked_card' | 'created_card' | 'updated_card' | 'practice' | 'consult' | 'ignored' | 'deferred';
  cardId?: number;
  note?: string;
  updatedAt: string;
}

export interface TriagemStateFile {
  version: 1;
  updatedAt: string;
  errorsByQuestionId: Record<string, TriagemErrorRecord>;
  pendingMedquestAulas: Record<string, { tema: string; savedAt: string; lastError: string }>;
  deferredCards: Array<{ tempId: string; aulaTag: string; deckName: string; card: CanonicalCard; savedAt: string }>;
}

export async function readTriagemState(path = STATE_PATH): Promise<TriagemStateFile> {
  try {
    const state = JSON.parse(await readFile(path, 'utf8')) as TriagemStateFile;
    if (state?.version !== 1 || !state.errorsByQuestionId || !state.pendingMedquestAulas || !Array.isArray(state.deferredCards)) {
      throw new Error('Formato inválido em triagem_state.json.');
    }
    return state;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return {
      version: 1, updatedAt: new Date(0).toISOString(), errorsByQuestionId: {},
      pendingMedquestAulas: {}, deferredCards: [],
    };
  }
}

export async function writeTriagemState(state: TriagemStateFile, path = STATE_PATH): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
