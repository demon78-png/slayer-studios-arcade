import type { StaffRoleName, UserPrivateProfile } from '../../types/auth';

export interface AuthUserLike {
  uid: string;
  email: string | null;
  emailVerified: boolean;
}

export interface BoundProfileState {
  uid: string;
  data: UserPrivateProfile;
}

export interface BoundStaffRoleState {
  uid: string;
  role: StaffRoleName;
}

export interface AuthSessionSnapshot<TUser extends AuthUserLike = AuthUserLike> {
  user: TUser | null;
  profileState: BoundProfileState | null;
  staffRoleState: BoundStaffRoleState | null;
  authReady: boolean;
  authError: string | null;
}

export interface AuthSyncOutcome {
  profile: UserPrivateProfile | null;
  staffRole: StaffRoleName | null;
}

export interface AuthSessionControllerOptions<TUser extends AuthUserLike> {
  syncUserDocuments: (
    user: TUser,
    isCurrent: () => boolean,
  ) => Promise<AuthSyncOutcome>;
  fetchProfile?: (
    user: TUser,
    isCurrent: () => boolean,
  ) => Promise<UserPrivateProfile | null>;
  mapError: (error: unknown) => string;
  onDiagnostic?: (context: string, error: unknown) => void;
  onStateChange: (snapshot: AuthSessionSnapshot<TUser>) => void;
}

/**
 * Pure, framework-agnostic generation-based state machine for AuthProvider.
 *
 * Guarantees:
 * - Every auth transition, unmount, or Strict Mode cleanup increments the generation.
 * - Switching from UID A to UID B synchronously clears profile and staffRole and marks
 *   authReady=false until UID B finishes syncing.
 * - Late-resolving async reads/errors from an invalidated generation or different UID
 *   are silently dropped and can never overwrite current state.
 * - Failed profile or staffRole reads fail closed (null profile/staffRole).
 * - Stored profile and staffRole are explicitly bound to their owning UID so render-time
 *   selectors can never expose another account's profile or admin status.
 */
export function createAuthSessionController<TUser extends AuthUserLike>(
  options: AuthSessionControllerOptions<TUser>,
) {
  let generation = 0;
  let active = true;
  let state: AuthSessionSnapshot<TUser> = {
    user: null,
    profileState: null,
    staffRoleState: null,
    authReady: false,
    authError: null,
  };

  function emit(next: AuthSessionSnapshot<TUser>): void {
    state = next;
    options.onStateChange(state);
  }

  function isCurrent(expectedGeneration: number, expectedUid: string): boolean {
    return (
      active &&
      generation === expectedGeneration &&
      state.user?.uid === expectedUid
    );
  }

  return {
    getState(): AuthSessionSnapshot<TUser> {
      return state;
    },

    getGeneration(): number {
      return generation;
    },

    activate(): void {
      active = true;
    },

    dispose(): void {
      active = false;
      generation += 1;
    },

    clearAuthError(): void {
      if (!active || state.authError === null) return;
      emit({ ...state, authError: null });
    },

    setAuthError(message: string | null): void {
      if (!active) return;
      emit({ ...state, authError: message });
    },

    async handleAuthStateChanged(nextUser: TUser | null): Promise<void> {
      if (!active) return;

      generation += 1;
      const runGeneration = generation;
      const prevUid = state.user?.uid ?? null;
      const nextUid = nextUser?.uid ?? null;

      if (!nextUser) {
        emit({
          user: null,
          profileState: null,
          staffRoleState: null,
          authReady: true,
          authError: null,
        });
        return;
      }

      const uidChanged = prevUid !== nextUid;
      emit({
        user: nextUser,
        profileState: uidChanged ? null : state.profileState,
        staffRoleState: uidChanged ? null : state.staffRoleState,
        authReady: uidChanged ? false : state.authReady,
        authError: null,
      });

      const checkCurrent = () => isCurrent(runGeneration, nextUid!);

      try {
        const outcome = await options.syncUserDocuments(nextUser, checkCurrent);
        if (!checkCurrent()) {
          return;
        }
        emit({
          ...state,
          profileState: outcome.profile ? { uid: nextUid!, data: outcome.profile } : null,
          staffRoleState: outcome.staffRole ? { uid: nextUid!, role: outcome.staffRole } : null,
          authReady: true,
        });
      } catch (error) {
        if (!checkCurrent()) {
          return;
        }
        options.onDiagnostic?.('syncUserDocuments', error);
        emit({
          ...state,
          profileState: null,
          staffRoleState: null,
          authError: options.mapError(error),
          authReady: true,
        });
      }
    },

    async refreshProfile(): Promise<void> {
      const currentUser = state.user;
      if (!active || !currentUser || !options.fetchProfile) return;

      const runGeneration = generation;
      const targetUid = currentUser.uid;
      const checkCurrent = () => isCurrent(runGeneration, targetUid);

      const nextProfile = await options.fetchProfile(currentUser, checkCurrent);
      if (!checkCurrent()) {
        return;
      }
      if (nextProfile && nextProfile.uid === targetUid) {
        emit({
          ...state,
          profileState: { uid: targetUid, data: nextProfile },
        });
      }
    },

    updateProfileLocal(next: UserPrivateProfile): void {
      if (!active || !state.user || next.uid !== state.user.uid) {
        return;
      }
      emit({
        ...state,
        profileState: { uid: state.user.uid, data: next },
      });
    },
  };
}

export function selectBoundProfile(
  user: AuthUserLike | null,
  profileState: BoundProfileState | null,
): UserPrivateProfile | null {
  if (!user || !profileState || profileState.uid !== user.uid) {
    return null;
  }
  return profileState.data;
}

export function selectBoundStaffRole(
  user: AuthUserLike | null,
  staffRoleState: BoundStaffRoleState | null,
): StaffRoleName | null {
  if (!user || !staffRoleState || staffRoleState.uid !== user.uid) {
    return null;
  }
  return staffRoleState.role;
}

export function computeIsAdmin(
  user: AuthUserLike | null,
  staffRoleState: BoundStaffRoleState | null,
  bootstrappedOwnerEmail: string,
): boolean {
  if (!user || !user.emailVerified) {
    return false;
  }
  if (bootstrappedOwnerEmail && user.email === bootstrappedOwnerEmail) {
    return true;
  }
  const boundRole = selectBoundStaffRole(user, staffRoleState);
  return boundRole === 'owner' || boundRole === 'admin';
}
