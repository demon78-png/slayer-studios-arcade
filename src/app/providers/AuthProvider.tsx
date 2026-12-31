import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut as firebaseSignOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, googleProvider } from '../../lib/firebase/app';
import { extractFirebaseAuthCode, mapFirebaseAuthError } from '../../lib/firebase/authErrors';
import { testConnection } from '../../lib/firebase/connection';
import { handleFirestoreError, OperationType } from '../../lib/firebase/errors';
import {
  publicProfileCreateSchema,
  sanitizeDisplayName,
  sanitizeOptionalHttpsUrl,
  userPrivateCreateSchema,
} from '../../lib/firebase/validation';
import type { StaffRoleName, UserPrivateProfile } from '../../types/auth';
import { useTheme } from './ThemeProvider';
import {
  computeIsAdmin,
  createAuthSessionController,
  selectBoundProfile,
  selectBoundStaffRole,
  type AuthSessionSnapshot,
  type AuthSyncOutcome,
} from './authSessionController';

const BOOTSTRAPPED_OWNER_EMAIL = 'danny2010qwert@gmail.com';

interface AuthContextValue {
  user: User | null;
  profile: UserPrivateProfile | null;
  staffRole: StaffRoleName | null;
  isAdmin: boolean;
  authReady: boolean;
  authBusy: boolean;
  authError: string | null;
  dbReachable: boolean | null;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  updateProfileLocal: (next: UserPrivateProfile) => void;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function logAuthDiagnostic(context: string, error: unknown): void {
  const code = extractFirebaseAuthCode(error);
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return;
  }
  console.error(`[Auth:${context}]`, code ?? 'unknown-error');
}

const INITIAL_SESSION_SNAPSHOT: AuthSessionSnapshot<User> = {
  user: null,
  profileState: null,
  staffRoleState: null,
  authReady: false,
  authError: null,
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const { preference } = useTheme();
  const preferenceRef = useRef(preference);
  preferenceRef.current = preference;

  const [session, setSession] = useState<AuthSessionSnapshot<User>>(INITIAL_SESSION_SNAPSHOT);
  const [authBusy, setAuthBusy] = useState(false);
  const [dbReachable, setDbReachable] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    void testConnection().then((ok) => {
      if (active) {
        setDbReachable(ok);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const syncUserDocuments = useCallback(
    async (firebaseUser: User, isCurrent: () => boolean): Promise<AuthSyncOutcome> => {
      const userPath = `users/${firebaseUser.uid}`;
      const publicPath = `publicProfiles/${firebaseUser.uid}`;
      const staffPath = `staffRoles/${firebaseUser.uid}`;

      const userRef = doc(db, 'users', firebaseUser.uid);
      let existingSnap;
      try {
        existingSnap = await getDoc(userRef);
      } catch (error) {
        if (!isCurrent()) {
          return { profile: null, staffRole: null };
        }
        handleFirestoreError(error, OperationType.GET, userPath);
      }

      if (!isCurrent()) {
        return { profile: null, staffRole: null };
      }

      let nextProfile: UserPrivateProfile | null = null;
      if (existingSnap.exists()) {
        nextProfile = existingSnap.data() as UserPrivateProfile;
      } else if (firebaseUser.email && firebaseUser.emailVerified) {
        const displayName = sanitizeDisplayName(firebaseUser.displayName, firebaseUser.email);
        const safePhotoUrl = sanitizeOptionalHttpsUrl(firebaseUser.photoURL);

        const validatedPrivate = userPrivateCreateSchema.parse({
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          displayName,
          photoUrl: safePhotoUrl,
          themePreference: preferenceRef.current,
          personalizationOptIn: false,
          locale: navigator.language?.slice(0, 20) || null,
        });

        const validatedPublic = publicProfileCreateSchema.parse({
          uid: firebaseUser.uid,
          displayName,
          bio: null,
          avatarUrl: safePhotoUrl,
          bannerUrl: null,
          isPublic: false,
          featuredAchievementIds: [],
        });

        const batch = writeBatch(db);
        batch.set(userRef, {
          ...validatedPrivate,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(doc(db, 'publicProfiles', firebaseUser.uid), {
          ...validatedPublic,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        try {
          await batch.commit();
        } catch (error) {
          if (!isCurrent()) {
            return { profile: null, staffRole: null };
          }
          handleFirestoreError(error, OperationType.WRITE, `${userPath}+${publicPath}`);
        }

        if (!isCurrent()) {
          return { profile: null, staffRole: null };
        }

        try {
          const createdSnap = await getDoc(userRef);
          if (!isCurrent()) {
            return { profile: null, staffRole: null };
          }
          if (createdSnap.exists()) {
            nextProfile = createdSnap.data() as UserPrivateProfile;
          }
        } catch (error) {
          if (!isCurrent()) {
            return { profile: null, staffRole: null };
          }
          handleFirestoreError(error, OperationType.GET, userPath);
        }
      }

      if (!isCurrent()) {
        return { profile: null, staffRole: null };
      }

      let nextStaffRole: StaffRoleName | null = null;
      try {
        const staffSnap = await getDoc(doc(db, 'staffRoles', firebaseUser.uid));
        if (!isCurrent()) {
          return { profile: null, staffRole: null };
        }
        if (staffSnap.exists()) {
          const roleValue = staffSnap.data().role as StaffRoleName | undefined;
          nextStaffRole = roleValue ?? null;
        }
      } catch (error) {
        if (!isCurrent()) {
          return { profile: null, staffRole: null };
        }
        // Fail closed on staff-role read errors while retaining profile error reporting.
        handleFirestoreError(error, OperationType.GET, staffPath);
      }

      return { profile: nextProfile, staffRole: nextStaffRole };
    },
    [],
  );

  const controllerRef = useRef<ReturnType<typeof createAuthSessionController<User>> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createAuthSessionController<User>({
      syncUserDocuments,
      fetchProfile: async (currentUser, isCurrent) => {
        const path = `users/${currentUser.uid}`;
        try {
          const snap = await getDoc(doc(db, 'users', currentUser.uid));
          if (!isCurrent()) {
            return null;
          }
          return snap.exists() ? (snap.data() as UserPrivateProfile) : null;
        } catch (error) {
          if (!isCurrent()) {
            return null;
          }
          handleFirestoreError(error, OperationType.GET, path);
        }
      },
      mapError: mapFirebaseAuthError,
      onDiagnostic: logAuthDiagnostic,
      onStateChange: (snapshot) => {
        setSession(snapshot);
      },
    });
  }

  useEffect(() => {
    const controller = controllerRef.current!;
    controller.activate();
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      void controller.handleAuthStateChanged(nextUser);
    });

    return () => {
      controller.dispose();
      unsubscribe();
    };
  }, []);

  const signInWithGoogle = useCallback(async () => {
    controllerRef.current?.clearAuthError();
    setAuthBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      logAuthDiagnostic('signInWithGoogle', error);
      controllerRef.current?.setAuthError(mapFirebaseAuthError(error));
      throw error;
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const signOut = useCallback(async () => {
    controllerRef.current?.clearAuthError();
    setAuthBusy(true);
    try {
      await firebaseSignOut(auth);
    } catch (error) {
      logAuthDiagnostic('signOut', error);
      controllerRef.current?.setAuthError(mapFirebaseAuthError(error));
      throw error;
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    await controllerRef.current?.refreshProfile();
  }, []);

  const updateProfileLocal = useCallback((next: UserPrivateProfile) => {
    controllerRef.current?.updateProfileLocal(next);
  }, []);

  const clearAuthError = useCallback(() => {
    controllerRef.current?.clearAuthError();
  }, []);

  const profile = useMemo(
    () => selectBoundProfile(session.user, session.profileState),
    [session.profileState, session.user],
  );

  const staffRole = useMemo(
    () => selectBoundStaffRole(session.user, session.staffRoleState),
    [session.staffRoleState, session.user],
  );

  const isAdmin = useMemo(
    () => computeIsAdmin(session.user, session.staffRoleState, BOOTSTRAPPED_OWNER_EMAIL),
    [session.staffRoleState, session.user],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user: session.user,
      profile,
      staffRole,
      isAdmin,
      authReady: session.authReady,
      authBusy,
      authError: session.authError,
      dbReachable,
      signInWithGoogle,
      signOut,
      refreshProfile,
      updateProfileLocal,
      clearAuthError,
    }),
    [
      authBusy,
      clearAuthError,
      dbReachable,
      isAdmin,
      profile,
      refreshProfile,
      session.authError,
      session.authReady,
      session.user,
      signInWithGoogle,
      signOut,
      staffRole,
      updateProfileLocal,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
