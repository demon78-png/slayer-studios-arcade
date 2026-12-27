import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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

function extractFriendlyAuthError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (raw.includes('auth/popup-closed-by-user')) {
    return 'Sign-in was canceled before completion.';
  }
  if (raw.includes('auth/popup-blocked')) {
    return 'The sign-in popup was blocked by your browser. Please allow popups and try again.';
  }
  if (raw.includes('auth/unauthorized-domain')) {
    return 'This preview domain is not yet authorized in Firebase Authentication.';
  }
  if (raw.includes('auth/network-request-failed')) {
    return 'Network error while contacting Firebase Authentication. Check your connection and retry.';
  }
  try {
    const parsed = JSON.parse(raw) as { error?: string };
    if (parsed && typeof parsed.error === 'string') {
      return parsed.error;
    }
  } catch {
    // Keep original message.
  }
  return raw || 'Unable to complete authentication.';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const { preference } = useTheme();
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserPrivateProfile | null>(null);
  const [staffRole, setStaffRole] = useState<StaffRoleName | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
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
    async (firebaseUser: User) => {
      const userPath = `users/${firebaseUser.uid}`;
      const publicPath = `publicProfiles/${firebaseUser.uid}`;
      const staffPath = `staffRoles/${firebaseUser.uid}`;

      const userRef = doc(db, 'users', firebaseUser.uid);
      let existingSnap;
      try {
        existingSnap = await getDoc(userRef);
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, userPath);
      }

      if (existingSnap.exists()) {
        setProfile(existingSnap.data() as UserPrivateProfile);
      } else if (firebaseUser.email && firebaseUser.emailVerified) {
        const displayName = sanitizeDisplayName(firebaseUser.displayName, firebaseUser.email);
        const safePhotoUrl = sanitizeOptionalHttpsUrl(firebaseUser.photoURL);

        const validatedPrivate = userPrivateCreateSchema.parse({
          uid: firebaseUser.uid,
          email: firebaseUser.email,
          displayName,
          photoUrl: safePhotoUrl,
          themePreference: preference,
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
          handleFirestoreError(error, OperationType.WRITE, `${userPath}+${publicPath}`);
        }

        try {
          const createdSnap = await getDoc(userRef);
          if (createdSnap.exists()) {
            setProfile(createdSnap.data() as UserPrivateProfile);
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.GET, userPath);
        }
      }

      try {
        const staffSnap = await getDoc(doc(db, 'staffRoles', firebaseUser.uid));
        if (staffSnap.exists()) {
          const roleValue = staffSnap.data().role as StaffRoleName | undefined;
          setStaffRole(roleValue ?? null);
        } else {
          setStaffRole(null);
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, staffPath);
      }
    },
    [preference],
  );

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setAuthError(null);
      setUser(nextUser);

      if (!nextUser) {
        setProfile(null);
        setStaffRole(null);
        setAuthReady(true);
        return;
      }

      try {
        await syncUserDocuments(nextUser);
      } catch (error) {
        setAuthError(extractFriendlyAuthError(error));
      } finally {
        setAuthReady(true);
      }
    });

    return unsubscribe;
  }, [syncUserDocuments]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error) {
      setAuthError(extractFriendlyAuthError(error));
      throw error;
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const signOut = useCallback(async () => {
    setAuthError(null);
    setAuthBusy(true);
    try {
      await firebaseSignOut(auth);
    } catch (error) {
      setAuthError(extractFriendlyAuthError(error));
      throw error;
    } finally {
      setAuthBusy(false);
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    if (!user) return;
    const path = `users/${user.uid}`;
    try {
      const snap = await getDoc(doc(db, 'users', user.uid));
      if (snap.exists()) {
        setProfile(snap.data() as UserPrivateProfile);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }
  }, [user]);

  const updateProfileLocal = useCallback((next: UserPrivateProfile) => {
    setProfile(next);
  }, []);

  const clearAuthError = useCallback(() => {
    setAuthError(null);
  }, []);

  const isAdmin = useMemo(() => {
    if (!user || !user.emailVerified) {
      return false;
    }
    if (user.email === BOOTSTRAPPED_OWNER_EMAIL) {
      return true;
    }
    return staffRole === 'owner' || staffRole === 'admin';
  }, [staffRole, user]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      profile,
      staffRole,
      isAdmin,
      authReady,
      authBusy,
      authError,
      dbReachable,
      signInWithGoogle,
      signOut,
      refreshProfile,
      updateProfileLocal,
      clearAuthError,
    }),
    [
      authBusy,
      authError,
      authReady,
      clearAuthError,
      dbReachable,
      isAdmin,
      profile,
      refreshProfile,
      signInWithGoogle,
      signOut,
      staffRole,
      updateProfileLocal,
      user,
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
