import { initializeApp } from 'firebase/app';
import { connectAuthEmulator, getAuth } from 'firebase/auth';
import {
  connectFirestoreEmulator,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
} from 'firebase/firestore';
import { connectFunctionsEmulator, getFunctions } from 'firebase/functions';
import { config } from './config.ts';

const app = initializeApp(config.firebase);

export const auth = getAuth(app);

// The library is small, so it is kept on the device and the timeline opens instantly.
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});

export const functions = getFunctions(app, 'us-central1');

if (config.useEmulators) {
  const { auth: authPort, firestore: firestorePort, functions: functionsPort } = config.emulatorPorts;
  connectAuthEmulator(auth, `http://127.0.0.1:${authPort}`, { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', firestorePort);
  connectFunctionsEmulator(functions, '127.0.0.1', functionsPort);
}
