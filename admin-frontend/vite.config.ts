import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { searchForWorkspaceRoot } from 'vite'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    fs: {
      // Dans un worktree, node_modules est un lien vers celui du checkout principal
      // (scripts/preparer-worktree.sh) : Vite suit le lien et refuserait (403) les fichiers
      // servis depuis là, les polices @fontsource en premier. Sans worktree, le chemin réel est
      // déjà sous la racine et l'ajout ne change rien.
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        realpathSync(fileURLToPath(new URL('./node_modules', import.meta.url))),
      ],
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // Par défaut, un worker par thread logique moins un (15 sur le poste de Lino), chacun avec son
    // jsdom (~145 Mo) : ce pic a suffi à saturer la VM WSL. Huit au plus.
    maxWorkers: 8,
  },
})
