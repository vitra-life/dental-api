import type { Request } from 'express';

/** Who is calling: set by `AuthGuard` from the access token and its session. */
export interface AuthContext {
  user_id: string;
  session_id: string;
  membership_id: string | null;
  /** The workspace the session works in; null until the user chooses one. */
  workspace_id: string | null;
}

/** The caller's membership in the workspace's clinic: set by `WorkspaceGuard`. */
export interface MembershipContext {
  id: string;
  clinic_id: string;
  user_id: string;
}

/** Live clinic membership and action-specific doctor scopes for this request. */
export interface WorkspaceContext {
  id: string;
  clinic_id: string;
  membership_id: string;
  scopes: Record<string, string[] | null>;
  action?: string;
  assignments: { id: string; doctor_membership_id: string | null }[];
  is_admin: boolean;
}

export interface AuthRequest extends Request {
  auth?: AuthContext;
  clinic_id?: string;
  membership?: MembershipContext;
  workspace?: WorkspaceContext;
  /** The active workspace's permission codes, worked out once per request. */
  permissions?: ReadonlySet<string>;
}
