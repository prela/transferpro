import { expect, it } from 'vitest'
import { acceptAttemptLimit, acceptClientAddress, createAttemptLimiter, signInRateLimit } from './auth'

it('limits email sign-in when the app is in production', () => {
  expect(signInRateLimit('production')).toEqual({
    enabled: true,
    window: 60,
    max: 100,
    customRules: {
      '/sign-in/email': {
        window: 10,
        max: 3,
      },
    },
  })
  expect(signInRateLimit('development').enabled).toBe(false)
  expect(signInRateLimit(undefined).enabled).toBe(false)
})

it('limits invitation accept with the email sign-in rule', () => {
  const signIn = signInRateLimit('production')
  const email = signIn.customRules['/sign-in/email']
  expect(acceptAttemptLimit('production')).toEqual({
    enabled: signIn.enabled,
    window: email.window,
    max: email.max,
  })
  expect(acceptAttemptLimit('development').enabled).toBe(false)

  const rule = acceptAttemptLimit('production')
  const allow = createAttemptLimiter(rule)
  const now = 1_700_000_000_000
  for (let attempt = 0; attempt < rule.max; attempt++)
    expect(allow('203.0.113.8', now)).toBe(true)
  expect(allow('203.0.113.8', now)).toBe(false)
  expect(allow('203.0.113.9', now)).toBe(true)
  expect(allow('203.0.113.8', now + rule.window * 1000)).toBe(true)
})

/**
 * The rightmost hop is the proxy. The middle hop is the client. The
 * leftmost hop is one a caller could prepend. Documentation ranges only.
 */
it('resolves the client address behind a trusted proxy', () => {
  const proxies = ['192.0.2.10']
  const client = acceptClientAddress(new Headers({
    'x-forwarded-for': '198.51.100.1, 203.0.113.8, 192.0.2.10',
  }), proxies)
  const sameClient = acceptClientAddress(new Headers({
    'x-forwarded-for': '198.51.100.2, 203.0.113.8, 192.0.2.10',
  }), proxies)
  const otherClient = acceptClientAddress(new Headers({
    'x-forwarded-for': '198.51.100.1, 203.0.113.9, 192.0.2.10',
  }), proxies)
  expect(client).toBe('203.0.113.8')
  expect(sameClient).toBe(client)
  expect(otherClient).toBe('203.0.113.9')
})

it('uses one shared address when the proxy hop is not trusted', () => {
  const left = acceptClientAddress(new Headers({
    'x-forwarded-for': '198.51.100.1, 203.0.113.8, 192.0.2.10',
  }), [])
  const right = acceptClientAddress(new Headers({
    'x-forwarded-for': '198.51.100.2, 203.0.113.9, 192.0.2.10',
  }), [])
  expect(left).toBe(right)
  expect(left).not.toBe('203.0.113.8')
  expect(right).not.toBe('203.0.113.9')
})
