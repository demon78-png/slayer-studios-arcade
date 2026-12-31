import { describe, expect, it, vi } from 'vitest';
import type { Timestamp } from 'firebase/firestore';
import type { StaffRoleName, UserPrivateProfile } from '../../types/auth';
import {
  computeIsAdmin,
  createAuthSessionController,
  selectBoundProfile,
  selectBoundStaffRole,
  type AuthSessionSnapshot,
  type AuthSyncOutcome,
  type AuthUserLike,
} from './authSessionController';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeUser(uid: string, email: string, emailVerified = true): AuthUserLike {
  return { uid, email, emailVerified };
}

function makeProfile(uid: string, displayName: string, email: string): UserPrivateProfile {
  const ts = { toMillis: () => 0, toDate: () => new Date(0) } as unknown as Timestamp;
  return {
    uid,
    email,
    displayName,
    photoUrl: null,
    themePreference: 'dark',
    personalizationOptIn: false,
    locale: 'en-US',
    createdAt: ts,
    updatedAt: ts,
  };
}

const TEST_OWNER_EMAIL = 'owner@example.test';
const USER_A = makeUser('uid_a', 'alpha@example.test', true);
const USER_B = makeUser('uid_b', 'beta@example.test', true);
const USER_OWNER = makeUser('uid_owner', TEST_OWNER_EMAIL, true);
const PROFILE_A = makeProfile('uid_a', 'Alpha Player', 'alpha@example.test');
const PROFILE_B = makeProfile('uid_b', 'Beta Player', 'beta@example.test');

function setup(
  syncImpl: (user: AuthUserLike, isCurrent: () => boolean) => Promise<AuthSyncOutcome>,
  fetchProfileImpl?: (user: AuthUserLike, isCurrent: () => boolean) => Promise<UserPrivateProfile | null>,
) {
  const snapshots: AuthSessionSnapshot<AuthUserLike>[] = [];
  const onDiagnostic = vi.fn();
  const controller = createAuthSessionController<AuthUserLike>({
    syncUserDocuments: syncImpl,
    fetchProfile: fetchProfileImpl,
    mapError: (err) => (err instanceof Error ? err.message : 'auth-error'),
    onDiagnostic,
    onStateChange: (snap) => snapshots.push(snap),
  });
  const currentProfile = () => {
    const s = controller.getState();
    return selectBoundProfile(s.user, s.profileState);
  };
  const currentRole = () => {
    const s = controller.getState();
    return selectBoundStaffRole(s.user, s.staffRoleState);
  };
  const currentIsAdmin = () => {
    const s = controller.getState();
    return computeIsAdmin(s.user, s.staffRoleState, TEST_OWNER_EMAIL);
  };
  return { controller, snapshots, onDiagnostic, currentProfile, currentRole, currentIsAdmin };
}

describe('AuthProvider session isolation controller', () => {
  it('1. signs Account A in successfully with profile and staffRole', async () => {
    const { controller, currentProfile, currentRole, currentIsAdmin } = setup(async () => ({
      profile: PROFILE_A,
      staffRole: 'admin',
    }));

    await controller.handleAuthStateChanged(USER_A);

    expect(controller.getState().authReady).toBe(true);
    expect(controller.getState().user?.uid).toBe('uid_a');
    expect(currentProfile()?.displayName).toBe('Alpha Player');
    expect(currentRole()).toBe('admin');
    expect(currentIsAdmin()).toBe(true);
  });

  it('2. clears all account-specific state on Account A sign-out', async () => {
    const { controller, currentProfile, currentRole, currentIsAdmin } = setup(async () => ({
      profile: PROFILE_A,
      staffRole: 'admin',
    }));

    await controller.handleAuthStateChanged(USER_A);
    expect(currentIsAdmin()).toBe(true);

    await controller.handleAuthStateChanged(null);

    expect(controller.getState().user).toBeNull();
    expect(controller.getState().authReady).toBe(true);
    expect(currentProfile()).toBeNull();
    expect(currentRole()).toBeNull();
    expect(currentIsAdmin()).toBe(false);
  });

  it('3 & 4 & 15. clears Account A profile and admin role immediately on A -> B switch with no stale exposure', async () => {
    const dB = createDeferred<AuthSyncOutcome>();
    const { controller, snapshots, currentProfile, currentRole, currentIsAdmin } = setup(async (u) => {
      if (u.uid === 'uid_a') {
        return { profile: PROFILE_A, staffRole: 'admin' };
      }
      return dB.promise;
    });

    await controller.handleAuthStateChanged(USER_A);
    expect(currentIsAdmin()).toBe(true);

    const switchPromise = controller.handleAuthStateChanged(USER_B);

    // Immediately during loading: Account A profile/role/admin MUST be gone and authReady=false.
    expect(controller.getState().user?.uid).toBe('uid_b');
    expect(controller.getState().authReady).toBe(false);
    expect(currentProfile()).toBeNull();
    expect(currentRole()).toBeNull();
    expect(currentIsAdmin()).toBe(false);

    const transitionSnap = snapshots[snapshots.length - 1]!;
    expect(transitionSnap.profileState).toBeNull();
    expect(transitionSnap.staffRoleState).toBeNull();

    dB.resolve({ profile: PROFILE_B, staffRole: null });
    await switchPromise;

    expect(controller.getState().authReady).toBe(true);
    expect(currentProfile()?.displayName).toBe('Beta Player');
    expect(currentRole()).toBeNull();
    expect(currentIsAdmin()).toBe(false);
  });

  it('5. drops Account A delayed profile response arriving after switch to Account B', async () => {
    const dA = createDeferred<AuthSyncOutcome>();
    const dB = createDeferred<AuthSyncOutcome>();
    const { controller, currentProfile, currentRole } = setup(async (u) =>
      u.uid === 'uid_a' ? dA.promise : dB.promise,
    );

    const pA = controller.handleAuthStateChanged(USER_A);
    const pB = controller.handleAuthStateChanged(USER_B);

    dB.resolve({ profile: PROFILE_B, staffRole: null });
    await pB;

    // Now Account A resolves late.
    dA.resolve({ profile: PROFILE_A, staffRole: 'admin' });
    await pA;

    expect(controller.getState().user?.uid).toBe('uid_b');
    expect(currentProfile()?.uid).toBe('uid_b');
    expect(currentProfile()?.displayName).toBe('Beta Player');
    expect(currentRole()).toBeNull();
  });

  it('6. drops Account A delayed staffRole response arriving after switch to Account B', async () => {
    const dStaffA = createDeferred<StaffRoleName | null>();
    const { controller, currentRole, currentIsAdmin } = setup(async (u, isCurrent) => {
      if (u.uid === 'uid_a') {
        const role = await dStaffA.promise;
        if (!isCurrent()) {
          return { profile: null, staffRole: null };
        }
        return { profile: PROFILE_A, staffRole: role };
      }
      return { profile: PROFILE_B, staffRole: null };
    });

    const pA = controller.handleAuthStateChanged(USER_A);
    await controller.handleAuthStateChanged(USER_B);

    dStaffA.resolve('owner');
    await pA;

    expect(currentRole()).toBeNull();
    expect(currentIsAdmin()).toBe(false);
  });

  it('7. drops Account A delayed response arriving after sign-out', async () => {
    const dA = createDeferred<AuthSyncOutcome>();
    const { controller, onDiagnostic, currentProfile, currentRole, currentIsAdmin } = setup(
      async () => dA.promise,
    );

    const pA = controller.handleAuthStateChanged(USER_A);
    await controller.handleAuthStateChanged(null);

    dA.resolve({ profile: PROFILE_A, staffRole: 'admin' });
    await pA;

    expect(controller.getState().user).toBeNull();
    expect(currentProfile()).toBeNull();
    expect(currentRole()).toBeNull();
    expect(currentIsAdmin()).toBe(false);
    expect(onDiagnostic).not.toHaveBeenCalled();
  });

  it('8. fails closed with null profile/staffRole when Account B profile read fails', async () => {
    const { controller, currentProfile, currentRole, currentIsAdmin } = setup(async (u) => {
      if (u.uid === 'uid_a') {
        return { profile: PROFILE_A, staffRole: 'admin' };
      }
      throw new Error('users/uid_b permission denied');
    });

    await controller.handleAuthStateChanged(USER_A);
    await controller.handleAuthStateChanged(USER_B);

    expect(controller.getState().authReady).toBe(true);
    expect(controller.getState().authError).toContain('permission denied');
    expect(currentProfile()).toBeNull();
    expect(currentRole()).toBeNull();
    expect(currentIsAdmin()).toBe(false);
  });

  it('9. fails closed on admin privileges when Account B staff-role read fails', async () => {
    const { controller, currentProfile, currentRole, currentIsAdmin } = setup(async (u) => {
      if (u.uid === 'uid_a') {
        return { profile: PROFILE_A, staffRole: 'admin' };
      }
      throw new Error('staffRoles/uid_b unavailable');
    });

    await controller.handleAuthStateChanged(USER_A);
    expect(currentIsAdmin()).toBe(true);

    await controller.handleAuthStateChanged(USER_B);

    expect(controller.getState().authReady).toBe(true);
    expect(currentProfile()).toBeNull();
    expect(currentRole()).toBeNull();
    expect(currentIsAdmin()).toBe(false);
  });

  it('10. verified non-admin Account B is never granted admin privileges', async () => {
    const { controller, currentIsAdmin } = setup(async () => ({
      profile: PROFILE_B,
      staffRole: 'moderator',
    }));

    await controller.handleAuthStateChanged(USER_B);

    expect(controller.getState().user?.emailVerified).toBe(true);
    expect(currentIsAdmin()).toBe(false);
  });

  it('11. handles rapid A -> B -> A transitions keeping only the latest generation', async () => {
    const d1 = createDeferred<AuthSyncOutcome>();
    const d2 = createDeferred<AuthSyncOutcome>();
    const d3 = createDeferred<AuthSyncOutcome>();
    const calls = [d1, d2, d3];
    let idx = 0;
    const { controller, currentProfile, currentRole } = setup(async () => calls[idx++]!.promise);

    const p1 = controller.handleAuthStateChanged(USER_A);
    const p2 = controller.handleAuthStateChanged(USER_B);
    const p3 = controller.handleAuthStateChanged(USER_A);

    d3.resolve({ profile: makeProfile('uid_a', 'Latest Alpha', 'alpha@example.test'), staffRole: 'admin' });
    await p3;
    d2.resolve({ profile: PROFILE_B, staffRole: null });
    await p2;
    d1.resolve({ profile: makeProfile('uid_a', 'Stale Alpha', 'alpha@example.test'), staffRole: null });
    await p1;

    expect(controller.getState().user?.uid).toBe('uid_a');
    expect(currentProfile()?.displayName).toBe('Latest Alpha');
    expect(currentRole()).toBe('admin');
  });

  it('12. invalidates pending requests on provider unmount (dispose)', async () => {
    const dA = createDeferred<AuthSyncOutcome>();
    const { controller, snapshots } = setup(async () => dA.promise);

    const pA = controller.handleAuthStateChanged(USER_A);
    const snapCountBeforeDispose = snapshots.length;
    controller.dispose();

    dA.resolve({ profile: PROFILE_A, staffRole: 'admin' });
    await pA;

    expect(snapshots.length).toBe(snapCountBeforeDispose);
  });

  it('13. handles React Strict Mode mount -> cleanup -> remount safely', async () => {
    const dFirst = createDeferred<AuthSyncOutcome>();
    const dSecond = createDeferred<AuthSyncOutcome>();
    let count = 0;
    const { controller, currentProfile, currentRole } = setup(async () => {
      count += 1;
      return count === 1 ? dFirst.promise : dSecond.promise;
    });

    // First Strict Mode mount
    controller.activate();
    const p1 = controller.handleAuthStateChanged(USER_A);

    // Strict Mode cleanup
    controller.dispose();

    // Second Strict Mode mount
    controller.activate();
    const p2 = controller.handleAuthStateChanged(USER_A);

    dSecond.resolve({ profile: PROFILE_A, staffRole: 'admin' });
    await p2;

    // First mount resolves stale after remount completed.
    dFirst.resolve({ profile: makeProfile('uid_a', 'Stale Mount', 'alpha@example.test'), staffRole: null });
    await p1;

    expect(currentProfile()?.displayName).toBe('Alpha Player');
    expect(currentRole()).toBe('admin');
  });

  it('14. recognizes legitimate verified bootstrapped owner and ignores unverified spoof', async () => {
    const { controller, currentIsAdmin } = setup(async () => ({
      profile: makeProfile('uid_owner', 'Owner', TEST_OWNER_EMAIL),
      staffRole: null,
    }));

    await controller.handleAuthStateChanged(USER_OWNER);
    expect(currentIsAdmin()).toBe(true);

    await controller.handleAuthStateChanged(makeUser('uid_spoof', TEST_OWNER_EMAIL, false));
    expect(currentIsAdmin()).toBe(false);
  });

  it('guards refreshProfile and updateProfileLocal against cross-UID injection', async () => {
    const dRefresh = createDeferred<UserPrivateProfile | null>();
    const { controller, currentProfile } = setup(
      async (u) => ({
        profile: u.uid === 'uid_a' ? PROFILE_A : PROFILE_B,
        staffRole: null,
      }),
      async () => dRefresh.promise,
    );

    await controller.handleAuthStateChanged(USER_A);
    const rPromise = controller.refreshProfile();

    await controller.handleAuthStateChanged(USER_B);
    dRefresh.resolve(makeProfile('uid_a', 'Late Refresh A', 'alpha@example.test'));
    await rPromise;

    expect(currentProfile()?.uid).toBe('uid_b');

    controller.updateProfileLocal(makeProfile('uid_a', 'Wrong UID Inject', 'alpha@example.test'));
    expect(currentProfile()?.uid).toBe('uid_b');
    expect(currentProfile()?.displayName).toBe('Beta Player');
  });

  it('selectors mathematically prevent cross-UID profile or role leakage even on mismatched snapshot', () => {
    const staleProfile = { uid: 'uid_a', data: PROFILE_A };
    const staleRole = { uid: 'uid_a', role: 'admin' as StaffRoleName };

    expect(selectBoundProfile(USER_B, staleProfile)).toBeNull();
    expect(selectBoundStaffRole(USER_B, staleRole)).toBeNull();
    expect(computeIsAdmin(USER_B, staleRole, TEST_OWNER_EMAIL)).toBe(false);
  });
});
