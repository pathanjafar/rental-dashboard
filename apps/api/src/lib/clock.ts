import { fromDbDate, fromMinor, toDbDate, toMinor, todayInTimeZone, type LocalDate } from '@rental/shared'
import type { Prisma } from '../generated/prisma/client'
import { getSettings } from '../modules/settings/settings.service'
import { prisma, type Db } from './prisma'

let nowFn: () => Date = () => new Date()

/** The current instant. Everything time-dependent reads the clock through here. */
export const now = (): Date => nowFn()

/** Tests pin the clock so that "overdue" and "due today" are reproducible. Pass null to restore. */
export function setClockForTests(fn: (() => Date) | null): void {
  nowFn = fn ?? (() => new Date())
}

/** Today's calendar date in the business timezone — the date that decides what is due and overdue. */
export async function getToday(db: Db = prisma): Promise<LocalDate> {
  const { businessTimezone } = await getSettings(db)
  return todayInTimeZone(businessTimezone, now())
}

// ── Conversions at the database boundary ──

type Decimal = Prisma.Decimal

/** DATE column → "YYYY-MM-DD" */
export const dateOut = (value: Date): LocalDate => fromDbDate(value)
export const dateOutOpt = (value: Date | null | undefined): LocalDate | null => (value ? fromDbDate(value) : null)
/** "YYYY-MM-DD" → value for a DATE column */
export const dateIn = (value: LocalDate): Date => toDbDate(value)

/** NUMERIC column → "10000.00" */
export const moneyOut = (value: Decimal): string => value.toFixed(2)
/** NUMERIC column → integer paise, for arithmetic */
export const minorOf = (value: Decimal): number => toMinor(value.toFixed(2))
/** Integer paise → string accepted by a NUMERIC column */
export const moneyIn = (minor: number): string => fromMinor(minor)
