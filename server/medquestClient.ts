import type { LearningGap } from '../src/types/deck';

/**
 * Leitor somente leitura das questões erradas no MedQuest (Turso, API HTTP "Hrana").
 * - Recusa tokens com permissão de escrita e usuários que não sejam contas Clerk
 *   (o banco contém tentativas sintéticas, como as de `testador_master`).
 * - Nunca consulta `explanations`: os comentários dos professores não podem ir para IA.
 */

export class MedquestConfigError extends Error {}

export interface MedquestConfig {
  baseUrl: string;
  token: string;
  userId: string;
}

export interface MedquestErrorsResult {
  total: number;
  gaps: LearningGap[];
}

type SqlValue = string | number | null;
type Row = Record<string, SqlValue>;

const REQUEST_TIMEOUT_MS = 20_000;
const MAX_INDEX_ROWS = 5000;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function readTokenAccess(token: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] || '', 'base64url').toString('utf8'));
    return typeof payload?.a === 'string' ? payload.a : null;
  } catch {
    return null;
  }
}

export function loadMedquestConfig(env: NodeJS.ProcessEnv = process.env): MedquestConfig {
  const rawUrl = (env.MEDQUEST_TURSO_URL || '').trim();
  const token = (env.MEDQUEST_TURSO_READONLY_TOKEN || '').trim();
  const userId = (env.MEDQUEST_USER_ID || '').trim();

  const missing = [
    !rawUrl && 'MEDQUEST_TURSO_URL',
    !token && 'MEDQUEST_TURSO_READONLY_TOKEN',
    !userId && 'MEDQUEST_USER_ID',
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new MedquestConfigError(`Falta configurar no .env: ${missing.join(', ')}.`);
  }

  let url: URL;
  try {
    url = new URL(rawUrl.replace(/^libsql:\/\//i, 'https://'));
  } catch {
    throw new MedquestConfigError('MEDQUEST_TURSO_URL não é um endereço válido.');
  }
  const isLoopbackHttp = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== 'https:' && !isLoopbackHttp) {
    throw new MedquestConfigError('MEDQUEST_TURSO_URL precisa usar libsql:// ou https://.');
  }

  if (readTokenAccess(token) !== 'ro') {
    throw new MedquestConfigError(
      'O token do MedQuest não é somente leitura. Crie um token "read-only" no Turso.'
    );
  }
  if (!/^user_[A-Za-z0-9]+$/.test(userId) || userId === 'user_test') {
    throw new MedquestConfigError(
      'MEDQUEST_USER_ID precisa ser o seu ID do Clerk (começa com "user_").'
    );
  }
  return { baseUrl: url.origin, token, userId };
}

async function query(
  config: MedquestConfig,
  sql: string,
  args: Array<string | number>,
  signal?: AbortSignal
): Promise<Row[]> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const resp = await fetch(`${config.baseUrl}/v2/pipeline`, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requests: [
        {
          type: 'execute',
          stmt: {
            sql,
            args: args.map((v) =>
              typeof v === 'number'
                ? { type: 'integer', value: String(v) }
                : { type: 'text', value: v }
            ),
          },
        },
        { type: 'close' },
      ],
    }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (resp.status === 401 || resp.status === 403) {
    throw new Error('O Turso recusou o token. Verifique se ele expirou ou é de outro banco.');
  }
  if (!resp.ok) throw new Error(`O Turso respondeu com erro HTTP ${resp.status}.`);

  const data = (await resp.json()) as {
    results?: Array<{
      type: string;
      response?: {
        result?: {
          cols: Array<{ name: string }>;
          rows: Array<Array<{ type: string; value?: string | number }>>;
        };
      };
    }>;
  };
  const first = data.results?.[0];
  const result = first?.response?.result;
  if (first?.type !== 'ok' || !result) {
    throw new Error('O MedQuest não conseguiu executar a consulta.');
  }
  return result.rows.map((cells) =>
    Object.fromEntries(
      result.cols.map((col, i) => {
        const cell = cells[i];
        if (!cell || cell.type === 'null') return [col.name, null];
        return [
          col.name,
          cell.type === 'integer' || cell.type === 'float'
            ? Number(cell.value)
            : String(cell.value ?? ''),
        ];
      })
    )
  );
}

// Conta todo erro confirmado, mesmo que a questão tenha sido acertada depois (`recovered`).
// - Objetiva: `defer` é só o estado antes da autoavaliação, então o erro é real. Se o gabarito
//   mudou e a letra marcada hoje está certa, não é erro.
// - Discursiva (até 1 alternativa, como no MedQuest): grava "A" e nasce errada com `defer`;
//   só vale depois da autoavaliação.
export const WRONG_INDEX_SQL = `
WITH mine AS (
  SELECT id, question_id, UPPER(TRIM(COALESCE(selected_letter, ''))) AS letter,
         is_correct, COALESCE(confidence, '') AS confidence, answered_at
  FROM attempts WHERE user_id = ?
), candidates AS (
  SELECT m.*, (SELECT COUNT(*) FROM alternatives a WHERE a.question_id = m.question_id) <= 1
           AS is_discursive
  FROM mine m WHERE m.is_correct = 0
), valid AS (
  SELECT c.*,
         ROW_NUMBER() OVER (PARTITION BY c.question_id ORDER BY c.id DESC) AS rn,
         COUNT(*) OVER (PARTITION BY c.question_id) AS wrong_count
  FROM candidates c JOIN questions q ON q.id = c.question_id
  WHERE COALESCE(q.status, 'active') = 'active'
    AND UPPER(TRIM(COALESCE(q.correct_letter, ''))) <> 'ANULADA'
    AND CASE WHEN c.is_discursive THEN c.confidence <> 'defer'
        ELSE c.letter IN ('A', 'B', 'C', 'D', 'E')
          AND TRIM(COALESCE(q.correct_letter, '')) <> ''
          AND INSTR(
            ',' || REPLACE(UPPER(q.correct_letter), ' ', '') || ',',
            ',' || c.letter || ','
          ) = 0
          AND NOT EXISTS (
            SELECT 1 FROM alternatives a
            WHERE a.question_id = c.question_id AND a.is_correct = 1
              AND UPPER(TRIM(a.letter)) = c.letter
          )
        END
)
SELECT q.id, q.area, q.topic, q.subtema, q.year, q.institution_label, q.correct_letter,
       v.letter AS selected_letter, v.answered_at, v.wrong_count, v.is_discursive,
       (SELECT MIN(m.answered_at) FROM mine m
        WHERE m.question_id = v.question_id AND m.id > v.id AND m.is_correct = 1
       ) AS first_correct_after_at,
       EXISTS(
         SELECT 1 FROM mine m
         WHERE m.question_id = v.question_id AND m.id > v.id AND m.is_correct = 1
       ) AS recovered
FROM valid v JOIN questions q ON q.id = v.question_id
WHERE v.rn = 1
ORDER BY recovered, v.wrong_count DESC, v.answered_at DESC, q.id
LIMIT ${MAX_INDEX_ROWS}`;

export interface MedquestErrorFilters {
  area?: string;
  search?: string;
  /** Frases alternativas para consultar mais de um subtema. */
  searchAny?: string[];
  /** Data ISO: só questões erradas a partir deste instante. */
  since?: string;
  /** `false` deixa de fora as que foram acertadas depois. Padrão: incluir. */
  includeRecovered?: boolean;
  limit?: number;
  excludeIds?: number[];
}

const normalize = (value: unknown): string =>
  String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/_/g, ' ')
    .trim();

const localDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

export function parseMedquestAttemptTime(value: string): number {
  // O backend do MedQuest armazena tentativas em UTC, inclusive registros sem offset.
  const timestamp = value.replace(' ', 'T');
  return Date.parse(/^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(timestamp) ? `${timestamp}Z` : timestamp);
}

export function medquestLocalDate(value: string): string {
  const time = parseMedquestAttemptTime(value);
  return Number.isFinite(time) ? localDate.format(time) : '';
}

function isSameSession(wrongAt: string, correctAt: string | null): boolean {
  if (!correctAt) return false;
  const elapsed = parseMedquestAttemptTime(correctAt) - parseMedquestAttemptTime(wrongAt);
  return elapsed >= 0 && (elapsed <= SIX_HOURS_MS || medquestLocalDate(wrongAt) === medquestLocalDate(correctAt));
}

export function isExplanationImagePath(path: string): boolean {
  return /question_explanation_images/i.test(path.replace(/%([\da-f]{2})/gi, (_, hex) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  ));
}

function omitExplanationImagePaths(text: string): string {
  return text.replace(/[^\s<>"'()[\]]+/g, (part) => isExplanationImagePath(part) ? '' : part);
}

// Segue o roteamento e a normalização de FormattedContent.tsx do MedQuest.
function normalizeQuestionImage(path: string): string {
  let src = path.trim();
  if (!src || isExplanationImagePath(src)) return '';
  src = src.replace(/^\/api\/images\/images\//, '/api/images/')
    .replace(/^\/?images\//, '/api/images/')
    .replace(/MedQuest-assets\.s3\.sa-east-1\.amazonaws\.com/gi, 'medcof-assets.s3.sa-east-1.amazonaws.com')
    .replace(/MedQuest-assets\.s3\.amazonaws\.com/gi, 'medcof-assets.s3.amazonaws.com')
    .replace(/cdn\.MedQuest\.com\.br/gi, 'cdn.medway.com.br')
    .replace(/www\.MedQuest\.com\.br/gi, 'www.medway.com.br');
  if (/^https?:\/\//.test(src)) {
    try {
      src = encodeURI(decodeURI(src));
    } catch {
      src = src.replace(/ /g, '%20');
    }
    return src.replace(/\(/g, '%28').replace(/\)/g, '%29');
  }
  if (src.startsWith('//') || /^[\w+.-]+:/.test(src)) return '';
  return src.startsWith('/') ? src : `/api/images/${src}`;
}

async function readMatchingErrors(
  config: MedquestConfig,
  filters: MedquestErrorFilters,
  signal?: AbortSignal
): Promise<Row[]> {
  const area = normalize(filters.area);
  const terms = normalize(filters.search).split(/\s+/).filter(Boolean);
  const phrases = (filters.searchAny || []).map(normalize).filter(Boolean);
  const sinceMs = filters.since ? Date.parse(filters.since) : null;
  if (sinceMs !== null && Number.isNaN(sinceMs)) throw new Error('Data inicial inválida.');
  const excluded = new Set((filters.excludeIds || []).map(Number));

  const index = await query(config, WRONG_INDEX_SQL, [config.userId], signal);
  // Filtro em JS: o LIKE do SQLite diferencia acentos ("sindromes" não acharia "Síndromes").
  return index.filter((row) => {
    if (excluded.has(Number(row.id))) return false;
    if (filters.includeRecovered === false && row.recovered) return false;
    // A linha traz o erro mais recente; se ele é anterior à data, todos são.
    if (sinceMs !== null && !(parseMedquestAttemptTime(String(row.answered_at)) >= sinceMs)) return false;
    if (area && normalize(row.area) !== area) return false;
    const haystack = normalize(`${row.area} ${row.topic} ${row.subtema}`);
    return terms.every((t) => haystack.includes(t)) &&
      (phrases.length === 0 || phrases.some((phrase) => haystack.includes(phrase)));
  });
}

export async function fetchMedquestErrors(
  config: MedquestConfig,
  filters: MedquestErrorFilters,
  signal?: AbortSignal
): Promise<MedquestErrorsResult> {
  const limit = Math.min(Math.max(Math.floor(filters.limit || 20), 1), 50);
  const matches = await readMatchingErrors(config, filters, signal);
  const gaps = await readErrorDetails(config, matches.slice(0, limit), signal);
  return { total: matches.length, gaps };
}

export async function fetchMedquestErrorHistory(
  config: MedquestConfig,
  filters: Pick<MedquestErrorFilters, 'area' | 'searchAny'>,
  signal?: AbortSignal
): Promise<LearningGap[]> {
  const matches = await readMatchingErrors(config, filters, signal);
  const gaps: LearningGap[] = [];
  for (let start = 0; start < matches.length; start += 50) {
    gaps.push(...await readErrorDetails(config, matches.slice(start, start + 50), signal));
  }
  return gaps;
}

export interface MedquestSession {
  status: 'ok' | 'error';
  error?: string;
  bateriaAtual: LearningGap[];
  historicoSubtema: LearningGap[];
  datasBateriasDisponiveis: Array<{ date: string; count: number }>;
}

export async function readMedquestSession(
  { area, desde, subtemas, tema }: { area?: string; desde?: string; subtemas: string[]; tema: string },
  config?: MedquestConfig,
): Promise<MedquestSession> {
  const terms = subtemas.length
    ? subtemas
    : tema.split(/,|\s+e\s+/i).map((item) => item.trim()).filter(Boolean);
  let gaps: LearningGap[];
  try {
    gaps = await fetchMedquestErrorHistory(config ?? loadMedquestConfig(), {
      area,
      searchAny: terms.length ? terms : [tema],
    });
  } catch (error) {
    return {
      status: 'error',
      error: error instanceof Error && error.message !== 'fetch failed'
        ? error.message : 'Não foi possível conectar ao Turso para ler o MedQuest.',
      bateriaAtual: [], historicoSubtema: [], datasBateriasDisponiveis: [],
    };
  }

  const byDate = new Map<string, number>();
  const dated = gaps.map((gap) => ({ gap, date: medquestLocalDate(gap.question?.lastWrongAt ?? '') }));
  for (const { date } of dated) {
    if (date) byDate.set(date, (byDate.get(date) ?? 0) + 1);
  }
  const datasBateriasDisponiveis = Array.from(byDate, ([date, count]) => ({ date, count }))
    .sort((a, b) => b.date.localeCompare(a.date));
  const latest = datasBateriasDisponiveis[0]?.date;
  const bateriaAtual: LearningGap[] = [];
  const historicoSubtema: LearningGap[] = [];
  for (const { gap, date } of dated) {
    const current = desde ? date >= desde : date === latest;
    (current ? bateriaAtual : historicoSubtema).push(gap);
  }
  return { status: 'ok', bateriaAtual, historicoSubtema, datasBateriasDisponiveis };
}

async function readErrorDetails(
  config: MedquestConfig,
  page: Row[],
  signal?: AbortSignal
): Promise<LearningGap[]> {
  if (page.length === 0) return [];

  const ids = page.map((r) => Number(r.id));
  const marks = ids.map(() => '?').join(',');
  // A "alternativa" das discursivas pode conter o comentário do professor: nunca é lida.
  const objectiveIds = page.filter((r) => !r.is_discursive).map((r) => Number(r.id));
  const [stems, alternatives, images] = await Promise.all([
    query(
      config,
      `SELECT q.id, q.stem FROM questions q WHERE q.id IN (${marks})`,
      ids,
      signal
    ),
    objectiveIds.length === 0
      ? Promise.resolve<Row[]>([])
      : query(
          config,
          `SELECT question_id, letter, text FROM alternatives
           WHERE question_id IN (${objectiveIds.map(() => '?').join(',')})
           ORDER BY question_id, letter`,
          objectiveIds,
          signal
        ),
    query(
      config,
      `SELECT question_id, file_path FROM question_images
       WHERE question_id IN (${marks}) AND INSTR(LOWER(file_path), 'question_explanation_images') = 0
       ORDER BY question_id, order_index, id`,
      ids,
      signal
    ),
  ]);
  const stemById = new Map(stems.map((r) => [Number(r.id), r]));
  const imageUrlsById = new Map<number, Set<string>>();
  for (const image of images) {
    const url = normalizeQuestionImage(String(image.file_path ?? ''));
    if (!url) continue;
    const id = Number(image.question_id);
    const urls = imageUrlsById.get(id) ?? new Set<string>();
    urls.add(url);
    imageUrlsById.set(id, urls);
  }

  return page.flatMap((row): LearningGap[] => {
    const id = Number(row.id);
    const detail = stemById.get(id);
    if (!detail?.stem) return [];
    const lastWrongAt = String(row.answered_at || '');
    const firstCorrectAfterAt = row.first_correct_after_at ? String(row.first_correct_after_at) : null;
    const imageUrls = Array.from(imageUrlsById.get(id) ?? []);
    return [
      {
        id: `medquest-${id}`,
        source: 'medquest',
        topic: String(row.subtema || row.topic || row.area || 'Sem tema'),
        note: '',
        question: {
          questionId: id,
          institution: String(row.institution_label || ''),
          year: Number.isInteger(row.year) ? Number(row.year) : null,
          area: String(row.area || ''),
          stem: omitExplanationImagePaths(String(detail.stem)),
          alternatives: alternatives
            .filter((a) => Number(a.question_id) === id)
            .map((a) => ({ letter: String(a.letter ?? ''), text: omitExplanationImagePaths(String(a.text ?? '')) })),
          correctLetter: row.is_discursive ? '' : String(row.correct_letter || ''),
          selectedLetter: row.is_discursive ? '' : String(row.selected_letter || ''),
          wrongCount: Number(row.wrong_count) || 1,
          lastWrongAt,
          hasImage: imageUrls.length > 0,
          recovered: Boolean(row.recovered),
          firstCorrectAfterAt,
          recoveredSameSession: isSameSession(lastWrongAt, firstCorrectAfterAt),
          imageUrls,
          isDiscursive: Boolean(row.is_discursive),
        },
      },
    ];
  });
}
