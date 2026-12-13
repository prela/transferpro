import { expect, it } from 'vitest'
import { arrivalNotConfirmed } from './flight-notice'

/**
 * "Not confirmed" is off at exactly 30 minutes and on after that
 * (ADR-0070). The minutes are literals, not a copy of the cutoff.
 */

const now = new Date('2026-06-15T12:00:00.000Z')
const minute = 60 * 1000

it('stays quiet at exactly 30 minutes and when a landing time is stored', () => {
  const exactly = new Date(now.getTime() - 30 * minute)
  expect(arrivalNotConfirmed(exactly, null, now)).toBe(false)
  expect(arrivalNotConfirmed(exactly, new Date('2026-06-15T11:40:00.000Z'), now)).toBe(false)
  expect(arrivalNotConfirmed(null, null, now)).toBe(false)
  expect(arrivalNotConfirmed(new Date(now.getTime() + minute), null, now)).toBe(false)
})

it('shows once the expected arrival is more than 30 minutes before now, including 31 minutes', () => {
  const justOver = new Date(now.getTime() - 30 * minute - 1)
  const thirtyOne = new Date(now.getTime() - 31 * minute)
  expect(arrivalNotConfirmed(justOver, null, now)).toBe(true)
  expect(arrivalNotConfirmed(thirtyOne, null, now)).toBe(true)
})
