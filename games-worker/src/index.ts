import { runLifecycleMaintenance } from './lifecycle';
import { handleGamesWorkerRequest } from './router';
import type { GamesWorkerEnv } from './types';

export default {
  fetch(request: Request, env: GamesWorkerEnv): Promise<Response> {
    return handleGamesWorkerRequest(request, env);
  },
  async scheduled(
    _controller: { scheduledTime: number },
    env: GamesWorkerEnv,
    ctx?: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<void> {
    const work = runLifecycleMaintenance(env);
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(work);
      return;
    }
    await work;
  },
};
