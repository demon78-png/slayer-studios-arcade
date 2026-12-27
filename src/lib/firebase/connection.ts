import { doc, getDocFromServer } from 'firebase/firestore';
import { db } from './app';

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
      console.error('Please check your Firebase configuration: client is offline.');
      return false;
    }
    // Any server response (including not-found or permission-denied) proves reachability.
    return true;
  }
}
