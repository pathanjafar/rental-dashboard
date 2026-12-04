/**
 * First-run data: the owner account and the standard expense categories.
 * Safe to run repeatedly — it only adds what is missing and never overwrites.
 *
 *   pnpm db:seed
 */
import { DEFAULT_EXPENSE_CATEGORIES, emailSchema, newPasswordSchema } from '@rental/shared'
import { hashPassword } from '../src/lib/password'
import { prisma } from '../src/lib/prisma'

async function seedOwner(): Promise<void> {
  const existing = await prisma.user.findFirst({ where: { role: 'OWNER', deletedAt: null }, select: { email: true } })
  if (existing) {
    console.log(`Owner account already exists (${existing.email}) - left unchanged.`)
    return
  }

  const email = emailSchema.safeParse(process.env.SEED_OWNER_EMAIL)
  const password = newPasswordSchema.safeParse(process.env.SEED_OWNER_PASSWORD)
  const name = process.env.SEED_OWNER_NAME?.trim() || 'Owner'

  if (!email.success) throw new Error('SEED_OWNER_EMAIL in .env is missing or not a valid email address')
  if (!password.success || process.env.SEED_OWNER_PASSWORD?.startsWith('replace-')) {
    throw new Error('SEED_OWNER_PASSWORD in .env is missing, too short (min 10 characters) or still the placeholder')
  }

  await prisma.$transaction(async (tx) => {
    const owner = await tx.user.create({
      data: { name, email: email.data, role: 'OWNER', passwordHash: await hashPassword(password.data) },
    })
    await tx.auditLog.create({
      data: { actorId: null, action: 'user.seeded', entityType: 'user', entityId: owner.id, after: { email: owner.email, role: 'OWNER' } },
    })
  })
  console.log(`Owner account created: ${email.data} (password is the SEED_OWNER_PASSWORD you set)`)
}

async function seedExpenseCategories(): Promise<void> {
  const result = await prisma.expenseCategory.createMany({
    data: DEFAULT_EXPENSE_CATEGORIES.map((name) => ({ name, isSystem: true })),
    skipDuplicates: true,
  })
  console.log(`Expense categories: ${result.count} added, ${DEFAULT_EXPENSE_CATEGORIES.length - result.count} already present.`)
}

try {
  await seedOwner()
  await seedExpenseCategories()
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
} finally {
  await prisma.$disconnect()
}
