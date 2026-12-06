import type { Row } from './contracts';
import { ApiError } from './errors';

export type UserRole = 'user' | 'developer' | 'manager' | 'adminer' | 'root';
export type AssignableRole = Exclude<UserRole, 'root'>;
export type MerchantMemberRole = Exclude<AssignableRole, 'user' | 'developer'>;

export function isMerchantMemberRole(role: unknown): role is MerchantMemberRole {
  return role === 'manager' || role === 'adminer';
}

export function isAssignableRole(role: unknown): role is AssignableRole {
  return role === 'user' || role === 'developer' || isMerchantMemberRole(role);
}

export function userRole(user: Row): UserRole {
  return user.role === 'root' || isAssignableRole(user.role) ? user.role : 'user';
}
export function hasDeviceManagement(user: Row): boolean {
  return ['manager', 'adminer', 'root'].includes(userRole(user));
}
export function canUseAdminConsole(user: Row): boolean {
  return userRole(user) === 'developer' || hasDeviceManagement(user);
}
export function canManageUsers(user: Row): boolean {
  return ['adminer', 'root'].includes(userRole(user));
}
/** Existing administrators are protected from changes by their peers. */
export function assignableRoles(actor: Row, target: Row): AssignableRole[] {
  const targetRole = userRole(target);
  if (Number(actor.id) === Number(target.id) || targetRole === 'root') return [];
  if (userRole(actor) === 'root') return ['user', 'developer', 'manager', 'adminer'];
  if (userRole(actor) === 'adminer') {
    if (targetRole === 'user') return ['manager', 'adminer'];
    if (targetRole === 'manager') return ['user', 'manager'];
  }
  return [];
}
export function requireAdminConsole(user: Row): void {
  if (!canUseAdminConsole(user)) throw new ApiError(403, '当前账号无权登录管理后台');
}
export function requireManager(user: Row): void {
  if (!hasDeviceManagement(user)) throw new ApiError(403, '仅设备管理员及以上身份可以执行此操作');
}
export function requireUserAdmin(user: Row): void {
  if (!canManageUsers(user)) throw new ApiError(403, '仅系统管理员或 root 可以管理用户');
}
export function requireRoot(user: Row): void {
  if (userRole(user) !== 'root') throw new ApiError(403, '仅 root 可以执行此操作');
}
