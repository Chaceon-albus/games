import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const DEPLOYED_ENVIRONMENTS = ['preview', 'production']

export default defineConfig(({ mode }) => {
  // The mode alone selects the environment in wrangler.jsonc. The plugin takes it from this variable,
  // and a value exported in the shell would win over a .env file, so a preview could reach production.
  // Empty selects the top level, which is local development.
  process.env.CLOUDFLARE_ENV = DEPLOYED_ENVIRONMENTS.includes(mode) ? mode : ''

  return {
    plugins: [react(), tailwindcss(), cloudflare({ viteEnvironment: { name: 'worker' } })],
    resolve: { tsconfigPaths: true }
  }
})
