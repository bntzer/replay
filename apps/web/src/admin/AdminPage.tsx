import { useState } from 'react';
import { Link } from 'react-router';
import { formatBytes } from '@replay/shared';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { Page } from '../stream/StreamPage.tsx';
import { AnalysisTab } from './AnalysisTab.tsx';
import { InvitesTab } from './InvitesTab.tsx';
import { MembersTab } from './MembersTab.tsx';
import { TagsTab } from './TagsTab.tsx';
import { UploadsTab } from './UploadsTab.tsx';

const TABS = [
  { id: 'members', label: 'Members', panel: MembersTab },
  { id: 'invites', label: 'Invites', panel: InvitesTab },
  { id: 'uploads', label: 'Uploads', panel: UploadsTab },
  { id: 'tags', label: 'Tags', panel: TagsTab },
  { id: 'analysis', label: 'Analysis', panel: AnalysisTab },
] as const;

type TabId = (typeof TABS)[number]['id'];

export function AdminPage() {
  const { library } = useLibrary();
  const [active, setActive] = useState<TabId>('members');
  const Panel = TABS.find((tab) => tab.id === active)?.panel ?? MembersTab;

  return (
    <Page>
      <div className="mx-auto max-w-4xl pt-4">
        <h1 className="font-display text-3xl font-semibold">{library?.name ?? 'Library'}</h1>
        {library && (
          <p className="mt-1 text-sm text-stone-400">
            {library.photoCount.toLocaleString()} {library.photoCount === 1 ? 'photo' : 'photos'} ·{' '}
            {library.videoCount.toLocaleString()} {library.videoCount === 1 ? 'video' : 'videos'} ·{' '}
            {formatBytes(library.originalBytes)} of originals ·{' '}
            <Link to="/import" className="text-amber-400 hover:underline">
              Import progress
            </Link>
          </p>
        )}

        <div role="tablist" aria-label="Library settings" className="mt-5 flex gap-1 border-b border-stone-800">
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-selected={active === tab.id}
              aria-controls={`panel-${tab.id}`}
              onClick={() => setActive(tab.id)}
              className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-medium transition ${
                active === tab.id ? 'border-amber-400 text-amber-400' : 'border-transparent text-stone-400 hover:text-stone-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div role="tabpanel" id={`panel-${active}`} aria-labelledby={`tab-${active}`} className="pt-6">
          <Panel />
        </div>
      </div>
    </Page>
  );
}
