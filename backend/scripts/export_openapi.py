"""Export the OpenAPI (Swagger) schema of the API to docs/openapi.{json,yaml,html}.

`openapi.html` is a standalone Swagger UI page: the schema and the Swagger UI assets are
inlined, so the file opens offline by double-click and can be shared as-is.

Usage (from backend/): python scripts/export_openapi.py [--out-dir DIR] [--no-html]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "backend"))

# Même précaution que admin-frontend/scripts/gen-api.mjs : le schéma se construit à partir de
# l'objet application seul, sans lifespan ni serveur. APP_ENV=test et ces secrets bidons ne
# servent qu'à satisfaire les gardes de configuration ; aucune ressource réelle n'est touchée.
os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("SESSION_SECRET", "openapi-export-dummy-secret")
os.environ.setdefault("INTERNAL_JWT_SECRET", "openapi-export-dummy-secret")

from app.main import create_app  # noqa: E402

SWAGGER_UI_VERSION = "5"
HTTP_METHODS = {"get", "post", "put", "patch", "delete", "head", "options"}


def _find_swagger_ui_dist(explicit: Path | None) -> Path:
    """Locate a swagger-ui-dist directory, installing it in a temp dir as a last resort."""
    candidates = []
    if explicit:
        candidates.append(explicit)
    candidates.append(REPO_ROOT / "admin-frontend" / "node_modules" / "swagger-ui-dist")

    for candidate in candidates:
        if (candidate / "swagger-ui-bundle.js").is_file():
            return candidate

    npm = shutil.which("npm")
    if npm is None:
        raise SystemExit(
            "swagger-ui-dist introuvable et npm indisponible. Installez-le puis relancez avec "
            "--swagger-ui-dist <chemin>, ou passez --no-html."
        )

    # Le dossier temporaire n'est volontairement pas nettoyé pendant l'exécution : npm y écrit
    # l'arborescence que l'on lit juste après. Il est supprimé par l'appelant (main).
    tmp = Path(tempfile.mkdtemp(prefix="etic-swagger-ui-"))
    print(f"swagger-ui-dist absent — installation temporaire dans {tmp}")
    subprocess.run(
        [npm, "install", f"swagger-ui-dist@{SWAGGER_UI_VERSION}", "--no-save", "--silent"],
        cwd=tmp,
        check=True,
    )
    return tmp / "node_modules" / "swagger-ui-dist"


def _inline_safe(text: str) -> str:
    """Neutralise toute séquence qui fermerait prématurément la balise <script> hôte."""
    return text.replace("</", "<\\/")


def _render_html(schema: dict, dist: Path) -> str:
    css = re.sub(r"/\*# sourceMappingURL=.*?\*/", "", (dist / "swagger-ui.css").read_text("utf-8"))
    bundle = (dist / "swagger-ui-bundle.js").read_text("utf-8")
    spec = _inline_safe(json.dumps(schema, ensure_ascii=False, separators=(",", ":")))
    title = f"{schema['info']['title']} v{schema['info']['version']}"

    return f"""<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>{css}</style>
<style>
  body {{ margin: 0; background: #fafafa; color: #3b4151; }}
  .swagger-ui .topbar {{ display: none; }}
</style>
</head>
<body>
<div id="swagger-ui"></div>
<script>{bundle}</script>
<script>
  window.ui = SwaggerUIBundle({{
    spec: {spec},
    dom_id: "#swagger-ui",
    presets: [SwaggerUIBundle.presets.apis],
    layout: "BaseLayout",
    docExpansion: "none",
    defaultModelsExpandDepth: 0,
    displayRequestDuration: true,
    filter: true,
    tryItOutEnabled: false,
    persistAuthorization: true,
  }});
</script>
</body>
</html>
"""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=REPO_ROOT / "docs",
        help="Output directory (default: <repo>/docs)",
    )
    parser.add_argument(
        "--no-html",
        action="store_true",
        help="Skip the standalone Swagger UI page",
    )
    parser.add_argument(
        "--swagger-ui-dist",
        type=Path,
        default=None,
        help="Path to a swagger-ui-dist directory (default: auto-detect, then npm install)",
    )
    args = parser.parse_args()

    schema = create_app().openapi()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    json_path = args.out_dir / "openapi.json"
    json_path.write_text(
        json.dumps(schema, indent=2, ensure_ascii=False, sort_keys=False) + "\n",
        encoding="utf-8",
    )
    print(f"wrote {json_path}")

    try:
        import yaml
    except ImportError:
        print("PyYAML not installed — skipping openapi.yaml")
    else:
        yaml_path = args.out_dir / "openapi.yaml"
        yaml_path.write_text(
            yaml.safe_dump(schema, allow_unicode=True, sort_keys=False, width=100),
            encoding="utf-8",
        )
        print(f"wrote {yaml_path}")

    if not args.no_html:
        temp_dist: Path | None = None
        try:
            dist = _find_swagger_ui_dist(args.swagger_ui_dist)
            if dist.parts[-2:] == ("node_modules", "swagger-ui-dist") and str(dist).startswith(
                tempfile.gettempdir()
            ):
                temp_dist = dist.parents[1]
            html_path = args.out_dir / "openapi.html"
            html_path.write_text(_render_html(schema, dist), encoding="utf-8")
            print(f"wrote {html_path} ({html_path.stat().st_size // 1024} KiB, standalone)")
        finally:
            if temp_dist is not None:
                shutil.rmtree(temp_dist, ignore_errors=True)

    operations = sum(
        1
        for item in schema["paths"].values()
        for method in item
        if method in HTTP_METHODS
    )
    print(
        f"OpenAPI {schema['openapi']} — {len(schema['paths'])} paths, "
        f"{operations} operations, {len(schema.get('components', {}).get('schemas', {}))} schemas"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
