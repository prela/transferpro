import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseReportLine } from './report'
import { createTerminal, reportScreen } from './terminal'

const password = 'prompt-secret'

function scripted(answers: { readonly email?: string, readonly secret?: string, readonly confirm?: readonly string[] }) {
  const prompts: string[] = []
  const written: string[] = []
  const confirmations = [...(answers.confirm ?? [])]
  const terminal = createTerminal({
    async readLine(prompt) {
      prompts.push(prompt)
      if (prompt.startsWith('Email'))
        return answers.email ?? ''
      return confirmations.shift() ?? ''
    },
    async readSecret(prompt) {
      prompts.push(prompt)
      return answers.secret ?? ''
    },
    write(text) {
      written.push(text)
    },
  })
  return { terminal, prompts, written }
}

it('prints the Tenant name and the role, and keeps the password off the screen', async () => {
  const script = scripted({ email: 'operator@example.test', secret: password, confirm: ['yes', 'no'] })
  await expect(script.terminal.promptEmail()).resolves.toBe('operator@example.test')
  await expect(script.terminal.promptPassword()).resolves.toBe(password)
  await expect(script.terminal.confirm({ tenantName: 'North Yard', role: 'dispatcher' })).resolves.toBe(true)
  await expect(script.terminal.confirm({ tenantName: 'North Yard', role: 'admin' })).resolves.toBe(false)

  expect(script.prompts).toEqual(['Email: ', 'Password: ', 'Type yes to continue: ', 'Type yes to continue: '])
  expect(script.written.join('')).toContain('Tenant: North Yard')
  expect(script.written.join('')).toContain('Role: dispatcher')
  expect(script.written.join('')).toContain('Role: admin')
  expect(script.written.join('')).not.toContain(password)
  expect(script.prompts.join('')).not.toContain(password)
})

it('refuses an empty email, password, or passphrase without repeating a value', async () => {
  const empty = scripted({})
  await expect(empty.terminal.promptEmail()).rejects.toThrow('Email is required.')
  await expect(empty.terminal.promptPassword()).rejects.toThrow('Password is required.')
  await expect(empty.terminal.promptPassphrase()).rejects.toThrow('A passphrase is required.')
  expect(empty.written.join('')).not.toContain(password)
})

it('prints the fixed no-active-tenant sentence and writes the report without a name', () => {
  const line = parseReportLine({
    class: 'stop',
    reason: 'no-active-tenant',
    record: 'session',
    status: 409,
    requestId: 'req-409',
  })
  const failed = parseReportLine({
    class: 'stop',
    reason: 'request-failed',
    record: 'session',
    status: 401,
    requestId: 'req-401',
  })
  expect(reportScreen([line])).toBe('The operator\'s account must be a Member of the target Tenant only. status 409 request req-409\n')
  expect(reportScreen([failed])).toBe('The request failed. status 401 request req-401\n')
  expect(reportScreen([line])).not.toContain('North Yard')
  expect(reportScreen([])).toBe('')

  const directory = mkdtempSync(join(tmpdir(), 'legacy-import-report-'))
  try {
    const script = scripted({})
    script.terminal.printReport({ lines: [line], recordDirectory: directory })
    const file = join(directory, 'legacy-import-report.json')
    const text = statSync(file)
    expect(text.mode & 0o777).toBe(0o600)
    const saved = JSON.parse(readFileSync(file, 'utf8')) as unknown
    expect(saved).toEqual([line])
    expect(JSON.stringify(saved)).not.toContain('North Yard')
    expect(JSON.stringify(saved)).not.toContain(password)
    expect(script.written.join('')).toBe('The operator\'s account must be a Member of the target Tenant only. status 409 request req-409\n')
  }
  finally {
    rmSync(directory, { recursive: true })
  }
})

it('refuses a missing record directory without repeating the path', () => {
  const missing = join(tmpdir(), 'missing-legacy-import-report-617')
  const script = scripted({})
  expect(() => script.terminal.printReport({
    lines: [],
    recordDirectory: missing,
  })).toThrow('The report could not be written.')
  try {
    script.terminal.printReport({ lines: [], recordDirectory: missing })
  }
  catch (error) {
    expect((error as Error).message).not.toContain(missing)
  }
})
