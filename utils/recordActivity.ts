import { addDoc, collection, serverTimestamp, type Firestore } from 'firebase/firestore';
import { auth } from '../firebase';
import { capActivity, type AdminActivity } from './adminLog';

/**
 * Saves an admin change to the `activity` collection. Best effort: a failure here is logged
 * but never undoes or blocks the change that was just saved.
 */
export async function recordActivity(db: Firestore, entry: AdminActivity): Promise<void> {
  const capped = capActivity(entry);
  if (capped.lines.length === 0 && !capped.title) return;
  try {
    await addDoc(collection(db, 'activity'), {
      ...capped,
      by: auth.currentUser?.email || 'unknown',
      at: serverTimestamp(),
    });
  } catch (error) {
    console.warn('Could not record activity', error);
  }
}
