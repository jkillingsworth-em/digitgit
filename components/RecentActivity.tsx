import React, { useEffect, useMemo } from 'react';
import type { Location } from '../types';
import { useDb } from '../context/DbContext';
import { useActivity } from '../hooks/useActivity';
import { buildActivity, timeAgo, type ActivityEvent } from '../utils/activity';
import { ArrowRightLeftIcon } from './icons/ArrowRightLeftIcon';
import { CheckIcon } from './icons/CheckIcon';
import { PencilSquareIcon } from './icons/PencilSquareIcon';

interface RecentActivityProps {
  locations: Location[];
  /** Show the history of one part instead of the whole app. */
  itemId?: string;
  max?: number;
  emptyText?: string;
  /** Only show one kind of event. */
  kind?: 'move' | 'count' | 'admin';
  /** Show the full date and time under the "time ago". */
  showDate?: boolean;
  /** Told how many events are showing, so a page can hide "Show older" at the end. */
  onCountChange?: (count: number) => void;
}

/** Moves, cycle counts and admin changes, newest first. */
const RecentActivity: React.FC<RecentActivityProps> = ({ locations, itemId, max = 8, emptyText = 'Nothing yet. Moves, counts and changes show up here.', kind, showDate = false, onCountChange }) => {
  const db = useDb();
  const { transfers, counts, adminRecords, error } = useActivity(db, { itemId, max: Math.max(max, 20) });
  const events = useMemo(() => {
    const names = new Map(locations.map(loc => [loc.id, loc.name]));
    return buildActivity(transfers, counts, id => names.get(id) || id, itemId, adminRecords)
      .filter(event => !kind || event.kind === kind)
      .slice(0, max);
  }, [transfers, counts, adminRecords, locations, itemId, max, kind]);

  useEffect(() => { onCountChange?.(events.length); }, [events.length, onCountChange]);

  if (error) return <p className="px-5 py-4 text-sm text-neutral-500">Activity couldn’t be loaded.</p>;
  if (events.length === 0) return <p className="px-5 py-6 text-center text-sm text-neutral-500">{emptyText}</p>;

  return (
    <ul className="divide-y divide-neutral-200">
      {events.map(event => <ActivityRow key={event.id} event={event} showDate={showDate} />)}
    </ul>
  );
};

/** One line of activity: icon, what happened, when and who. */
export const ActivityRow: React.FC<{ event: ActivityEvent; showDate?: boolean; timeOnly?: boolean }> = ({ event, showDate = false, timeOnly = false }) => (
  <li className="flex items-start gap-3 px-5 py-3">
    <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${event.kind === 'admin' ? 'bg-red-50 text-em-red' : event.kind === 'move' ? 'bg-neutral-100 text-em-ink' : event.status === 'pending' ? 'bg-amber-100 text-amber-900' : event.status === 'rejected' || event.status === 'reversed' ? 'bg-red-50 text-em-red' : 'bg-green-50 text-green-800'}`}>
      {event.kind === 'admin' ? <PencilSquareIcon className="h-4 w-4" /> : event.kind === 'move' ? <ArrowRightLeftIcon className="h-4 w-4" /> : <CheckIcon className="h-4 w-4" />}
    </span>
    <div className="min-w-0 flex-1">
      <div className="truncate font-semibold text-em-ink">{event.title}</div>
      <div className="truncate text-[13px] text-neutral-500">{event.detail}</div>
    </div>
    <div className="shrink-0 text-right text-xs text-neutral-500">
      {timeOnly ? (
        <div title={event.at.toLocaleString()}>{event.at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</div>
      ) : (
        <>
          <div title={event.at.toLocaleString()}>{timeAgo(event.at)}</div>
          {showDate && <div>{event.at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} · {event.at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</div>}
        </>
      )}
      <div>{event.who}</div>
    </div>
  </li>
);

export default RecentActivity;
