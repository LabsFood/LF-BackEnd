import { User, UserRole } from '../../generated/prisma/client';

export interface UpsertFromClerkInput {
  clerkUserId: string;
  email?: string;
  fullName?: string | null;
  phone?: string | null;
  role?: UserRole;
}

export interface ClerkJwtHints {
  email?: string;
}

export interface CreateWithRoleInput {
  clerkUserId: string;
  email: string;
  fullName?: string | null;
  role: UserRole;
}

export interface RegisterClientInput {
  email: string;
  password: string;
  /** When the person ticked the CGU box: Clerk's legal consent requires it. */
  legalAcceptedAt: Date;
}

/** The verified batch cooker behind a request made on `/chef/…` or `/me/chef/…`. */
export interface ChefIdentity {
  userId: string;
  chefProfileId: string;
}

export interface RegisterClientResult {
  user: User;
  signInToken: string;
  expiresInSeconds: number;
}

/** Identity fields that live on `users`, shared by the client and chef onboarding forms. */
export interface OwnUserFields {
  firstName?: string;
  lastName?: string;
  phone?: string;
}
