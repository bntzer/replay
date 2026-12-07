import {
  GoogleAuthProvider,
  OAuthProvider,
  sendSignInLinkToEmail,
  signInWithPopup,
  type AuthProvider as FirebaseAuthProvider,
} from 'firebase/auth';
import { useState, type FormEvent } from 'react';
import { auth } from '../firebase.ts';
import { Button, CenteredPage, ErrorNote, Input, Wordmark } from '../ui.tsx';
import { pendingInvite } from './AuthProvider.tsx';

export const EMAIL_FOR_SIGN_IN_KEY = 'replay.emailForSignIn';

/** Closing the pop-up is a choice, not a failure. */
const DISMISSED = new Set(['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled']);

function GoogleLogo() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" aria-hidden="true">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
    </svg>
  );
}

function AppleLogo() {
  return (
    <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true">
      <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
    </svg>
  );
}

export function SignInPage() {
  const invited = pendingInvite() !== null;
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const attempt = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      const code = (caught as { code?: string }).code ?? '';
      if (!DISMISSED.has(code)) setError('Sign-in did not go through. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const withPopup = (provider: FirebaseAuthProvider) => attempt(() => signInWithPopup(auth, provider));

  const sendLink = (event: FormEvent) => {
    event.preventDefault();
    const address = email.trim();
    void attempt(async () => {
      await sendSignInLinkToEmail(auth, address, {
        url: `${window.location.origin}/signin/email`,
        handleCodeInApp: true,
      });
      // Needed to finish signing in when the link is opened on this device.
      localStorage.setItem(EMAIL_FOR_SIGN_IN_KEY, address);
      setSentTo(address);
    });
  };

  return (
    <CenteredPage>
      <div className="mb-8 text-center">
        <Wordmark className="text-5xl" />
        <p className="mt-3 text-stone-400">
          {invited ? 'You have been invited. Sign in to see the photos and videos.' : 'Your family’s photos and videos, all in one place.'}
        </p>
      </div>

      {sentTo ? (
        <div className="rounded-xl bg-stone-900 p-5 text-center">
          <h2 className="font-medium">Check your email</h2>
          <p className="mt-2 text-sm text-stone-400">
            We sent a sign-in link to <span className="text-stone-200">{sentTo}</span>. Open it on this device.
          </p>
          <Button variant="ghost" className="mt-4" onClick={() => setSentTo(null)}>
            Use a different way
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <Button
            className="w-full bg-white py-3 text-stone-900 hover:bg-stone-200"
            disabled={busy}
            onClick={() => withPopup(new GoogleAuthProvider())}
          >
            <GoogleLogo />
            Continue with Google
          </Button>
          <Button
            className="w-full bg-white py-3 text-stone-900 hover:bg-stone-200"
            disabled={busy}
            onClick={() => {
              const apple = new OAuthProvider('apple.com');
              apple.addScope('email');
              apple.addScope('name');
              void withPopup(apple);
            }}
          >
            <AppleLogo />
            Continue with Apple
          </Button>

          <div className="flex items-center gap-3 py-2 text-xs text-stone-500">
            <div className="h-px flex-1 bg-stone-800" />
            or
            <div className="h-px flex-1 bg-stone-800" />
          </div>

          <form onSubmit={sendLink} className="space-y-3">
            <label className="block">
              <span className="sr-only">Email address</span>
              <Input
                type="email"
                required
                autoComplete="email"
                placeholder="Email address"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <Button type="submit" className="w-full py-3" disabled={busy || email.trim() === ''}>
              Email me a sign-in link
            </Button>
          </form>

          {error && <ErrorNote>{error}</ErrorNote>}
        </div>
      )}

      <p className="mt-8 text-center text-xs text-stone-500">Replay is private. You need an invite to get in.</p>
    </CenteredPage>
  );
}
