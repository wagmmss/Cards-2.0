import express, { NextFunction, Request, Response } from 'express';
import { fetchMedquestErrors, loadMedquestConfig, MedquestConfigError } from '../medquestClient';

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * O servidor escuta em 0.0.0.0; sem isto, qualquer aparelho da rede leria seu histórico.
 * Conferir também o Host bloqueia DNS rebinding.
 */
function requireLocalRequest(req: Request, res: Response, next: NextFunction) {
  const isLocal =
    LOOPBACK_ADDRESSES.has(req.socket.remoteAddress || '') &&
    LOOPBACK_HOSTNAMES.has((req.headers.host || '').replace(/:\d+$/, '').toLowerCase());
  if (!isLocal) {
    res.status(403).json({ error: 'A integração com o MedQuest só funciona neste computador.' });
    return;
  }
  next();
}

export function createMedquestRouter(): express.Router {
  const router = express.Router();
  router.use(requireLocalRequest);

  router.post('/errors', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { area, search, since, includeRecovered, limit, excludeIds } = req.body || {};
    try {
      const result = await fetchMedquestErrors(loadMedquestConfig(), {
        area: String(area || '').slice(0, 80),
        search: String(search || '').slice(0, 120),
        since: String(since || '').slice(0, 40) || undefined,
        includeRecovered: includeRecovered !== false,
        limit: Number(limit) || undefined,
        excludeIds: Array.isArray(excludeIds) ? excludeIds.slice(0, 5000).map(Number) : [],
      });
      return res.json(result);
    } catch (err) {
      if (err instanceof MedquestConfigError) {
        return res.status(409).json({ error: err.message });
      }
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      const isNetwork = err instanceof TypeError;
      console.warn('[medquest] falha ao buscar erros:', err instanceof Error ? err.name : 'erro');
      return res.status(502).json({
        error: timedOut
          ? 'O MedQuest demorou demais para responder. Tente de novo.'
          : isNetwork
            ? 'Não foi possível conectar ao banco do MedQuest. Verifique a internet e o endereço.'
            : err instanceof Error
              ? err.message
              : 'Falha ao buscar seus erros no MedQuest.',
      });
    }
  });

  return router;
}
