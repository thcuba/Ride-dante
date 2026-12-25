/**
 * Reusable Express router for the standalone AES67 Virtual Soundcard package.
 * Can be mounted inside Dante Control Linux (`app.use('/api/vsoundcard', createVirtualSoundcardRouter())`)
 * or served independently by `standaloneServer.ts`.
 */

import { Router } from 'express';
import {
  validateVirtualSoundcardConfig,
  virtualSoundcardManager,
} from './service.ts';

export function createVirtualSoundcardRouter(): Router {
  const router = Router();

  router.get('/status', async (_req, res) => {
    try {
      const status = await virtualSoundcardManager.getStatus();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/config', async (req, res) => {
    const checked = validateVirtualSoundcardConfig(req.body?.config ?? req.body);
    if (!checked.ok) {
      res.status(400).json({ error: checked.error });
      return;
    }
    try {
      const status = await virtualSoundcardManager.updateConfig(checked.config);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/start', async (req, res) => {
    const checked = validateVirtualSoundcardConfig(req.body?.config ?? req.body);
    if (!checked.ok) {
      res.status(400).json({ error: checked.error });
      return;
    }
    try {
      const status = await virtualSoundcardManager.start(checked.config);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/stop', async (_req, res) => {
    try {
      const status = await virtualSoundcardManager.stop();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/sap-announce', async (_req, res) => {
    try {
      const status = await virtualSoundcardManager.sendOneShotSapProbe();
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.delete('/discovered', (_req, res) => {
    virtualSoundcardManager.clearDiscovered();
    res.json({ ok: true });
  });

  return router;
}

export { validateVirtualSoundcardConfig, virtualSoundcardManager };
