import { expect, it } from 'vitest'
import { z } from 'zod'
import { disableZodEval } from './zod-jitless'

it('parses without the Function probe a strict CSP would report', () => {
  disableZodEval()
  const original = globalThis.Function
  let probed = false
  globalThis.Function = function Stub(this: unknown, ...args: string[]) {
    probed = true
    return original.apply(this, args)
  } as unknown as FunctionConstructor
  try {
    expect(z.object({ id: z.string() }).parse({ id: 'a' })).toEqual({ id: 'a' })
    expect(probed).toBe(false)
  }
  finally {
    globalThis.Function = original
  }
})
