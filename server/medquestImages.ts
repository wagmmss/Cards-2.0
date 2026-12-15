import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LearningGap } from '../src/types/deck';
import { readResponseBufferWithLimit, safeFetchWithRedirectValidation } from './httpFetch';
import { isExplanationImagePath } from './medquestClient';

const MEDQUEST_SITE = 'https://www.medquest.live';
export const DEFAULT_IMAGE_CACHE_DIR = fileURLToPath(new URL('../data/cache_imagens/', import.meta.url));
const IMAGE_EXTENSIONS = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
  ['image/avif', 'avif'],
  ['image/bmp', 'bmp'],
  ['image/tiff', 'tiff'],
  ['image/svg+xml', 'svg'],
]);

/**
 * Baixa imagens dos enunciados de questões do MedQuest para cache local,
 * bloqueando imagens de comentário/explicação e respostas fora da whitelist MIME.
 */
export async function downloadQuestionImages(
  gaps: LearningGap[],
  imageCacheDir = DEFAULT_IMAGE_CACHE_DIR,
): Promise<Record<number, string[]>> {
  const downloaded: Record<number, string[]> = {};
  for (const { question } of gaps) {
    if (!question || !Number.isSafeInteger(question.questionId)) continue;
    for (const [index, src] of (question.imageUrls ?? []).entries()) {
      try {
        const url = new URL(src, MEDQUEST_SITE);
        const response = await safeFetchWithRedirectValidation(
          url.href,
          { signal: AbortSignal.timeout(10_000) },
          3,
          (target) => !isExplanationImagePath(target),
        );
        const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
        const ext = IMAGE_EXTENSIONS.get(type);
        if (!response.ok || !ext) {
          await response.body?.cancel();
          throw new Error('Resposta sem imagem reconhecida.');
        }
        const image = await readResponseBufferWithLimit(response, 10 * 1024 * 1024);
        if (image.length === 0) throw new Error('Imagem vazia.');
        await mkdir(imageCacheDir, { recursive: true });
        const path = join(imageCacheDir, `q_${question.questionId}_${index + 1}.${ext}`);
        await writeFile(path, image);
        (downloaded[question.questionId] ??= []).push(path);
      } catch {
        console.error(`Não foi possível baixar a imagem ${index + 1} da questão ${question.questionId}.`);
      }
    }
  }
  return downloaded;
}
