/**
 * Fixed sentences for the operator. A message in this file never repeats
 * an argument, a password, a passphrase, or a response body.
 */

export class CheckConfigError extends Error {
  constructor() {
    super('Check needs a tenant id and a server.')
    this.name = 'CheckConfigError'
  }
}

export class LegacyImportInterrupted extends Error {
  constructor() {
    super('The run was interrupted.')
    this.name = 'LegacyImportInterrupted'
  }
}

export class OperatorPromptError extends Error {
  constructor(message:
    | 'Email is required.'
    | 'Password is required.'
    | 'A passphrase is required.'
    | 'Email and password are read from the terminal.'
    | 'The report could not be written.') {
    super(message)
    this.name = 'OperatorPromptError'
  }
}

export class DemoTenantIdError extends Error {
  constructor() {
    super('The demo Tenant id is not available.')
    this.name = 'DemoTenantIdError'
  }
}
