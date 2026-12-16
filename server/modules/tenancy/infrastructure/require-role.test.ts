import { expect, it } from 'vitest'
import { adminOnly, officeOnly, requireRole, TenantAccessError } from '..'

/**
 * The shared guard (ADR-0050). An Admin and a Dispatcher are the office.
 * A Driver is refused. A role that is not on the list is refused too,
 * including one the session does not know yet. The expected roles are
 * literals, not the list the guard reads.
 */

it('officeOnly allows an admin and a dispatcher and refuses a driver and an unknown role', () => {
  expect(() => officeOnly({ role: 'admin' })).not.toThrow()
  expect(() => officeOnly({ role: 'dispatcher' })).not.toThrow()

  const driver = refusal(() => officeOnly({ role: 'driver' }))
  expect(driver).toBeInstanceOf(TenantAccessError)
  expect(driver).toMatchObject({ statusCode: 403 })

  const unknown = refusal(() => officeOnly({ role: 'billing' }))
  expect(unknown).toBeInstanceOf(TenantAccessError)
  expect(unknown).toMatchObject({ statusCode: 403 })
})

it('adminOnly allows an admin and refuses a dispatcher, a driver, and an unknown role', () => {
  expect(() => adminOnly({ role: 'admin' })).not.toThrow()

  for (const role of ['dispatcher', 'driver', 'billing']) {
    const error = refusal(() => adminOnly({ role }))
    expect(error, role).toBeInstanceOf(TenantAccessError)
    expect(error, role).toMatchObject({ statusCode: 403 })
  }
})

it('requireRole allows only the roles the caller names', () => {
  expect(() => requireRole({ role: 'driver' }, ['driver'])).not.toThrow()
  const refused = refusal(() => requireRole({ role: 'admin' }, ['driver']))
  expect(refused).toBeInstanceOf(TenantAccessError)
  expect(refused).toMatchObject({ statusCode: 403 })
})

function refusal(run: () => void): unknown {
  try {
    run()
  }
  catch (error) {
    return error
  }
  return undefined
}
