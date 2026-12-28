import { doc, getDocFromServer } from 'firebase/firestore';
import { db, firebaseProjectId, firestoreDatabaseId } from './app';

let checked = false;

export async function testConnection(): Promise<boolean> {
  if (checked) {
    return true;
  }
  checked = true;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error(
        `Cloud Firestore (${firestoreDatabaseId}) in project "${firebaseProjectId}" is unreachable (client is offline). Ensure the Cloud Firestore API is enabled and the database is created in Firebase Console.`,
      );
      return false;
    }
    // Any server response (including not-found or permission-denied) proves reachability.
    return true;
  }
}
