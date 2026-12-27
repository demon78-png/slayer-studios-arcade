export type InboundGameEventType =
  | 'GAME_READY'
  | 'GAME_STARTED'
  | 'GAME_PAUSED'
  | 'GAME_RESUMED'
  | 'GAME_FINISHED'
  | 'GAME_SAVE_REQUEST'
  | 'GAME_ACHIEVEMENT'
  | 'GAME_SCORE_SUBMITTED'
  | 'GAME_ERROR';

export type OutboundGameEventType = 'GAME_SAVE_RESPONSE';

export type GameBridgeEventType = InboundGameEventType | OutboundGameEventType;

export interface GameBridgeCapabilities {
  supportsCloudSave?: boolean;
  supportsAchievements?: boolean;
  supportsLeaderboard?: boolean;
}

export interface ValidatedGameMessage {
  type: InboundGameEventType;
  gameId: string;
  version: 1;
  payload?: Record<string, unknown>;
}

const INBOUND_EVENT_TYPES: ReadonlySet<string> = new Set<InboundGameEventType>([
  'GAME_READY',
  'GAME_STARTED',
  'GAME_PAUSED',
  'GAME_RESUMED',
  'GAME_FINISHED',
  'GAME_SAVE_REQUEST',
  'GAME_ACHIEVEMENT',
  'GAME_SCORE_SUBMITTED',
  'GAME_ERROR',
]);

const MAX_PAYLOAD_BYTES = 16_384;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Strictly validates an inbound cross-origin postMessage from an embedded game iframe.
 * Checks exact origin, source window identity, schema version, game identity,
 * payload size bound, and game capability gates.
 */
export function validateInboundGameMessage(params: {
  origin: string;
  expectedOrigin: string;
  source: MessageEventSource | null;
  expectedWindow: Window | null;
  expectedGameId: string;
  data: unknown;
  capabilities?: GameBridgeCapabilities;
}): { ok: true; message: ValidatedGameMessage } | { ok: false; reason: string } {
  if (params.origin !== params.expectedOrigin) {
    return { ok: false, reason: 'Message origin does not match approved game origin.' };
  }

  if (!params.expectedWindow || params.source !== params.expectedWindow) {
    return { ok: false, reason: 'Message source does not match the active game frame.' };
  }

  if (!isPlainObject(params.data)) {
    return { ok: false, reason: 'Message payload must be an object.' };
  }

  const { type, gameId, version, payload } = params.data;

  if (version !== 1) {
    return { ok: false, reason: 'Unsupported bridge protocol version.' };
  }

  if (typeof type !== 'string' || !INBOUND_EVENT_TYPES.has(type)) {
    return { ok: false, reason: 'Unrecognized bridge event type.' };
  }

  if (gameId !== params.expectedGameId) {
    return { ok: false, reason: 'Message gameId does not match the active game.' };
  }

  if (payload !== undefined) {
    if (!isPlainObject(payload)) {
      return { ok: false, reason: 'Optional payload must be a plain object.' };
    }
    try {
      const serialized = JSON.stringify(payload);
      if (serialized.length > MAX_PAYLOAD_BYTES) {
        return { ok: false, reason: 'Bridge payload exceeds maximum allowed size.' };
      }
    } catch {
      return { ok: false, reason: 'Bridge payload is not serializable.' };
    }
  }

  const eventType = type as InboundGameEventType;
  const caps = params.capabilities ?? {};

  if (eventType === 'GAME_SAVE_REQUEST' && !caps.supportsCloudSave) {
    return { ok: false, reason: 'Cloud save capability is not enabled for this game.' };
  }
  if (eventType === 'GAME_ACHIEVEMENT' && !caps.supportsAchievements) {
    return { ok: false, reason: 'Achievement bridge capability is not enabled for this game.' };
  }
  if (eventType === 'GAME_SCORE_SUBMITTED' && !caps.supportsLeaderboard) {
    return { ok: false, reason: 'Leaderboard bridge capability is not enabled for this game.' };
  }

  return {
    ok: true,
    message: {
      type: eventType,
      gameId: params.expectedGameId,
      version: 1,
      payload: payload as Record<string, unknown> | undefined,
    },
  };
}

export function createSaveResponseMessage(params: {
  gameId: string;
  accepted: boolean;
  revision?: number;
  reason?: string;
}) {
  return {
    type: 'GAME_SAVE_RESPONSE' as const,
    gameId: params.gameId,
    version: 1 as const,
    payload: {
      accepted: params.accepted,
      ...(params.revision !== undefined ? { revision: params.revision } : {}),
      ...(params.reason ? { reason: params.reason } : {}),
    },
  };
}
