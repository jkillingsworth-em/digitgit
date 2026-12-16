import { useEffect, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query, where, type Firestore } from 'firebase/firestore';
import type { AdminRecord, CountRecord, TransferRecord } from '../utils/activity';

/** Live moves, cycle counts and admin changes: the latest across the app, or everything about one part. */
export function useActivity(db: Firestore, options: { itemId?: string; max?: number; range?: { start: Date; end: Date } } = {}) {
  const { itemId, max = 30, range } = options;
  const startMs = range?.start.getTime();
  const endMs = range?.end.getTime();
  const [transfers, setTransfers] = useState<TransferRecord[]>([]);
  const [counts, setCounts] = useState<CountRecord[]>([]);
  const [adminRecords, setAdminRecords] = useState<AdminRecord[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    // With a date range, only that window is read (start inclusive, end exclusive).
    const start = startMs !== undefined ? new Date(startMs) : undefined;
    const end = endMs !== undefined ? new Date(endMs) : undefined;
    const transferQuery = itemId
      ? query(collection(db, 'transfers'), where('itemId', '==', itemId))
      : start && end
        ? query(collection(db, 'transfers'), where('createdAt', '>=', start), where('createdAt', '<', end), orderBy('createdAt', 'desc'), limit(max))
        : query(collection(db, 'transfers'), orderBy('createdAt', 'desc'), limit(max));
    const unsubscribeTransfers = onSnapshot(
      transferQuery,
      snap => setTransfers(snap.docs.map(d => ({ id: d.id, ...(d.data() as Omit<TransferRecord, 'id'>) }))),
      err => setError(err.message),
    );
    const unsubscribeCounts = onSnapshot(
      !itemId && start && end
        ? query(collection(db, 'cycleCounts'), where('completedAt', '>=', start.toISOString()), where('completedAt', '<', end.toISOString()), orderBy('completedAt', 'desc'), limit(max))
        : query(collection(db, 'cycleCounts'), orderBy('completedAt', 'desc'), limit(itemId ? 100 : max)),
      snap => setCounts(snap.docs.map(d => ({ id: d.id, ...(d.data() as Omit<CountRecord, 'id'>) }))),
      err => setError(err.message),
    );
    const adminQuery = itemId
      ? query(collection(db, 'activity'), where('itemIds', 'array-contains', itemId), limit(100))
      : start && end
        ? query(collection(db, 'activity'), where('at', '>=', start), where('at', '<', end), orderBy('at', 'desc'), limit(max))
        : query(collection(db, 'activity'), orderBy('at', 'desc'), limit(max));
    const unsubscribeAdmin = onSnapshot(
      adminQuery,
      snap => setAdminRecords(snap.docs.map(d => ({ id: d.id, ...(d.data() as Omit<AdminRecord, 'id'>) }))),
      err => setError(err.message),
    );
    return () => { unsubscribeTransfers(); unsubscribeCounts(); unsubscribeAdmin(); };
  }, [db, itemId, max, startMs, endMs]);

  return { transfers, counts, adminRecords, error };
}
