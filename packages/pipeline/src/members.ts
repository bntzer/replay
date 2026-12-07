import type { Auth } from 'firebase-admin/auth';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { paths, type MemberDoc, type ReplayClaims, type Role } from '@replay/shared';

/** The account's claims with its role in one library set, or removed when `role` is null. */
export function claimsWithRole(current: Record<string, unknown> | undefined, libraryId: string, role: Role | null): ReplayClaims {
  // Only `libs` is carried over. Claims from before libraries existed are dropped on the way.
  const existing = current?.libs;
  const libs: Record<string, Role> =
    existing && typeof existing === 'object' && !Array.isArray(existing) ? { ...(existing as Record<string, Role>) } : {};
  if (role) libs[libraryId] = role;
  else delete libs[libraryId];
  return { libs };
}

/**
 * Gives an account a role in a library: the claim that the rules and the media
 * Worker check, and the member record that the apps list. The account must
 * fetch a fresh ID token before the claim takes effect.
 */
export async function grantRole(auth: Auth, db: Firestore, libraryId: string, uid: string, role: Role): Promise<void> {
  const user = await auth.getUser(uid);
  await auth.setCustomUserClaims(uid, claimsWithRole(user.customClaims, libraryId, role));

  const ref = db.doc(paths.member(libraryId, uid));
  const existing = await ref.get();
  const member: MemberDoc<unknown> = {
    email: user.email ?? null,
    displayName: user.displayName ?? null,
    role,
    joinedAt: existing.get('joinedAt') ?? FieldValue.serverTimestamp(),
  };
  await ref.set(member);
  if (role === 'owner') await db.doc(paths.library(libraryId)).update({ ownerUid: uid });
}

/**
 * Ends an account's membership of one library. Their ID token stops working
 * within the hour, and any media token they hold expires within twelve.
 */
export async function revokeMembership(auth: Auth, db: Firestore, libraryId: string, uid: string): Promise<void> {
  try {
    // Claims first: this is the step that actually closes the door.
    const user = await auth.getUser(uid);
    await auth.setCustomUserClaims(uid, claimsWithRole(user.customClaims, libraryId, null));
    await auth.revokeRefreshTokens(uid);
  } catch (error) {
    // The account itself may already be gone. The member record still needs removing.
    if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
  }
  // Takes their favourites and watch positions in this library with it.
  await db.recursiveDelete(db.doc(paths.member(libraryId, uid)));
}
