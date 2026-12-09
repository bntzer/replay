import { useState, type FormEvent } from 'react';
import { Button, CenteredPage, ErrorNote, Input, Spinner, Wordmark } from '../ui.tsx';
import { extractInviteCode, useAuth } from './AuthProvider.tsx';

/** Shown to someone who is signed in but is not a member. */
export function NotInvitedPage({ email }: { email: string | null }) {
  const { inviteError, redeeming, acceptInvite, recheckAccess, signOut } = useAuth();
  const [pasted, setPasted] = useState('');
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const code = extractInviteCode(pasted);
    if (!code) {
      setPasteError('That does not look like an invite link.');
      return;
    }
    setPasteError(null);
    acceptInvite(code);
  };

  const check = async () => {
    setChecking(true);
    try {
      await recheckAccess();
    } finally {
      setChecking(false);
    }
  };

  return (
    <CenteredPage>
      <div className="mb-8 text-center">
        <Wordmark className="text-5xl" />
      </div>
      {redeeming ? (
        <Spinner label="Using your invite" />
      ) : (
        <div className="space-y-4">
          <div className="rounded-md border-[1.5px] border-ink bg-page p-5 shadow-hard">
            <h1 className="font-display text-xl font-bold tracking-wide uppercase">You need an invite</h1>
            <p className="mt-2 text-sm text-pencil">
              {email ? (
                <>
                  You are signed in as <span className="text-ink">{email}</span>, but this account has not been
                  invited yet.
                </>
              ) : (
                'This account has not been invited yet.'
              )}{' '}
              Ask for an invite link, then open it or paste it here.
            </p>
            <form onSubmit={submit} className="mt-4 space-y-3">
              <label className="block">
                <span className="sr-only">Invite link</span>
                <Input placeholder="Paste your invite link" value={pasted} onChange={(event) => setPasted(event.target.value)} />
              </label>
              <Button type="submit" variant="primary" className="w-full" disabled={pasted.trim() === ''}>
                Use invite
              </Button>
            </form>
          </div>

          {(pasteError ?? inviteError) && <ErrorNote>{pasteError ?? inviteError}</ErrorNote>}

          <div className="flex justify-between">
            <Button variant="ghost" onClick={check} disabled={checking}>
              {checking ? 'Checking…' : 'Check again'}
            </Button>
            <Button variant="ghost" onClick={signOut}>
              Sign out
            </Button>
          </div>
        </div>
      )}
    </CenteredPage>
  );
}
