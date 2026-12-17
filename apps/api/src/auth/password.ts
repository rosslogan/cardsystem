import bcrypt from "bcryptjs";

/**
 * Password hashing with bcrypt.
 *
 * Plaintext passwords are never logged, never stored, and never returned.
 * Cost 12 keeps verification ~100ms on this class of hardware.
 */
const BCRYPT_ROUNDS = 12;

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    // Malformed hash: treat as a non-match without leaking details.
    return false;
  }
}
