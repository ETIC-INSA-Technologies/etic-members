import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { eticPackagesSources } from '@etic-insa/ui/vite'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { searchForWorkspaceRoot } from 'vite'
import { defineConfig } from 'vitest/config'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    // `npm run dev` lit les sources d'etic-packages quand le dépôt est à côté (`../etic-packages`,
    // depuis un worktree aussi) au lieu du paquet installé : une modification de la bibliothèque
    // se voit aussitôt, sans build ni publication. `ETIC_UI_SOURCES` désigne d'autres sources,
    // `ETIC_UI_SOURCES=npm` force le paquet. Build, tests et CI gardent le paquet installé.
    eticPackagesSources(),
    tailwindcss(),
    react(),
  ],
  server: {
    fs: {
      // Dans un worktree, node_modules est un lien vers celui du checkout principal
      // (scripts/preparer-worktree.sh) : Vite suit le lien et refuserait (403) les fichiers
      // servis depuis là, les polices @fontsource en premier. Sans worktree, le chemin réel est
      // déjà sous la racine et l'ajout ne change rien. L'accès aux sources d'etic-packages est
      // ajouté par leur plugin.
      allow: [
        searchForWorkspaceRoot(process.cwd()),
        realpathSync(fileURLToPath(new URL('./node_modules', import.meta.url))),
      ],
    },
  },
  test: {
    // happy-dom plutôt que jsdom : un tiers du temps de la suite allait à créer le jsdom de
    // chaque fichier ; 15 s → 10,5 s, mêmes résultats (2 novembre 2026). Moins fidèle au
    // navigateur : la mise en page se contrôle au navigateur, pas ici.
    environment: 'happy-dom',
    setupFiles: ['./src/test/setup.ts'],
    // Par défaut, un worker par thread logique moins un (15 sur le poste de développement), chacun avec son
    // DOM (~145 Mo sous jsdom) : ce pic a suffi à saturer la VM WSL. Huit au plus.
    maxWorkers: 8,
    // Le barrel d'@etic-insa/ui tire des milliers de modules, que Node relit pour chaque fichier
    // de test isolé. Pré-bundlé une fois en un seul fichier, mis en cache sous
    // node_modules/.vite/vitest. Re-mesuré avec la 0.3.0, qui importe Base UI et date-fns par
    // sous-chemin : suite complète en 18 s avec, 40 s sans (2 novembre 2026) ; il reste utile.
    deps: { optimizer: { client: { enabled: true, include: ['@etic-insa/ui'] } } },
  },
})
