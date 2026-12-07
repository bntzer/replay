import { onIdTokenChanged, signOut as firebaseSignOut, type User } from 'firebase/auth';
import { httpsCallable } from 'firebase/functions';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { INVITE_CODE_PATTERN, LIBRARY_ID_PATTERN, roleIn, type Role } from '@replay/shared';
import { failureMessage } from '../data/failure.ts';
import { clearMediaSessions } from '../data/media.ts';
import { auth, functions } from '../firebase.ts';

export type AuthState =
  | { status: 'loading' }
  | { status: 'signedOut' }
  /** `libs` holds the libraries this account belongs to, and its role in each. */
  | { status: 'signedIn'; user: User; libs: Readonly<Record<string, Role>> };

interface AuthContextValue {
  state: AuthState;
  /** Why the last invite could not be used, if it could not. */
  inviteError: string | null;
  redeeming: boolean;
  /** Remembers an invite code. It is redeemed as soon as someone is signed in. */
  acceptInvite: (code: string) => void;
  /** Re-reads the account's access, for someone who has just been made a member elsewhere. */
  recheckAccess: () => Promise<void>;
  signOut: () => Promise<void>;
}

const INVITE_KEY = 'replay.pendingInvite';
const LIBRARY_KEY = 'replay.library';
const AuthContext = createContext<AuthContextValue | null>(null);
const redeemInvite = httpsCallable<{ code: string }, { status: string; libraryId: string }>(functions, 'redeemInvite');

export const pendingInvite = () => localStorage.getItem(INVITE_KEY);

/** Pulls the code out of a pasted invite link, or accepts a bare code. */
export function extractInviteCode(text: string): string | null {
  const candidate = text.trim().split(/[/?#\s]/).filter(Boolean).pop() ?? '';
  return INVITE_CODE_PATTERN.test(candidate) ? candidate : null;
}

/** The library to open: the one last used on this device if it is still theirs, else the first. */
export function preferredLibrary(libs: Readonly<Record<string, Role>>): string | null {
  const ids = Object.keys(libs).sort();
  const remembered = localStorage.getItem(LIBRARY_KEY);
  return remembered && ids.includes(remembered) ? remembered : (ids[0] ?? null);
}

export const rememberLibrary = (libraryId: string) => localStorage.setItem(LIBRARY_KEY, libraryId);

function readLibs(claims: Record<string, unknown>): Record<string, Role> {
  const libs: Record<string, Role> = {};
  const claimed = claims.libs;
  if (claimed && typeof claimed === 'object') {
    for (const id of Object.keys(claimed)) {
      const role = LIBRARY_ID_PATTERN.test(id) ? roleIn(claims as { libs: Record<string, Role> }, id) : null;
      if (role) libs[id] = role;
    }
  }
  return libs;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [redeeming, setRedeeming] = useState(false);
  const [inviteCode, setInviteCode] = useState(pendingInvite);
  const redeemingCode = useRef<string | null>(null);

  useEffect(() => {
    // Only the latest change counts, however long an earlier one takes to read its token.
    let latest = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const read = async (user: User | null) => {
      const turn = ++latest;
      clearTimeout(retry);
      if (!user) {
        setState({ status: 'signedOut' });
        return;
      }
      try {
        const { claims } = await user.getIdTokenResult();
        if (turn === latest) setState({ status: 'signedIn', user, libs: readLibs(claims) });
      } catch (error) {
        if (turn !== latest) return;
        if ((error as { code?: string }).code === 'auth/network-request-failed') {
          // Offline with a token that has run out. Keep trying rather than throw them out.
          retry = setTimeout(() => void read(user), 3000);
        } else {
          // The account was removed, or its sign-in was ended from elsewhere.
          await firebaseSignOut(auth).catch(() => {});
          if (turn === latest) setState({ status: 'signedOut' });
        }
      }
    };

    const unsubscribe = onIdTokenChanged(auth, (user) => void read(user));
    return () => {
      latest += 1;
      clearTimeout(retry);
      unsubscribe();
    };
  }, []);

  const acceptInvite = useCallback((code: string) => {
    localStorage.setItem(INVITE_KEY, code);
    setInviteError(null);
    setInviteCode(code);
  }, []);

  // Redeem a remembered invite once someone is signed in. Someone who already
  // belongs to one family can be invited into another.
  const user = state.status === 'signedIn' ? state.user : null;
  useEffect(() => {
    if (!user || !inviteCode) return;
    if (redeemingCode.current === inviteCode) return;
    redeemingCode.current = inviteCode;
    setRedeeming(true);

    redeemInvite({ code: inviteCode })
      .then(({ data }) => {
        rememberLibrary(data.libraryId);
        // The new claim only appears in a fresh token. This also re-runs the listener above.
        return user.getIdToken(true);
      })
      .catch((error: unknown) => setInviteError(failureMessage(error, 'That invite could not be used.')))
      .finally(() => {
        localStorage.removeItem(INVITE_KEY);
        setInviteCode(null);
        redeemingCode.current = null;
        setRedeeming(false);
      });
  }, [user, inviteCode]);

  const recheckAccess = useCallback(async () => {
    await auth.currentUser?.getIdToken(true);
  }, []);

  const signOut = useCallback(async () => {
    await clearMediaSessions();
    setInviteError(null);
    await firebaseSignOut(auth);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ state, inviteError, redeeming, acceptInvite, recheckAccess, signOut }),
    [state, inviteError, redeeming, acceptInvite, recheckAccess, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider');
  return value;
}
