import { eq, and, gt } from "@repo/database";
import db, {
  usersTable,
  sessionsTable,
  verificationTokensTable,
} from "@repo/database";
import type { SignUpInput, SignInInput } from "@repo/validators/auth";
import type { AuthUser, SignInResult } from "@repo/types/auth";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "crypto";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 64).toString("hex");
}

function generateSalt(): string {
  return randomBytes(16).toString("hex");
}

export function verifyPassword(password: string, stored: string): boolean {
  // Format: salt:hash
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const derived = hashPassword(password, salt);
  return timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(derived, "hex"));
}

export function createPasswordHash(password: string): string {
  const salt = generateSalt();
  const hash = hashPassword(password, salt);
  return `${salt}:${hash}`;
}

function generateToken(): string {
  return randomBytes(32).toString("hex");
}

function getSessionExpiry(): Date {
  // 30 day sessions
  const d = new Date();
  d.setDate(d.getDate() + 30);
  return d;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class AuthService {
  /**
   * Register a new creator account
   */
  async signUp(input: SignUpInput): Promise<SignInResult> {
    // Check if email already exists
    const existing = await db
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.email, input.email.toLowerCase()))
      .limit(1);

    if (existing.length > 0) {
      throw new Error("EMAIL_ALREADY_EXISTS");
    }

    const passwordHash = createPasswordHash(input.password);

    const [user] = await db
      .insert(usersTable)
      .values({
        fullName: input.fullName,
        email: input.email.toLowerCase(),
        passwordHash,
        role: "creator",
      })
      .returning();

    if (!user) throw new Error("FAILED_TO_CREATE_USER");

    // Create session immediately after signup
    return this.createSession(user.id, {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      emailVerified: user.emailVerified,
      profileImageUrl: user.profileImageUrl,
      role: user.role,
      createdAt: user.createdAt,
    });
  }

  /**
   * Sign in with email/password
   */
  async signIn(input: SignInInput, meta?: { userAgent?: string; ipAddress?: string }): Promise<SignInResult> {
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.email, input.email.toLowerCase()))
      .limit(1);

    if (!user || !user.passwordHash) {
      throw new Error("INVALID_CREDENTIALS");
    }

    if (!user.isActive) {
      throw new Error("ACCOUNT_DISABLED");
    }

    const valid = verifyPassword(input.password, user.passwordHash);
    if (!valid) throw new Error("INVALID_CREDENTIALS");

    return this.createSession(user.id, {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      emailVerified: user.emailVerified,
      profileImageUrl: user.profileImageUrl,
      role: user.role,
      createdAt: user.createdAt,
    }, meta);
  }

  /**
   * Create a new session for a user
   */
  async createSession(
    userId: string,
    user: AuthUser,
    meta?: { userAgent?: string; ipAddress?: string }
  ): Promise<SignInResult> {
    const token = generateToken();
    const expiresAt = getSessionExpiry();

    await db.insert(sessionsTable).values({
      userId,
      token,
      expiresAt,
      userAgent: meta?.userAgent,
      ipAddress: meta?.ipAddress,
    });

    return { user, token, expiresAt };
  }

  /**
   * Validate a session token and return user
   */
  async validateToken(token: string): Promise<AuthUser | null> {
    const [row] = await db
      .select({
        session: sessionsTable,
        user: usersTable,
      })
      .from(sessionsTable)
      .innerJoin(usersTable, eq(sessionsTable.userId, usersTable.id))
      .where(
        and(
          eq(sessionsTable.token, token),
          gt(sessionsTable.expiresAt, new Date())
        )
      )
      .limit(1);

    if (!row) return null;
    if (!row.user.isActive) return null;

    return {
      id: row.user.id,
      fullName: row.user.fullName,
      email: row.user.email,
      emailVerified: row.user.emailVerified,
      profileImageUrl: row.user.profileImageUrl,
      role: row.user.role,
      createdAt: row.user.createdAt,
    };
  }

  /**
   * Invalidate a session (sign out)
   */
  async signOut(token: string): Promise<void> {
    await db.delete(sessionsTable).where(eq(sessionsTable.token, token));
  }

  /**
   * Get user profile by id
   */
  async getUserById(userId: string): Promise<AuthUser | null> {
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);

    if (!user) return null;

    return {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      emailVerified: user.emailVerified,
      profileImageUrl: user.profileImageUrl,
      role: user.role,
      createdAt: user.createdAt,
    };
  }
}

export const authService = new AuthService();
