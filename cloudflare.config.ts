import { bindings, defineConfig, exports } from 'cf/config'
import * as entrypoint from './worker/index.ts' with { type: 'cf-worker' }

// A namespace is unique across the whole Cloudflare account.
const rateLimit = (namespace: string, callsPerMinute: number) =>
  bindings.rateLimit({ namespace, simple: { limit: callsPerMinute, period: 60 } })

// Everything the environments differ in.
const ENVIRONMENTS = {
  development: {
    name: 'crystal-games-dev',
    apiLimiter: rateLimit('71001', 6000),
    socketLimiter: rateLimit('71002', 3000),
    roomsLimiter: rateLimit('71003', 30000)
  },
  preview: {
    name: 'crystal-games-preview',
    apiLimiter: rateLimit('72001', 60),
    socketLimiter: rateLimit('72002', 30),
    roomsLimiter: rateLimit('72003', 300)
  },
  production: {
    name: 'crystal-games',
    apiLimiter: rateLimit('73001', 60),
    socketLimiter: rateLimit('73002', 30),
    roomsLimiter: rateLimit('73003', 300)
  }
}

// A build that names no mode, such as a bare `cf deploy`, has the mode `production`. It is missing
// here, so that such a command fails instead of releasing whatever the working tree contains.
const ENVIRONMENT_OF_MODE: Record<string, keyof typeof ENVIRONMENTS> = {
  development: 'development',
  test: 'development',
  preview: 'preview',
  prod: 'production'
}

// Commands of cf that build nothing evaluate this file without a mode. Development keeps them away
// from the deployed Workers.
export default defineConfig(({ mode = 'development' }) => {
  const environment = ENVIRONMENT_OF_MODE[mode]
  if (!environment) {
    throw new Error(`The mode "${mode}" has no environment. Use the scripts in package.json.`)
  }
  const { name, apiLimiter, socketLimiter, roomsLimiter } = ENVIRONMENTS[environment]

  return {
    worker: {
      name,
      entrypoint,
      compatibilityDate: '2026-12-10',
      // Open tabs of the application this one replaces carry a private player id in their socket
      // URL and keep retrying it here, so query strings must stay out of logs and traces.
      observability: { enabled: true, redactQueryString: true },
      // The Worker serves the page shell itself, for page navigations only. See worker/index.ts.
      assets: { notFoundHandling: 'none', runWorkerFirst: ['/api/*', '/ws/*'] },
      exports: {
        GomokuLobby: exports.durableObject({ storage: 'sqlite' }),
        GomokuRoom: exports.durableObject({ storage: 'sqlite' })
      },
      env: {
        ENVIRONMENT: bindings.text(environment),
        ASSETS: bindings.assets(),
        API_LIMITER: apiLimiter,
        SOCKET_LIMITER: socketLimiter,
        ROOMS_LIMITER: roomsLimiter
      }
    }
  }
})
