import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { type Plugin, searchForWorkspaceRoot } from 'vite'
import { defineConfig } from 'vitest/config'

/**
 * Sources locales d'@etic-insa/ui, lues à la place du paquet installé par `npm run dev` : une
 * modification dans etic-packages se voit aussitôt ici, sans build ni publication. Cherchées
 * dans `ETIC_UI_SOURCES`, sinon à côté du dépôt (`../etic-packages`), depuis le checkout
 * principal comme depuis un worktree. `ETIC_UI_SOURCES=npm` force le paquet installé. Le build,
 * les tests et la CI utilisent toujours le paquet installé.
 */
function sourcesUiLocales(): string | null {
  const choix = process.env.ETIC_UI_SOURCES
  if (choix === 'npm') return null
  let chemin = choix
  if (!chemin) {
    try {
      const depotGit = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
        encoding: 'utf8',
      }).trim()
      chemin = resolve(dirname(depotGit), '../etic-packages/packages/ui/src')
    } catch {
      return null
    }
  }
  return existsSync(resolve(chemin, 'index.ts')) ? chemin : null
}

/** Ajoute à `src/tailwind.css` le `@source` des sources locales, que Tailwind doit lire pour
 *  générer les classes des composants modifiés (un `@source` y est écrit en dur sinon). */
function sourceTailwind(sources: string): Plugin {
  return {
    name: 'etic-ui-sources-tailwind',
    enforce: 'pre',
    transform(code, id) {
      if (id.split('?')[0].endsWith('/src/tailwind.css')) {
        return `${code}\n@source ${JSON.stringify(sources)};\n`
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ command }) => {
  const sourcesUi = command === 'serve' && !process.env.VITEST ? sourcesUiLocales() : null
  return {
    plugins: [sourcesUi ? sourceTailwind(sourcesUi) : null, tailwindcss(), react()],
    resolve: sourcesUi
      ? {
          alias: {
            '@etic-insa/ui/styles.css': resolve(sourcesUi, 'styles.css'),
            '@etic-insa/ui': resolve(sourcesUi, 'index.ts'),
            // Les composants de la bibliothèque s'importent entre eux par « @etic-ui/… ».
            '@etic-ui': sourcesUi,
          },
          // Une seule copie de React, même si etic-packages a ses propres node_modules.
          dedupe: ['react', 'react-dom'],
        }
      : undefined,
    server: {
      fs: {
        // Dans un worktree, node_modules est un lien vers celui du checkout principal
        // (scripts/preparer-worktree.sh) : Vite suit le lien et refuserait (403) les fichiers
        // servis depuis là, les polices @fontsource en premier. Sans worktree, le chemin réel est
        // déjà sous la racine et l'ajout ne change rien. Les sources locales d'@etic-insa/ui (et
        // les node_modules d'etic-packages qu'elles importent) sont hors de la racine aussi.
        allow: [
          searchForWorkspaceRoot(process.cwd()),
          realpathSync(fileURLToPath(new URL('./node_modules', import.meta.url))),
          ...(sourcesUi ? [resolve(sourcesUi, '../../..')] : []),
        ],
      },
    },
    test: {
      // happy-dom plutôt que jsdom : un tiers du temps de la suite allait à créer le jsdom de
      // chaque fichier ; 15 s → 10,5 s, mêmes résultats (2 novembre 2026). Moins fidèle au
      // navigateur : la mise en page se contrôle au navigateur, pas ici.
      environment: 'happy-dom',
      setupFiles: ['./src/test/setup.ts'],
      // Par défaut, un worker par thread logique moins un (15 sur le poste de Lino), chacun avec son
      // DOM (~145 Mo sous jsdom) : ce pic a suffi à saturer la VM WSL. Huit au plus.
      maxWorkers: 8,
      // Le barrel d'@etic-insa/ui tire des milliers de modules, que Node relit pour chaque fichier
      // de test isolé. Pré-bundlé une fois en un seul fichier, mis en cache sous
      // node_modules/.vite/vitest. Re-mesuré avec la 0.3.0, qui importe Base UI et date-fns par
      // sous-chemin : suite complète en 18 s avec, 40 s sans (2 novembre 2026) ; il reste utile.
      deps: { optimizer: { client: { enabled: true, include: ['@etic-insa/ui'] } } },
    },
  }
})
