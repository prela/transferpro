import type { ClientKind } from '../../shared/index'
import type { ClientPartnerPlan, PlannedClient, PlannedPartner, SourceMapping, TransportRequest } from './ports'
import type { ReportLine } from './report'
import { z } from 'zod'
import {
  BILLING_ADDRESS_MAX_LENGTH,
  BILLING_OIB_COUNTRY,
  CLIENT_NOTE_MAX_LENGTH,
  clientKindError,
  clientNameError,
  DRIVER_EMAIL_MAX_LENGTH,
  DRIVER_PHONE_MAX_LENGTH,
  driverEmailSchema,
  driverPhoneSchema,
  isValidOib,
  parseClientBillingSave,
  parseClientNoteSave,
  parseCreateClient,
  parseCreatePartner,
  PARTNER_NAME_MAX_LENGTH,
  PARTNER_NOTE_MAX_LENGTH,
} from '../../shared/index'
import { normaliseLegacyText } from './normalise'
import { parseReportLine } from './report'

/**
 * The Client and Partner half of the check-mode plan (ADR-0066). Pure:
 * the same resolved set, the same map, and the same catalogues always
 * produce the same creates and the same findings. Nothing here reads a port.
 *
 * A Client is identical when the normalised name and the kind are equal.
 * A Partner is identical when the normalised name is equal. Phone, email,
 * and note are not part of that identity: the same Partner name is adopted,
 * and those fields are never written over. The same Client name with
 * another kind is a stop.
 *
 * A Client's source key is the normalised name, a newline, and the kind.
 * A Partner's source key is the normalised name. Normalisation removes
 * newlines, so the Client's two halves cannot run together. The key is
 * compared with the map and never copied onto a report line.
 *
 * Billing details and the Client note are checked with the route schemas
 * here. They are not planned writes: the id does not exist until the
 * create returns, and a resume sends one only when the card is still empty.
 */

const transferproId = z.uuid()

/** A Client the Tenant holds. The office list has no archive. */
export interface HeldClient {
  readonly id: string
  readonly name: string
  readonly kind: ClientKind
}

/**
 * A Partner the Tenant holds. Archived rows are included. Phone and email
 * stay on the route response and are not kept: the report must not carry them.
 */
export interface HeldPartner {
  readonly id: string
  readonly name: string
  readonly archivedAt: string | null
}

export interface ClientPartnerCheckPlan {
  readonly lines: readonly ReportLine[]
  /** Empty when `lines` contains a stop. Partners first, then Client creates. */
  readonly plannedWrites: readonly TransportRequest[]
}

/**
 * The map key for a Client. The import writes this same key, so a later
 * run recognises a Client the previous run created.
 */
export function clientSourceKey(name: string, kind: ClientKind): string {
  return `${normaliseLegacyText(name)}\n${kind}`
}

/** The map key for a Partner. Identity is the normalised name alone. */
export function partnerSourceKey(name: string): string {
  return normaliseLegacyText(name)
}

/** The import's Client identity (ADR-0066). Kind is part of it. */
export function sameHeldClient(
  held: { readonly name: string, readonly kind: ClientKind },
  planned: { readonly name: string, readonly kind: ClientKind },
): boolean {
  return normaliseLegacyText(held.name) === normaliseLegacyText(planned.name) && held.kind === planned.kind
}

/** The import's Partner identity (ADR-0066). The name is the whole of it. */
export function sameHeldPartner(
  held: { readonly name: string },
  planned: { readonly name: string },
): boolean {
  return sameNormalisedName(held, planned)
}

/** Name only. Used where kind is compared on its own, and for the closing look. */
export function sameNormalisedName(
  held: { readonly name: string },
  planned: { readonly name: string },
): boolean {
  return normaliseLegacyText(held.name) === normaliseLegacyText(planned.name)
}

/**
 * Compare the resolved Clients and Partners with the Tenant's lists and
 * the map. Archived Partners count. A Client cannot be archived, so every
 * Client row is live. When several Partners share a name, the one that is
 * not archived is the one named.
 * Two planned rows of the same normalised name are a stop: the import
 * would otherwise create a second record the office cannot merge.
 */
export function planClientsAndPartners(input: {
  readonly tenantId: string
  readonly plan: ClientPartnerPlan
  readonly map: readonly SourceMapping[]
  readonly clients: readonly HeldClient[]
  readonly partners: readonly HeldPartner[]
}): ClientPartnerCheckPlan {
  const lines: ReportLine[] = []
  const pending: TransportRequest[] = []
  const seenMissing = new Set<string>()
  const duplicateClients = duplicateNames(input.plan.clients)
  const duplicatePartners = duplicateNames(input.plan.partners)

  for (const planned of input.plan.partners) {
    const checked = checkedPartner(planned)
    const key = partnerSourceKey(planned.name)
    const mapped = input.map.filter(entry => entry.record === 'partner' && entry.sourceKey === key)
    if (!checked.ok)
      lines.push(...checked.lines)
    if (duplicatePartners.has(key))
      lines.push(rowLine('stop', 'name-conflict', 'partner', planned.rowId))
    if (mapped.length > 0) {
      for (const entry of mapped) {
        if (!holds(input.partners, entry.transferproId))
          pushMissing(lines, seenMissing, 'partner', entry.transferproId)
      }
      continue
    }
    if (!checked.ok || duplicatePartners.has(key))
      continue
    const identical = input.partners.filter(partner => sameHeldPartner(partner, planned))
    const adopted = preferLive(identical)
    if (adopted !== undefined) {
      lines.push(idLine('report', 'record-adopted', 'partner', adopted.id))
      continue
    }
    pending.push({
      method: 'POST',
      path: '/api/partners',
      body: checked.body,
      expectedTenantId: input.tenantId,
    })
  }

  for (const planned of input.plan.clients) {
    const checked = checkedClient(planned)
    const key = clientSourceKey(planned.name, planned.kind)
    const mapped = input.map.filter(entry => entry.record === 'client' && entry.sourceKey === key)
    if (!checked.ok)
      lines.push(...checked.lines)
    else if (planned.billing === null)
      lines.push(rowLine('report', 'client-without-billing', 'client', planned.rowId))
    if (duplicateClients.has(normaliseLegacyText(planned.name)))
      lines.push(rowLine('stop', 'name-conflict', 'client', planned.rowId))
    if (mapped.length > 0) {
      for (const entry of mapped) {
        if (!holds(input.clients, entry.transferproId))
          pushMissing(lines, seenMissing, 'client', entry.transferproId)
      }
      continue
    }
    if (!checked.ok || duplicateClients.has(normaliseLegacyText(planned.name)))
      continue
    // Another kind with this name is not this Client. Adopting would hide it.
    const conflicts = input.clients.filter(client =>
      sameNormalisedName(client, planned) && client.kind !== planned.kind)
    if (conflicts.length > 0) {
      for (const client of conflicts)
        lines.push(idLine('stop', 'name-conflict', 'client', client.id))
      continue
    }
    const identical = input.clients.filter(client => sameHeldClient(client, planned))
    const adopted = identical[0]
    if (adopted !== undefined) {
      lines.push(idLine('report', 'record-adopted', 'client', adopted.id))
      continue
    }
    pending.push({
      method: 'POST',
      path: '/api/clients',
      body: checked.body,
      expectedTenantId: input.tenantId,
    })
  }

  const plannedPartnerKeys = new Set(input.plan.partners.map(partner => partnerSourceKey(partner.name)))
  const plannedClientKeys = new Set(input.plan.clients.map(client => clientSourceKey(client.name, client.kind)))
  for (const entry of input.map) {
    if (entry.record === 'partner' && !plannedPartnerKeys.has(entry.sourceKey) && !holds(input.partners, entry.transferproId))
      pushMissing(lines, seenMissing, 'partner', entry.transferproId)
    if (entry.record === 'client' && !plannedClientKeys.has(entry.sourceKey) && !holds(input.clients, entry.transferproId))
      pushMissing(lines, seenMissing, 'client', entry.transferproId)
  }

  const stopped = lines.some(line => line.class === 'stop')
  return { lines, plannedWrites: stopped ? [] : pending }
}

function duplicateNames(rows: readonly { readonly name: string }[]): Set<string> {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const key = normaliseLegacyText(row.name)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const duplicates = new Set<string>()
  for (const [key, count] of counts) {
    if (count > 1)
      duplicates.add(key)
  }
  return duplicates
}

/** The live card wins. An archived Partner is still adopted when it is the only one. */
function preferLive(partners: readonly HeldPartner[]): HeldPartner | undefined {
  return partners.find(partner => partner.archivedAt === null) ?? partners[0]
}

function holds(rows: readonly { readonly id: string }[], id: string): boolean {
  return rows.some(row => row.id === id)
}

function checkedPartner(planned: PlannedPartner):
  | { readonly ok: true, readonly body: { readonly name: string, readonly phone: string | null, readonly email: string | null, readonly note: string | null } }
  | { readonly ok: false, readonly lines: readonly ReportLine[] } {
  const lines: ReportLine[] = []
  const name = planned.name.trim()
  if (name.length === 0)
    lines.push(routeLimit('partner', planned.rowId, 'name', 'missing'))
  else if (name.length > PARTNER_NAME_MAX_LENGTH)
    lines.push(routeLimit('partner', planned.rowId, 'name', 'too-long'))
  const phoneFault = contactFault(planned.phone, driverPhoneSchema, DRIVER_PHONE_MAX_LENGTH)
  if (phoneFault !== null)
    lines.push(routeLimit('partner', planned.rowId, 'phone', phoneFault))
  const emailFault = contactFault(planned.email, driverEmailSchema, DRIVER_EMAIL_MAX_LENGTH)
  if (emailFault !== null)
    lines.push(routeLimit('partner', planned.rowId, 'email', emailFault))
  if (planned.note !== null && planned.note.trim().length > PARTNER_NOTE_MAX_LENGTH)
    lines.push(routeLimit('partner', planned.rowId, 'note', 'too-long'))
  if (lines.length > 0)
    return { ok: false, lines }
  try {
    const created = parseCreatePartner({
      name: planned.name,
      phone: planned.phone,
      email: planned.email,
      note: planned.note,
    })
    return {
      ok: true,
      body: { name: created.name, phone: created.phone, email: created.email, note: created.note },
    }
  }
  catch {
    return { ok: false, lines: [routeLimit('partner', planned.rowId, 'name', 'invalid')] }
  }
}

function checkedClient(planned: PlannedClient):
  | { readonly ok: true, readonly body: { readonly name: string, readonly kind: ClientKind } }
  | { readonly ok: false, readonly lines: readonly ReportLine[] } {
  const lines: ReportLine[] = []
  const nameError = clientNameError(planned.name)
  if (nameError === 'empty')
    lines.push(routeLimit('client', planned.rowId, 'name', 'missing'))
  else if (nameError === 'too-long')
    lines.push(routeLimit('client', planned.rowId, 'name', 'too-long'))
  if (clientKindError(planned.kind) !== null)
    lines.push(routeLimit('client', planned.rowId, 'kind', 'invalid'))
  if (planned.note !== null) {
    const fault = noteFault(planned.note)
    if (fault !== null)
      lines.push(routeLimit('client', planned.rowId, 'note', fault))
  }
  if (planned.billing !== null)
    lines.push(...billingLines(planned.rowId, planned.billing))
  if (lines.length > 0)
    return { ok: false, lines }
  try {
    const created = parseCreateClient({ name: planned.name, kind: planned.kind })
    return { ok: true, body: { name: created.name, kind: created.kind } }
  }
  catch {
    return { ok: false, lines: [routeLimit('client', planned.rowId, 'name', 'invalid')] }
  }
}

/** A phone or email the route schema refuses. Length and shape are different faults. */
function contactFault(
  value: string | null,
  schema: { safeParse: (value: string) => { success: boolean } },
  maxLength: number,
): 'too-long' | 'invalid' | null {
  if (value === null || schema.safeParse(value).success)
    return null
  return value.length > maxLength ? 'too-long' : 'invalid'
}

/** The route schema. A note past the standing-note bound is refused, not cut. */
function noteFault(note: string): 'too-long' | 'invalid' | null {
  if (note.length > CLIENT_NOTE_MAX_LENGTH)
    return 'too-long'
  try {
    return parseClientNoteSave({ note }).note === null ? 'invalid' : null
  }
  catch {
    return 'invalid'
  }
}

/**
 * The route schema, and the shape ADR-0066 writes: country HR, no VAT id,
 * guest-name flag off. A fault names that field. Anything else is a stop
 * rather than a different card.
 */
function billingLines(rowId: number, billing: PlannedClient['billing'] & object): ReportLine[] {
  try {
    const saved = parseClientBillingSave(billing)
    const lines: ReportLine[] = []
    if (saved.country !== BILLING_OIB_COUNTRY)
      lines.push(routeLimit('client', rowId, 'country', 'invalid'))
    if (saved.vatId !== null)
      lines.push(routeLimit('client', rowId, 'vatId', 'invalid'))
    if (saved.guestNameOnInvoice !== false)
      lines.push(routeLimit('client', rowId, 'guestNameOnInvoice', 'invalid'))
    if (saved.oib === null)
      lines.push(routeLimit('client', rowId, 'oib', 'missing'))
    return lines
  }
  catch {
    return billingShapeLines(rowId, billing)
  }
}

/** The field the route refused when the save schema throws. The value stays off the line. */
function billingShapeLines(rowId: number, billing: PlannedClient['billing'] & object): ReportLine[] {
  const lines: ReportLine[] = []
  const nameError = clientNameError(billing.legalName)
  if (nameError === 'empty')
    lines.push(routeLimit('client', rowId, 'legalName', 'missing'))
  else if (nameError === 'too-long')
    lines.push(routeLimit('client', rowId, 'legalName', 'too-long'))
  const address = billing.address.trim()
  if (address.length === 0)
    lines.push(routeLimit('client', rowId, 'address', 'missing'))
  else if (address.length > BILLING_ADDRESS_MAX_LENGTH)
    lines.push(routeLimit('client', rowId, 'address', 'too-long'))
  if (!isValidOib(billing.oib))
    lines.push(routeLimit('client', rowId, 'oib', 'invalid'))
  if (lines.length === 0)
    lines.push(routeLimit('client', rowId, 'oib', 'invalid'))
  return lines
}

function routeLimit(
  record: 'client' | 'partner',
  rowId: number,
  field: 'name' | 'kind' | 'phone' | 'email' | 'note' | 'legalName' | 'address' | 'country' | 'oib' | 'vatId' | 'guestNameOnInvoice',
  fault: 'missing' | 'too-long' | 'invalid',
): ReportLine {
  return parseReportLine({ class: 'stop', reason: 'route-limit', record, rowId, field, fault })
}

function idLine(
  kind: 'stop' | 'report',
  reason: 'name-conflict' | 'mapped-record-missing' | 'record-adopted',
  record: 'client' | 'partner',
  id: string,
): ReportLine {
  const parsed = transferproId.safeParse(id)
  return parseReportLine({
    class: kind,
    reason,
    record,
    ...(parsed.success ? { transferproId: parsed.data } : {}),
  })
}

function rowLine(
  kind: 'stop' | 'report',
  reason: 'name-conflict' | 'client-without-billing',
  record: 'client' | 'partner',
  rowId: number,
): ReportLine {
  return parseReportLine({ class: kind, reason, record, rowId })
}

function pushMissing(lines: ReportLine[], seen: Set<string>, record: 'client' | 'partner', id: string): void {
  const key = `${record}:${id}`
  if (seen.has(key))
    return
  seen.add(key)
  lines.push(idLine('stop', 'mapped-record-missing', record, id))
}
