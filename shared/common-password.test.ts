import { expect, it } from 'vitest'
import { commonPasswordCode, commonPasswordCount, commonPasswordRefusal, commonPasswordRule } from './common-password'

it('matches the shipped list of 10,000 without regard to case', () => {
  expect(commonPasswordCount).toBe(10_000)
  expect(commonPasswordRule('password')).toBe('too-common')
  expect(commonPasswordRule('PASSWORD')).toBe('too-common')
  expect(commonPasswordRule('Password')).toBe('too-common')
  expect(commonPasswordRule('12345678')).toBe('too-common')
  expect(commonPasswordRule('qwertyui')).toBe('too-common')
  expect(commonPasswordRule('QwErTyUi')).toBe('too-common')
  expect(commonPasswordRule('slice701-uncommon-pass')).toBeNull()
  expect(commonPasswordCode).toBe('PASSWORD_TOO_COMMON')
  expect(commonPasswordRefusal).toBe('Password is too common.')
  expect(commonPasswordRefusal).not.toContain('qwertyui')
})
