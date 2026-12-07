import { collection, onSnapshot, type Timestamp } from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { paths, type MemberDoc, type Role } from '@replay/shared';
import { failureMessage, removeMember, setMemberRole } from '../data/actions.ts';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { db } from '../firebase.ts';
import { Button, ErrorNote, Spinner } from '../ui.tsx';

interface Member extends MemberDoc<Timestamp> {
  uid: string;
}

const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', member: 'Member' };
const ROLE_ORDER: Record<Role, number> = { owner: 0, admin: 1, member: 2 };

function MemberRow({ member, isSelf, viewerRole }: { member: Member; isSelf: boolean; viewerRole: Role | null }) {
  const { libraryId } = useLibrary();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = member.displayName || member.email || 'Unnamed member';

  // The owner stays. Admins are the owner's to appoint and to remove.
  const canRemove = !isSelf && member.role !== 'owner' && (member.role === 'member' || viewerRole === 'owner');
  const canChangeRole = !isSelf && viewerRole === 'owner' && member.role !== 'owner';

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(failureMessage(failure, fallback));
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="py-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">
            {name}
            {isSelf && <span className="font-normal text-stone-500"> (you)</span>}
          </p>
          <p className="truncate text-sm text-stone-400">
            {member.displayName && member.email ? `${member.email} · ` : ''}
            {ROLE_LABEL[member.role]}
          </p>
        </div>
        {canChangeRole && !confirming && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              run(
                () => setMemberRole({ libraryId, uid: member.uid, role: member.role === 'admin' ? 'member' : 'admin' }),
                `Could not change ${name}'s role. Try again.`,
              )
            }
          >
            {member.role === 'admin' ? 'Make a member' : 'Make an admin'}
          </Button>
        )}
        {canRemove &&
          (confirming ? (
            <>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => run(() => removeMember({ libraryId, uid: member.uid }), `Could not remove ${name}. Try again.`)}
              >
                {busy ? 'Removing…' : 'Remove access'}
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>
                Keep
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => setConfirming(true)} disabled={busy}>
              Remove
            </Button>
          ))}
      </div>
      {confirming && !error && (
        <p className="mt-2 text-sm text-stone-400">
          {name} will need a new invite to come back. What they added stays in the library. Their access ends within
          about an hour, and anything they already have open can stay viewable for up to 12 hours after that.
        </p>
      )}
      {error && (
        <div className="mt-2">
          <ErrorNote>{error}</ErrorNote>
        </div>
      )}
    </li>
  );
}

export function MembersTab() {
  const { user, libraryId, role } = useLibrary();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      onSnapshot(
        collection(db, paths.members(libraryId)),
        (snapshot) =>
          setMembers(
            snapshot.docs
              .map((d) => ({ uid: d.id, ...(d.data() as MemberDoc<Timestamp>) }))
              .sort(
                (a, b) =>
                  ROLE_ORDER[a.role] - ROLE_ORDER[b.role] ||
                  (a.displayName || a.email || '').localeCompare(b.displayName || b.email || ''),
              ),
          ),
        () => setError('Could not load members.'),
      ),
    [libraryId],
  );

  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (members === null) return <Spinner label="Loading members" />;

  return (
    <>
      <p className="text-sm text-stone-500">
        Everyone here can see the whole library and add to it. Admins can also edit and delete anything, invite people
        and remove members.{role === 'owner' ? '' : ' Only the owner can change who is an admin.'}
      </p>
      <ul className="mt-2 divide-y divide-stone-800">
        {members.map((member) => (
          <MemberRow key={member.uid} member={member} isSelf={member.uid === user.uid} viewerRole={role} />
        ))}
      </ul>
    </>
  );
}
