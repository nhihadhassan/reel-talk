import type { User } from '@/server/db/schema';
import { PermissionError } from '@/server/errors';

type Account = Pick<User, 'id' | 'role'>;

/** Moderators look after members; only an admin may act on another staff account. */
export function assertCanSuspend(actor: Account, target: Account): void {
  if (actor.id === target.id) {
    throw new PermissionError('You cannot suspend or unsuspend your own account.');
  }
  if (target.role !== 'member' && actor.role !== 'admin') {
    throw new PermissionError('Only admins can suspend or unsuspend staff.');
  }
}

/** Changing your own role could leave nobody able to change it back. */
export function assertCanSetRole(actor: Account, targetId: string): void {
  if (actor.role !== 'admin') throw new PermissionError('Only admins can change roles.');
  if (actor.id === targetId) throw new PermissionError('You cannot change your own role.');
}
