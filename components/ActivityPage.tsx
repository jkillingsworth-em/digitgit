import React, { useState } from 'react';
import type { Location } from '../types';
import RecentActivity from './RecentActivity';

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

/** Full history of moves, cycle counts and admin changes, newest first. */
const ActivityPage: React.FC<ActivityPageProps> = ({ locations }) => {
  const [filter, setFilter] = useState<Filter>('all');
  const [max, setMax] = useState(PAGE_SIZE);
  const [shown, setShown] = useState(0);
  const tabClass = (active: boolean) => `inline-flex items-center border-b-2 px-0.5 py-2.5 text-sm transition-colors whitespace-nowrap ${active ? 'border-em-red font-semibold text-em-ink' : 'border-transparent font-medium text-neutral-500 hover:text-em-ink'}`;

  return (
    <div className="animate-fade-in-down">
      <div className="mb-4">
        <div className="text-[13px] text-neutral-500">Admin</div>
        <h1 className="text-[26px] font-bold leading-8 tracking-tight text-em-ink">Recent activity</h1>
        <p className="text-neutral-500">Moves, counts and admin changes across the app, newest first.</p>
        <nav className="mt-4 flex gap-6 overflow-x-auto border-b border-neutral-200" aria-label="Activity filter">
          {FILTERS.map(option => (
            <button key={option.value} type="button" onClick={() => { setFilter(option.value); setMax(PAGE_SIZE); }} className={tabClass(filter === option.value)} aria-pressed={filter === option.value}>
              {option.label}
            </button>
          ))}
        </nav>
      </div>
      <section className="overflow-hidden rounded-lg border border-neutral-200 bg-white">
        <RecentActivity
          locations={locations}
          max={max}
          kind={filter === 'all' ? undefined : filter}
          showDate
          onCountChange={setShown}
          emptyText={filter === 'all' ? 'Nothing yet. Moves, counts and changes show up here.' : 'Nothing of this kind yet.'}
        />
      </section>
      {shown >= max && (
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
