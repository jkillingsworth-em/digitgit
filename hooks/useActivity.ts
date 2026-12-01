import { useEffect, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query, where, type Firestore } from 'firebase/firestore';
import type { CountRecord, TransferRecord } from '../utils/activity';

/** Live moves and cycle counts: the latest across the app, or all moves of one part. */
export function useActivity(db: Firestore, options: { itemId?: string; max?: number } = {}) {
  const { itemId, max = 30 } = options;
  const [transfers, setTransfers] = useState<TransferRecord[]>([]);
  const [counts, setCounts] = useState<CountRecord[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    const transferQuery = itemId
      ? query(collection(db, 'transfers'), where('itemId', '==', itemId))
      : query(collection(db, 'transfers'), orderBy('createdAt', 'desc'), limit(max));
    const unsubscribeTransfers = onSnapshot(
      transferQuery,
      snap => setTransfers(snap.docs.map(d => ({ id: d.id, ...(d.data() as Omit<TransferRecord, 'id'>) }))),
      err => setError(err.message),
    );
    const unsubscribeCounts = onSnapshot(
      query(collection(db, 'cycleCounts'), orderBy('completedAt', 'desc'), limit(itemId ? 100 : max)),
      snap => setCounts(snap.docs.map(d => ({ id: d.id, ...(d.data() as Omit<CountRecord, 'id'>) }))),
      err => setError(err.message),
    );
    return () => { unsubscribeTransfers(); unsubscribeCounts(); };
  }, [db, itemId, max]);

  return { transfers, counts, error };
}
