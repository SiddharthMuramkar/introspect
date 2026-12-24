import { getWorkOS } from '@workos-inc/authkit-nextjs';
import { dbQuery } from '@/lib/db/pool';
import { isSignUpEnabled } from './sign-up-policy';

const REFUSED_KEY = 'introspect_sign_up_refused';
const NEW_USER_WINDOW_MS = 10 * 60 * 1000;

export interface AdmissionUser {
  id: string;
  createdAt?: string | Date;
  metadata?: Record<string, string>;
}

/**
 * Applies the sign-up switch to identities we did not create ourselves (Google).
 * A refused account is marked in WorkOS, so waiting until it looks old does not let it in.
 * `checkAge` is false for password sign-in, which only honours an earlier refusal.
 */
export async function isRefusedNewLearner(
  user: AdmissionUser,
  { checkAge }: { checkAge: boolean }
): Promise<boolean> {
  if (isSignUpEnabled()) return false;

  const marked = user.metadata?.[REFUSED_KEY] === 'true';
  const createdAt = user.createdAt ? new Date(user.createdAt).getTime() : Number.NaN;
  const isNew = checkAge && Date.now() - createdAt < NEW_USER_WINDOW_MS;
  if (!marked && !isNew) return false;

  const { rows } = await dbQuery('SELECT 1 FROM learners WHERE workos_user_id = $1', [user.id]);
  if (rows.length > 0) return false;

  if (!marked) {
    try {
      await getWorkOS().userManagement.updateUser({
        userId: user.id,
        metadata: { [REFUSED_KEY]: 'true' },
      });
    } catch {
      console.error('[auth] could not mark a refused sign-up');
    }
  }
  return true;
}
