import { initializeApp, type FirebaseOptions } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const firebaseConfig: FirebaseOptions = {
  apiKey:
    import.meta.env.VITE_FIREBASE_API_KEY ||
    'AIzaSyAFkIin877R3lNovgjkqficBzRH_NcmiuE',
  authDomain:
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ||
    'slayer-studio-arcade.firebaseapp.com',
  projectId:
    import.meta.env.VITE_FIREBASE_PROJECT_ID || 'slayer-studio-arcade',
  storageBucket:
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ||
    'slayer-studio-arcade.firebasestorage.app',
  messagingSenderId:
    import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '984590971789',
  appId:
    import.meta.env.VITE_FIREBASE_APP_ID ||
    '1:984590971789:web:b6b132d1b3a1d4ac7503c4',
};

const configuredDatabaseId = (
  import.meta.env.VITE_FIREBASE_DATABASE_ID || ''
).trim();

const app = initializeApp(firebaseConfig);

export const db =
  configuredDatabaseId && configuredDatabaseId !== '(default)'
    ? getFirestore(app, configuredDatabaseId)
    : getFirestore(app);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
export const firebaseProjectId = firebaseConfig.projectId ?? 'slayer-studio-arcade';
export const firestoreDatabaseId = configuredDatabaseId || '(default)';
