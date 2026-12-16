import type { TenantTransaction } from '../../../core/index'
import type { RoleActor } from '../../tenancy'
import { expect, it } from 'vitest'
import * as tenancy from '..'
import { loadSuggestionBias, loadTenantDefaultLocale, loadTenantSettings } from '..'
import { TenantAccessError } from '../../tenancy'

/**
 * One refusal case per exported reader (ADR-0050). The roles are literals.
 * Every Tenant role may read the waits and the zone, so no Tenant role is
 * outside that allow-list: `billing` and `owner` are both roles the session
 * does not mint. The default language and the suggestion bias are office
 * data, so `driver` is outside that allow-list.
 */
const readers: Array<{
  name: string
  refused: readonly string[]
  call: (transaction: TenantTransaction, actor: RoleActor) => Promise<unknown>
}> = [
  {
    name: 'loadSuggestionBias',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadSuggestionBias(transaction, actor),
  },
  {
    name: 'loadTenantDefaultLocale',
    refused: ['driver', 'billing'],
    call: (transaction, actor) => loadTenantDefaultLocale(transaction, actor),
  },
  {
    name: 'loadTenantSettings',
    refused: ['billing', 'owner'],
    call: (transaction, actor) => loadTenantSettings(transaction, actor),
  },
]

/**
 * Everything else on the public entry. HTTP handlers take the session
 * actor. `readInvitationForMail` is a worker loader. A new export fails
 * this test until it is classified, and a transaction reader joins `readers`.
 */
const notTransactionReaders = [
  'DEMO_TENANT_ID',
  'DemoSeedError',
  'InvitationAccessError',
  'MemberAccessError',
  'OperatingAreaError',
  'ResendTransportError',
  'TenantAccessError',
  'TenantChangedError',
  'TenantCreateArgsError',
  'TenantProvisionError',
  'TenantSettingsMissingError',
  'acceptMemberInvitation',
  'adminOnly',
  'assertExpectedTenant',
  'changeMemberRole',
  'chooseActiveTenant',
  'closeTenantRuntime',
  'createTenant',
  'decideDemoSeed',
  'demoSeedRefusalMessage',
  'handleAuthRequest',
  'invitationEmail',
  'inviteMember',
  'listMembers',
  'listPendingInvitations',
  'listTenantChoices',
  'mailerForApp',
  'officeOnly',
  'officeWriteClaim',
  'parseOperatingAreaArgs',
  'parseTenantCreateArgs',
  'planDemoSeedArea',
  'platformActorFromSession',
  'previewMemberInvitation',
  'readAccountIdentity',
  'readAuditLog',
  'readInvitationEmails',
  'readInvitationForMail',
  'readSessionShell',
  'readSignInEmail',
  'readTenantSettings',
  'readUserLocale',
  'removeTenantMember',
  'repairInvitationRequest',
  'requireRole',
  'revokePendingInvitation',
  'seedDemoTenant',
  'setHoldingRideQuery',
  'setOperatingArea',
  'switchActiveTenant',
  'updateTenantSettings',
  'updateUserLocale',
  'withOfficeWrite',
  'withTenantFromSession',
]

function quietTransaction(): { transaction: TenantTransaction, queries: () => number } {
  let queries = 0
  const transaction = {
    execute() {
      queries += 1
      throw new Error('queried')
    },
  } as unknown as TenantTransaction
  return { transaction, queries: () => queries }
}

const cases = readers.flatMap(reader =>
  reader.refused.map(role => ({ name: reader.name, role, call: reader.call })),
)

it.each(cases)('$name refuses $role before any query', async ({ call, role }) => {
  const db = quietTransaction()
  const error = await call(db.transaction, { role }).then(() => undefined, (caught: unknown) => caught)
  expect(error).toBeInstanceOf(TenantAccessError)
  expect(error).toMatchObject({ statusCode: 403 })
  expect(db.queries()).toBe(0)
})

it('the refusal table names every exported tenancy reader', () => {
  const names = readers.map(reader => reader.name)
  expect(new Set(names).size).toBe(names.length)
  expect([...names, ...notTransactionReaders].sort()).toEqual(Object.keys(tenancy).sort())
})
