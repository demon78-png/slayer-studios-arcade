import { handleMediaRequest } from './router';
import type { MediaWorkerEnv } from './types';

export default {
  fetch(request: Request, env: MediaWorkerEnv): Promise<Response> {
    return handleMediaRequest(request, env);
  },
};
