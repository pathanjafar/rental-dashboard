import { randomBytes } from 'node:crypto'
import { hash, verify } from '@node-rs/argon2'

// argon2id (the library default) with OWASP's recommended minimum parameters.
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const

export function hashPassword(plain: string): Promise<string> {
  return hash(plain, OPTIONS)
}

export async function verifyPassword(passwordHash: string, plain: string): Promise<boolean> {
  try {
    return await verify(passwordHash, plain)
  } catch {
    // A malformed stored hash must read as "wrong password", not crash the login.
    return false
  }
}

let decoyHash: Promise<string> | undefined

/**
 * A valid hash of a random password. Verifying against it when the email is
 * unknown makes that case take as long as a real mismatch, so response time
 * does not reveal which emails have accounts.
 */
export function getDecoyHash(): Promise<string> {
  decoyHash ??= hashPassword(randomBytes(24).toString('base64url'))
  return decoyHash
}
