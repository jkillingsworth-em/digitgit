import React, { useMemo, useState } from 'react';
import type { Location } from '../types';
import { useDb } from '../context/DbContext';
import { useActivity } from '../hooks/useActivity';
import { activityMatches, buildActivity, dayHeading, dayKey, type ActivityEvent } from '../utils/activity';
import { ActivityRow } from './RecentActivity';

interface ActivityPageProps {
  locations: Location[];
}

type Filter = 'all' | 'move' | 'count' | 'admin';

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'move', label: 'Moves' },
  { value: 'count', label: 'Counts' },
  { value: 'admin', label: 'Admin changes' },
];

const PAGE_SIZE = 100;
/** Most records read for one picked day or month, per kind (moves, counts, admin changes). */
const RANGE_LIMIT = 1000;

/** "2026-12" → Dec 1 to Jan 1; "2026-12-15" → that day. Local time. */
function rangeFor(month: string, day: string): { start: Date; end: Date } | undefined {
  if (day) {
    const [y, m, d] = day.split('-').map(Number);
    if (!y || !m || !d) return undefined;
    return { start: new Date(y, m - 1, d), end: new Date(y, m - 1, d + 1) };
  }
  if (month) {
    const [y, m] = month.split('-').map(Number);
    if (!y || !m) return undefined;
    return { start: new Date(y, m - 1, 1), end: new Date(y, m, 1) };
  }
  return undefined;
}

/** Full history of moves, cycle counts and admin changes, grouped by day. Pick a month or a day, filter by kind, and search. */
const ActivityPage: React.FC<ActivityPageProps> = ({ locations }) => {
  const db = useDb();
  const [filter, setFilter] = useState<Filter>('all');
  const [max, setMax] = useState(PAGE_SIZE);
  const [month, setMonth] = useState('');
  const [day, setDay] = useState('');
  const [search, setSearch] = useState('');

  const range = useMemo(() => rangeFor(month, day), [month, day]);
  const { transfers, counts, adminRecords, error } = useActivity(db, { max: range ? RANGE_LIMIT : max, range });

  const events = useMemo(() => {
    const names = new Map(locations.map(loc => [loc.id, loc.name]));
    const all = buildActivity(transfers, counts, id => names.get(id) || id, undefined, adminRecords)
      .filter(event => !range || (event.at >= range.start && event.at < range.end));
    return range ? all : all.slice(0, max);
  }, [transfers, counts, adminRecords, locations, range, max]);
  const shown = useMemo(
    () => events.filter(event => (filter === 'all' || event.kind === filter) && activityMatches(event, search)),
    [events, filter, search],
  );
  const days = useMemo(() => {
    const groups: { key: string; heading: string; events: ActivityEvent[] }[] = [];
    shown.forEach(event => {
      const key = dayKey(event.at);
      const last = groups[groups.length - 1];
      if (last && last.key === key) last.events.push(event);
      else groups.push({ key, heading: dayHeading(event.at), events: [event] });
    });
    return groups;
  }, [shown]);

  const showNewest = () => { setMonth(''); setDay(''); setMax(PAGE_SIZE); };
  const tabClass = (active: boolean) => `inline-flex items-center border-b-2 px-0.5 py-2.5 text-sm transition-colors whitespace-nowrap ${active ? 'border-em-red font-semibold text-em-ink' : 'border-transparent font-medium text-neutral-500 hover:text-em-ink'}`;
  const rangeLabel = day
    ? new Date(`${day}T00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
    : month ? new Date(`${month}-01T00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : '';
  const hitLimit = Boolean(range) && (transfers.length >= RANGE_LIMIT || counts.length >= RANGE_LIMIT || adminRecords.length >= RANGE_LIMIT);

  return (
    <div className="animate-fade-in-down">
      <div className="mb-4">
        <div className="text-[13px] text-neutral-500">Admin</div>
        <h1 className="text-[26px] font-bold leading-8 tracking-tight text-em-ink">Recent activity</h1>
        <p className="text-neutral-500">Moves, counts and admin changes across the app, grouped by day. Pick a month or a day to go back in time.</p>

        <div className="mt-4 flex flex-col gap-3 rounded-lg border border-neutral-200 bg-white p-3 lg:flex-row lg:items-end">
          <label className="!mb-0 flex flex-col text-xs font-semibold text-neutral-600">
            Month
            <input type="month" value={month} onChange={e => { setMonth(e.target.value); setDay(''); }} className="form-control mt-1 !w-full lg:!w-44" />
          </label>
          <label className="!mb-0 flex flex-col text-xs font-semibold text-neutral-600">
            Day
            <input type="date" value={day} onChange={e => { setDay(e.target.value); setMonth(''); }} className="form-control mt-1 !w-full lg:!w-44" />
          </label>
          <label className="!mb-0 flex flex-1 flex-col text-xs font-semibold text-neutral-600">
            Search
            <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Part number, person, location or words…" className="form-control mt-1" />
          </label>
          {(month || day) && (
            <button type="button" onClick={showNewest} className="h-10 shrink-0 rounded-md border border-neutral-300 bg-white px-3 text-sm font-semibold text-em-ink hover:bg-neutral-50">Show newest</button>
          )}
        </div>

        <nav className="mt-3 flex gap-6 overflow-x-auto border-b border-neutral-200" aria-label="Activity filter">
          {FILTERS.map(option => (
            <button key={option.value} type="button" onClick={() => setFilter(option.value)} className={tabClass(filter === option.value)} aria-pressed={filter === option.value}>
              {option.label}
            </button>
          ))}
        </nav>
        <p className="mt-2 text-sm text-neutral-600" role="status">
          {rangeLabel ? <><b className="font-semibold text-em-ink">{rangeLabel}</b> · </> : 'Newest first · '}
          {shown.length.toLocaleString()} {shown.length === 1 ? 'entry' : 'entries'}{search.trim() ? ` matching “${search.trim()}”` : ''}
          {hitLimit && ' · showing the latest 1,000 of each kind; pick a single day to see the rest'}
        </p>
      </div>

      {error ? (
        <p className="rounded-lg border border-neutral-200 bg-white px-5 py-4 text-sm text-neutral-500">Activity couldn’t be loaded.</p>
      ) : days.length === 0 ? (
        <p className="rounded-lg border border-neutral-200 bg-white px-5 py-6 text-center text-sm text-neutral-500">
          {search.trim() ? 'Nothing matches that search here.' : rangeLabel ? `Nothing recorded for ${rangeLabel}.` : 'Nothing yet. Moves, counts and changes show up here.'}
        </p>
      ) : (
        <div className="space-y-4">
          {days.map(group => (
            <section key={group.key} className="overflow-clip rounded-lg border border-neutral-200 bg-white">
              <h2 className="!mb-0 sticky top-0 z-10 flex items-center justify-between border-b border-neutral-200 bg-em-page px-5 py-2 text-sm font-semibold text-em-ink">
                <span>{group.heading}</span>
                <span className="text-xs font-normal text-neutral-500">{group.events.length} {group.events.length === 1 ? 'entry' : 'entries'}</span>
              </h2>
              <ul className="divide-y divide-neutral-200">
                {group.events.map(event => <ActivityRow key={event.id} event={event} timeOnly />)}
              </ul>
            </section>
          ))}
        </div>
      )}

      {!range && events.length >= max && (
        <div className="mt-4 text-center">
          <button type="button" onClick={() => setMax(current => current + PAGE_SIZE)} className="rounded-md border border-neutral-300 bg-white px-4 py-2 text-sm font-semibold text-em-ink hover:bg-neutral-50">
            Show older
          </button>
        </div>
      )}
    </div>
  );
};

export default ActivityPage;
