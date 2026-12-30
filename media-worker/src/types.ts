export type MediaPurpose = 'avatar' | 'banner' | 'game_cover' | 'game_screenshot';
export type AvatarUploadPolicy = 'admins_only' | 'verified_users';

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface MediaWorkerEnv {
  FIREBASE_PROJECT_ID: string;
  ALLOWED_ORIGINS: string;
  UPLOADS_ENABLED: string;
  AVATAR_UPLOAD_POLICY?: string;
  CLOUDINARY_CLOUD_NAME: string;
  CLOUDINARY_API_KEY: string;
  CLOUDINARY_API_SECRET: string;
  MAX_GLOBAL_DAILY_UPLOADS?: string;
  MAX_USER_DAILY_UPLOADS?: string;
  MAX_GLOBAL_DAILY_DELETES?: string;
  MAX_USER_DAILY_DELETES?: string;
  MEDIA_DB: D1DatabaseLike;
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  token: string;
}

export interface SignUploadRequest {
  purpose: MediaPurpose;
  gameId?: string;
  contentType?: string;
  byteSize?: number;
}

export interface SignedUploadResponse {
  cloudName: string;
  apiKey: string;
  uploadUrl: string;
  publicId: string;
  timestamp: number;
  signature: string;
  allowedFormats: string;
  overwrite: 'false';
  type: 'upload';
  maxClientBytes: number;
  expiresAt: number;
}

export interface DeleteMediaRequest {
  publicId: string;
}

export interface VerifyUploadRequest {
  publicId: string;
}
