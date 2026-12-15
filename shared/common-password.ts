import { commonPasswordList } from './common-password-list'

/**
 * Membership in the shipped list. The comparison folds case.
 * Callers still hash the password the person typed: this does not
 * change that value, and the result never includes it.
 */
const commonPasswords = new Set(commonPasswordList.split('\n'))

/** One fixed sentence for the operator scripts. It does not include the password. */
export const commonPasswordRefusal = 'Password is too common.'

/** Better Auth error code for change and reset. The screen maps it to both locales. */
export const commonPasswordCode = 'PASSWORD_TOO_COMMON'

export const commonPasswordCount = commonPasswords.size

export function commonPasswordRule(password: string): 'too-common' | null {
  if (commonPasswords.has(password.toLowerCase()))
    return 'too-common'
  return null
}

// A short or duplicated file must not boot as if it were the full list.
if (commonPasswordCount !== 10_000)
  throw new Error('The common password list must contain 10,000 entries.')
