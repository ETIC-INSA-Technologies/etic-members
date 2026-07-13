/**
 * Génère `src/types/openapi.gen.ts` à partir de l'OpenAPI du backend FastAPI.
 *
 * Deux étapes :
 *   1. on demande son schéma à l'application FastAPI *sans lancer de serveur*
 *      (`create_app().openapi()`), ce qui évite d'avoir à démarrer Postgres ;
 *   2. on passe le JSON obtenu à `openapi-typescript`.
 *
 * Les deux secrets passés en environnement sont volontairement bidons : depuis le
 * durcissement de l'auth, le démarrage refuse un secret vide. Ils ne servent qu'à
 * satisfaire cette garde le temps de construire l'objet application ; APP_ENV=test
 * garantit qu'aucune ressource réelle n'est touchée.
 *
 * Le fichier généré est COMMITÉ : c'est ce qui rend toute dérive du contrat
 * visible en revue, et ce que la CI recontrôle (voir .github/workflows/ci.yml).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const frontendDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const backendDir = resolve(frontendDir, "..", "backend");
const outFile = join(frontendDir, "src", "types", "openapi.gen.ts");

// Le spec est un artefact intermédiaire : il vit dans un dossier temporaire pour
// ne jamais polluer l'arbre de travail (seul openapi.gen.ts est versionné).
const tmp = mkdtempSync(join(tmpdir(), "etic-openapi-"));
const specFile = join(tmp, "openapi.json");

const python = process.env.PYTHON ?? "python3";

try {
  execFileSync(
    python,
    [
      "-c",
      [
        "import json, sys",
        "from app.main import create_app",
        "json.dump(create_app().openapi(), open(sys.argv[1], 'w'))",
      ].join("\n"),
      specFile,
    ],
    {
      cwd: backendDir,
      stdio: ["ignore", "inherit", "inherit"],
      env: {
        ...process.env,
        APP_ENV: "test",
        SESSION_SECRET: "openapi-export-dummy-secret",
        INTERNAL_JWT_SECRET: "openapi-export-dummy-secret",
      },
    },
  );

  execFileSync(
    process.execPath,
    [
      join(frontendDir, "node_modules", "openapi-typescript", "bin", "cli.js"),
      specFile,
      "--output",
      outFile,
      // Les schémas Pydantic « objet opaque » (`dict`, sans propriétés déclarées :
      // les payloads de brouillon, les diffs old_value/new_value des logs) sortent
      // en `unknown` plutôt qu'en `Record<string, never>` — un type inhabitable
      // qu'aucun type local ne pourrait raffiner.
      "--empty-objects-unknown",
    ],
    { cwd: frontendDir, stdio: "inherit" },
  );

  console.log(`OpenAPI -> ${outFile}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
