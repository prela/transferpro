import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import process from 'node:process'
import { officeFetchLivePlugin } from './app/office-fetch-live'

const require = createRequire(import.meta.url)

// https://nuxt.com/docs/api/configuration/nuxt-config
const sentryDsn = process.env.SENTRY_DSN ?? ''
const sentryEnabled = sentryDsn !== ''

export default defineNuxtConfig({
  compatibilityDate: '2026-10-02',
  modules: [
    '@nuxt/ui',
    '@nuxtjs/i18n',
    ...(sentryEnabled ? ['@sentry/nuxt/module'] as const : []),
  ],
  runtimeConfig: {
    public: {
      sentryDsn,
      sentryRelease: process.env.SENTRY_RELEASE ?? '',
      sentryEnvironment: process.env.NODE_ENV ?? 'development',
    },
  },
  css: ['~/assets/css/main.css'],
  app: {
    head: {
      // Referrer-Policy is a response header, strict-origin-when-cross-origin
      // (ADR-0072). Do not set it here. `no-referrer` would hide the origin
      // from the map and break the Embed key's restriction (ADR-0052).
      link: [
        { rel: 'manifest', href: '/manifest.webmanifest' },
        { rel: 'apple-touch-icon', href: '/icons/icon-192.png', sizes: '192x192' },
      ],
      meta: [
        // Cover lets an iPhone use the whole screen. The shell then pads
        // with the safe-area insets. Without cover those insets stay zero
        // (issue #567). Zoom stays allowed.
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-title', content: 'Transferpro' },
        { name: 'theme-color', content: '#0f766e' },
      ],
    },
  },
  // The manifest must be served as a manifest. The worker is not cached, so
  // a later change is picked up. Ride responses are not part of this.
  // These are header rules, not access checks. From Nuxt 4.6.2 a case
  // variant of the key gets the same headers. Neither key is a screen.
  routeRules: {
    '/manifest.webmanifest': {
      headers: { 'content-type': 'application/manifest+json; charset=utf-8' },
    },
    '/sw.js': {
      headers: { 'cache-control': 'no-cache' },
    },
  },
  // Follow the device until the user picks light, dark, or system again.
  // The stored string is `transferpro-theme`, applied before paint (ADR-0040).
  colorMode: {
    preference: 'system',
    fallback: 'light',
    classSuffix: '',
    storageKey: 'transferpro-theme',
  },
  // Lucide is installed locally. A missing icon stays missing.
  icon: {
    serverBundle: 'local',
    fallbackToApi: false,
    clientBundle: {
      scan: true,
    },
  },
  ui: {
    // system-ui only. A webfont would be fetched for a face we do not use.
    fonts: false,
  },
  i18n: {
    defaultLocale: 'hr',
    strategy: 'no_prefix',
    detectBrowserLanguage: false,
    locales: [
      { code: 'hr', language: 'hr', name: 'Hrvatski', file: 'hr.json' },
      { code: 'en', language: 'en', name: 'English', file: 'en.json' },
    ],
  },
  vite: {
    plugins: [
      // Rewrites Nuxt's generated fetch module so auto-imported `$fetch`
      // calls the current global. A client build fails when that rewrite
      // does not happen.
      officeFetchLivePlugin(),
    ],
  },
  nitro: {
    // Project root, not the Nuxt 4 `app/` srcDir. Replaces the dev and
    // prod handlers so neither writes a stack nor calls console.error.
    errorHandler: './server/error.ts',
    rollupConfig: {
      plugins: [
        {
          name: 'resolve-shared-index',
          resolveId(source: string) {
            // Vite's SSR build leaves a shared module as a relative import.
            // The relative depth does not match this cache path, so Nitro
            // cannot load it. The i18n config's plural rule hits the same miss.
            const sharedFile = source.match(/\/shared\/([^/]+\.ts)$/)
            if (sharedFile?.[1] === 'index.ts' || sharedFile?.[1] === 'croatian-plural.ts')
              return resolve(process.cwd(), 'shared', sharedFile[1])
            // @sentry/nuxt traces pg without the .js extension on this CJS subpath.
            if (source === 'xtend/mutable')
              return require.resolve('xtend/mutable.js')
          },
        },
      ],
    },
  },
  typescript: {
    strict: true,
    // db/ is the Drizzle entry (charter layout). nuxi typecheck only sees the Nuxt project.
    tsConfig: {
      include: ['../db/**/*.ts'],
    },
  },
})
