function required(name: string): string {
  const value = import.meta.env[name] as string | undefined;
  if (!value) {
    throw new Error(`${name} is not set. Copy apps/web/.env.example to .env.production and fill it in.`);
  }
  return value;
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
};
