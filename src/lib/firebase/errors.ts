import { auth } from './app';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    authenticated: boolean;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    // Development-only diagnostics (never populated in production builds, never includes emails or tokens).
    userId?: string | null;
    tenantId?: string | null;
    providerIds?: string[];
  };
}

function isDevEnvironment(): boolean {
  try {
    return Boolean(import.meta.env?.DEV);
  } catch {
    return false;
  }
}

export function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  options?: { isDev?: boolean; currentUser?: typeof auth.currentUser },
): FirestoreErrorInfo {
  const user = options && 'currentUser' in options ? options.currentUser : auth.currentUser;
  const includeDevDiagnostics = options?.isDev ?? isDevEnvironment();

  const baseAuthInfo: FirestoreErrorInfo['authInfo'] = {
    authenticated: Boolean(user),
    emailVerified: user?.emailVerified ?? null,
    isAnonymous: user?.isAnonymous ?? null,
  };

  if (includeDevDiagnostics && user) {
    baseAuthInfo.userId = user.uid ?? null;
    baseAuthInfo.tenantId = user.tenantId ?? null;
    baseAuthInfo.providerIds = user.providerData?.map((provider) => provider.providerId) ?? [];
  }

  return {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: baseAuthInfo,
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo = buildFirestoreErrorInfo(error, operationType, path);
  const serialized = JSON.stringify(errInfo);
  console.error('Firestore Error: ', serialized);
  throw new Error(serialized);
}
