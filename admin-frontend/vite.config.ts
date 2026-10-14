import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Par défaut, un worker par thread logique moins un (15 sur le poste de Lino), chacun avec son
    // jsdom (~145 Mo) : ce pic a suffi à saturer la VM WSL. Huit au plus.
    maxWorkers: 8,
  },
})
