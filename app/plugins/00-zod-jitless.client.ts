import { disableZodEval } from '../zod-jitless'

// At import, before a later plugin's setup parses a body. The probe is
// cached on first use, so a setup hook alone can be too late (ADR-0072).
disableZodEval()

export default defineNuxtPlugin({
  name: 'zod-jitless',
  enforce: 'pre',
  setup: disableZodEval,
})
