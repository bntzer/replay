export interface Env {
  MEDIA: R2Bucket;
  /** Signs media tokens. A Worker secret, at least 32 characters. */
  TOKEN_SECRET: string;
  FIREBASE_PROJECT_ID: string;
  /** Local development only. See `.dev.vars.example`. */
  INSECURE_ACCEPT_EMULATOR_TOKENS?: string;
}

/** An error whose message is safe to send to the client. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
