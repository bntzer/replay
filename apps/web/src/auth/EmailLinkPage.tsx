import { isSignInWithEmailLink, signInWithEmailLink } from 'firebase/auth';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import { auth } from '../firebase.ts';
import { Button, CenteredPage, ErrorNote, Input, Spinner, Wordmark } from '../ui.tsx';
import { EMAIL_FOR_SIGN_IN_KEY } from './SignInPage.tsx';

/** Where the emailed sign-in link lands. */
export function EmailLinkPage() {
  const navigate = useNavigate();
  const link = useRef(window.location.href).current;
  const valid = isSignInWithEmailLink(auth, link);
  const remembered = useRef(localStorage.getItem(EMAIL_FOR_SIGN_IN_KEY)).current;
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  const finish = async (address: string) => {
    setError(null);
    try {
      await signInWithEmailLink(auth, address, link);
      localStorage.removeItem(EMAIL_FOR_SIGN_IN_KEY);
      navigate('/', { replace: true });
    } catch {
      setError('That link has expired or was already used. Request a new one.');
    }
  };

  useEffect(() => {
    if (!valid || !remembered || started.current) return;
    started.current = true;
    void finish(remembered);
    // Runs once, for the link this page was opened with.
  }, []);

  if (!valid) return <Navigate to="/" replace />;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void finish(email.trim());
  };

  return (
    <CenteredPage>
      <div className="mb-8 text-center">
        <Wordmark className="text-5xl" />
      </div>
      {remembered && !error ? (
        <Spinner label="Signing in" />
      ) : (
        <div className="space-y-3">
          {/* The link was opened on a different device than the one that asked for it. */}
          {!remembered && (
            <form onSubmit={submit} className="space-y-3">
              <p className="text-sm text-stone-400">Confirm the email address this link was sent to.</p>
              <Input
                type="email"
                required
                autoComplete="email"
                placeholder="Email address"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
              <Button type="submit" variant="primary" className="w-full py-3">
                Sign in
              </Button>
            </form>
          )}
          {error && <ErrorNote>{error}</ErrorNote>}
          <p className="text-center text-sm">
            <Link to="/" className="text-amber-400 hover:underline">
              Back to sign-in
            </Link>
          </p>
        </div>
      )}
    </CenteredPage>
  );
}
