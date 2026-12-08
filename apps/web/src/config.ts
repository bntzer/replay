function required(name: string): string {
  const value = import.meta.env[name] as string | undefined;
  if (!value) {
    throw new Error(`${name} is not set. Copy apps/web/.env.example to .env.production and fill it in.`);
  }
  return value;
}

function port(name: string, fallback: number): number {
  const value = Number(import.meta.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export const config = {
  firebase: {
    apiKey: required('VITE_FIREBASE_API_KEY'),
    authDomain: required('VITE_FIREBASE_AUTH_DOMAIN'),
    projectId: required('VITE_FIREBASE_PROJECT_ID'),
    appId: required('VITE_FIREBASE_APP_ID'),
  },
  mediaBaseUrl: required('VITE_MEDIA_BASE_URL').replace(/\/+$/, ''),
  useEmulators: import.meta.env.VITE_USE_EMULATORS === 'true',
  /** For a second set of emulators beside the usual one. */
  emulatorPorts: {
    auth: port('VITE_AUTH_EMULATOR_PORT', 9099),
    firestore: port('VITE_FIRESTORE_EMULATOR_PORT', 8080),
    functions: port('VITE_FUNCTIONS_EMULATOR_PORT', 5001),
  },
};
