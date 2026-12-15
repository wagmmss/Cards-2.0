import { readdir } from 'node:fs/promises';
import { basename, extname, join, relative, resolve, sep } from 'node:path';

const DEFAULT_ROOT = '/home/wagmoraes/Documentos/Apostilas';
type MaterialKind = 'ficha_resumo' | 'apostila' | 'checklist' | 'atlas';

interface MaterialMatch {
  path: string;
  relativePath: string;
  areaDir: string;
  score: number;
}

export interface ApostilasMatches {
  rootDir: string;
  fichasResumo: MaterialMatch[];
  apoio: Array<MaterialMatch & { kind: Exclude<MaterialKind, 'ficha_resumo'> }>;
  ambiguidades: string[];
}

function normalize(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

function namedKind(name: string): MaterialKind | undefined {
  if (/\b(fichas?|resumos?)\b/.test(name)) return 'ficha_resumo';
  if (/\bchecklists?\b/.test(name)) return 'checklist';
  if (/\b(atlas|radiologia)\b/.test(name)) return 'atlas';
}

export async function searchApostilas(options: {
  terms: string[];
  area?: string;
  relatedTopic?: string;
  rootDir?: string;
}): Promise<ApostilasMatches> {
  const rootDir = resolve(options.rootDir || process.env.APOSTILAS_ROOT || DEFAULT_ROOT);
  const terms = [...new Set(options.terms.map(normalize).filter(Boolean))];
  const area = normalize(options.area ?? '');
  const relatedTopic = normalize(options.relatedTopic ?? '');
  const relatedWords = relatedTopic.split(' ');
  const checklistTopic = relatedWords.length > 2 ? relatedWords.slice(0, 2).join(' ') : '';
  const result: ApostilasMatches = { rootDir, fichasResumo: [], apoio: [], ambiguidades: [] };

  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(path);
        continue;
      }
      const ext = extname(entry.name).toLowerCase();
      if (!entry.isFile() || !['.pdf', '.md', '.txt'].includes(ext)) continue;

      const relativePath = relative(rootDir, path);
      const folders = relative(rootDir, dir).split(sep).filter(Boolean);
      const title = normalize(basename(entry.name, extname(entry.name)));
      const kind = namedKind(title) || folders.map(normalize).reverse().map(namedKind).find(Boolean) ||
        (ext === '.pdf' ? 'apostila' : undefined);
      if (!kind) continue;

      const pathText = normalize(relativePath);
      const titleMatches = terms.filter((term) => title.includes(term)).length;
      const pathMatches = terms.filter((term) => pathText.includes(term)).length;
      const related = relatedTopic && pathText.includes(relatedTopic) ? 20 : 0;
      const genericChecklist = kind === 'checklist' && checklistTopic && title.includes(checklistTopic) ? 5 : 0;
      const relevance = titleMatches * 100 + pathMatches * 30 + related + genericChecklist;
      if (relevance === 0) continue;

      const areaDir = folders.filter((folder) => !/^(fichas?\b|resumos?\b|apostilas?\b|checklists?\b|atlas\b|materiais complementares$)/
        .test(normalize(folder))).at(-1) ?? '';
      const score = relevance + (area && pathText.includes(area) ? 10 : 0);
      const match = { path, relativePath, areaDir, score };
      if (kind === 'ficha_resumo') result.fichasResumo.push(match);
      else result.apoio.push({ ...match, kind });
    }
  }

  try {
    await visit(rootDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || (error as NodeJS.ErrnoException).path !== rootDir) throw error;
    result.ambiguidades.push(`Diretório de apostilas não encontrado: ${rootDir}.`);
  }

  const rank = (a: MaterialMatch, b: MaterialMatch) =>
    b.score - a.score || a.relativePath.localeCompare(b.relativePath, 'pt-BR');
  result.fichasResumo.sort(rank);
  result.apoio.sort(rank);
  const areas = [...new Set(result.fichasResumo.map((item) => item.areaDir).filter(Boolean))];
  if (areas.length > 1) result.ambiguidades.push(`Fichas em especialidades diferentes: ${areas.join(', ')}.`);
  return result;
}
