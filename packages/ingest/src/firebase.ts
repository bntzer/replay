import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type Auth, type UserRecord } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { Catalog } from '@replay/pipeline';
import { firebaseConfig } from './config.ts';

export interface Firebase {
  auth: Auth;
  db: Firestore;
  catalog: Catalog;
}

let opened: Firebase | null = null;

/** The Admin SDK, pointed at the project in `.env` or at the local emulators. */
export function openFirebase(): Firebase {
  if (opened) return opened;
  const config = firebaseConfig();
  if (getApps().length === 0) {
    initializeApp(
      config.emulator
        ? { projectId: config.projectId }
        : { projectId: config.projectId, credential: applicationDefault() },
    );
  }
  const db = getFirestore();
  opened = { auth: getAuth(), db, catalog: new Catalog(db) };
  return opened;
}

export async function findAccount(auth: Auth, email: string): Promise<UserRecord> {
  return auth.getUserByEmail(email).catch((error: { code?: string }) => {
    if (error.code === 'auth/user-not-found') {
      throw new Error(`No account for ${email} yet. Sign in to Replay once with that address, then run this again.`);
    }
    throw error;
  });
}
