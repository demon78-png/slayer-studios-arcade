import { handleGamesWorkerRequest } from './router';
import type { GamesWorkerEnv } from './types';

export default {
  fetch(request: Request, env: GamesWorkerEnv): Promise<Response> {
    return handleGamesWorkerRequest(request, env);
  },
};
