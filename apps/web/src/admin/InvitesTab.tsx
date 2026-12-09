import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { useEffect, useState, type FormEvent } from 'react';
import { INVITE_LABEL_MAX_LENGTH, generateInviteCode, paths, type InviteDoc } from '@replay/shared';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { db } from '../firebase.ts';
import { Button, ErrorNote, INPUT_CLASS, Input, Spinner } from '../ui.tsx';

interface Invite extends InviteDoc<Timestamp | null> {
  code: string;
}

const EXPIRY_CHOICES = [
  { days: 7, label: '1 week' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
];

const inviteLink = (code: string) => `${window.location.origin}/invite/${code}`;
const formatDay = (timestamp: Timestamp | null) =>
  timestamp ? timestamp.toDate().toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';

function InviteRow({ invite }: { invite: Invite }) {
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const used = invite.redeemedBy !== null;
  const expired = !used && invite.expiresAt !== null && invite.expiresAt.toMillis() < Date.now();

  const copy = async () => {
    await navigator.clipboard.writeText(inviteLink(invite.code));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <li className="flex flex-wrap items-center gap-3 py-4">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{invite.label || 'Unnamed invite'}</p>
        <p className="text-sm text-pencil">
          {used ? (
            `Used ${formatDay(invite.redeemedAt)}`
          ) : expired ? (
            <span className="text-danger">Expired {formatDay(invite.expiresAt)}</span>
          ) : (
            `Not used yet · expires ${formatDay(invite.expiresAt)}`
          )}
        </p>
      </div>
      {!used && !expired && (
        <Button onClick={copy}>
          <span aria-live="polite">{copied ? 'Copied' : 'Copy link'}</span>
        </Button>
      )}
      {confirming ? (
        <>
          <Button variant="danger" onClick={() => deleteDoc(doc(db, paths.invite(invite.code)))}>
            Delete invite
          </Button>
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            Keep
          </Button>
        </>
      ) : (
        <Button variant="ghost" onClick={() => setConfirming(true)}>
          Delete
        </Button>
      )}
    </li>
  );
}

export function InvitesTab() {
  const { user, libraryId, library } = useLibrary();
  const [invites, setInvites] = useState<Invite[] | null>(null);
  const [label, setLabel] = useState('');
  const [days, setDays] = useState(30);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      onSnapshot(
        // Sorted here rather than by the database, which would want an index for it.
        query(collection(db, paths.invites), where('libraryId', '==', libraryId)),
        // Estimated timestamps keep a brand-new invite at the top while the server confirms it.
        (snapshot) =>
          setInvites(
            snapshot.docs
              .map((d) => ({
                code: d.id,
                ...(d.data({ serverTimestamps: 'estimate' }) as InviteDoc<Timestamp | null>),
              }))
              .sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0)),
          ),
        () => setError('Could not load invites.'),
      ),
    [libraryId],
  );

  const create = async (event: FormEvent) => {
    event.preventDefault();
    setCreating(true);
    setError(null);
    const invite: InviteDoc<unknown> = {
      libraryId,
      label: label.trim(),
      createdBy: user.uid,
      createdAt: serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + days * 24 * 60 * 60 * 1000 - 60_000),
      redeemedBy: null,
      redeemedAt: null,
    };
    try {
      await setDoc(doc(db, paths.invite(generateInviteCode())), invite);
      setLabel('');
    } catch {
      setError('Could not create the invite. Check your connection and try again.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div>
      <form onSubmit={create} className="flex flex-wrap items-end gap-3 rounded-md border-[1.5px] border-ink bg-page p-4 shadow-hard">
        <label className="min-w-48 flex-1 text-sm">
          <span className="mb-1 block text-pencil">Who is it for?</span>
          <Input
            required
            maxLength={INVITE_LABEL_MAX_LENGTH}
            placeholder="Grandma"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-pencil">Expires in</span>
          <select value={days} onChange={(event) => setDays(Number(event.target.value))} className={INPUT_CLASS}>
            {EXPIRY_CHOICES.map((choice) => (
              <option key={choice.days} value={choice.days}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" variant="primary" disabled={creating || label.trim() === ''}>
          Create invite
        </Button>
      </form>
      <p className="mt-3 text-sm text-pencil">
        Each link works once and lets one person into {library?.name ?? 'this library'}, where they can see everything
        and add their own photos and videos. They sign in with Google, Apple or their email.
      </p>

      {error && <div className="mt-4"><ErrorNote>{error}</ErrorNote></div>}

      {invites === null ? (
        !error && <Spinner label="Loading invites" />
      ) : invites.length === 0 ? (
        <p className="py-12 text-center text-pencil">No invites yet.</p>
      ) : (
        <ul className="mt-2 divide-y divide-ink/20">
          {invites.map((invite) => (
            <InviteRow key={invite.code} invite={invite} />
          ))}
        </ul>
      )}
    </div>
  );
}
