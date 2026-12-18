---
name: webapp-testing
description: Toolkit for interacting with and testing local web applications using Playwright. Supports verifying frontend functionality, debugging UI behavior, capturing browser screenshots, and viewing browser logs. Adapté à AlcheMix II (SvelteKit + Tauri 2) : audits DOM anti-débordement (h-screen overflow-hidden) et captures de preuve 1366x768 / 1920x1080 sur les écrans Platines, Beatgrid, Librairie, Rack FX et Mix Live.
license: Complete terms in LICENSE.txt
---

# Web Application Testing

To test local web applications, write native Python Playwright scripts.

## AlcheMix II — Application projet (SvelteKit + Tauri 2)

Contraintes spécifiques du dépôt `c:\Dev\alchemixII` :

- **Serveur de développement :** `npm run dev` lance `vite dev --port 1420 --strictPort` → URL
  `http://localhost:1420`. Utiliser avec `with_server.py` :
  `--server "npm run dev" --port 1420`.
- **Nativité Tauri :** en navigateur pur, les appels `invoke()` (`@tauri-apps/api/core`) échouent
  (pas de runtime Tauri) : l'**audit DOM / layout / captures reste complet**, mais un flux
  fonctionnel (chargement piste, analyse, SQLite) exige le build Tauri complet (`cargo tauri dev`,
  WebView2) ou un `invoke` simulé (voir `tests/mocks/tauri-core.mjs`).
- **Invariant layout (obligatoire, cf. `.clinerules/03-ui-ux-et-depot.md`) :** conteneur racine
  `h-screen overflow-hidden` — aucun débordement global autorisé. Sur chaque écran audité, vérifier :
  `document.documentElement.scrollHeight <= window.innerHeight &&
   document.documentElement.scrollWidth <= window.innerWidth`.
  Toute valeur supérieure = régression de layout à corriger avant clôture du ticket.
- **Écrans à couvrir + navigation (Barillet Horloger central, `src/lib/utils/viewNav.ts`) :**
  - `Platines` (Deck A / Deck B, toujours visibles latéralement — pas de pastille) ;
  - `Beatgrid` → pastille / libellé `BEATGRID` ;
  - `Librairie` → `LIBRAIRIE` ;
  - `Rack FX` → `RACK FX` ;
  - `Mix Live` → `MIX LIVE`.
- **Captures de preuve :** pour chaque écran, produire des captures aux **deux** résolutions
  `1366x768` et `1920x1080` (viewport Playwright), puis vérifier les invariants anti-débordement
  **dans le même script**. Coller le résultat de l'audit + les chemins des captures dans le journal
  du ticket (`project-tracker/journals.json`).

Exemple type (à adapter selon l'écran cible) :

```python
from playwright.sync_api import sync_playwright

# 'platines' : immédiat (pas de pastille), les 4 autres via le Barillet central
SCREENS = {'beatgrid': 'BEATGRID', 'library': 'LIBRAIRIE', 'fx_rack': 'RACK FX', 'live_mix': 'MIX LIVE'}
VIEWPORTS = [(1366, 768), (1920, 1080)]
NO_OVERFLOW = "() => document.documentElement.scrollHeight <= window.innerHeight && document.documentElement.scrollWidth <= window.innerWidth"

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)  # chromium headless, jamais headful
    for w, h in VIEWPORTS:
        page = browser.new_page(viewport={'width': w, 'height': h})
        page.goto('http://localhost:1420')
        page.wait_for_load_state('networkidle')  # CRITIQUE : attendre le JS
        for name, label in SCREENS.items():
            page.get_by_text(label, exact=True).first.click()
            page.wait_for_timeout(400)  # fondu / transition du Barillet
            assert page.evaluate(NO_OVERFLOW), f'{name} @ {w}x{h} : overflow détecté'
            page.screenshot(path=f'shot-{name}-{w}x{h}.png')
        page.close()  # toujours fermer (ne pas oublier les platines = capture dès goto)
    browser.close()
```

**Helper Scripts Available**:
- `scripts/with_server.py` - Manages server lifecycle (supports multiple servers)

**Always run scripts with `--help` first** to see usage. DO NOT read the source until you try running the script first and find that a customized solution is abslutely necessary. These scripts can be very large and thus pollute your context window. They exist to be called directly as black-box scripts rather than ingested into your context window.

## Decision Tree: Choosing Your Approach

```
User task → Is it static HTML?
    ├─ Yes → Read HTML file directly to identify selectors
    │         ├─ Success → Write Playwright script using selectors
    │         └─ Fails/Incomplete → Treat as dynamic (below)
    │
    └─ No (dynamic webapp) → Is the server already running?
        ├─ No → Run: python scripts/with_server.py --help
        │        Then use the helper + write simplified Playwright script
        │
        └─ Yes → Reconnaissance-then-action:
            1. Navigate and wait for networkidle
            2. Take screenshot or inspect DOM
            3. Identify selectors from rendered state
            4. Execute actions with discovered selectors
```

## Example: Using with_server.py

To start a server, run `--help` first, then use the helper:

**Single server:**
```bash
python scripts/with_server.py --server "npm run dev" --port 5173 -- python your_automation.py
```

**Multiple servers (e.g., backend + frontend):**
```bash
python scripts/with_server.py \
  --server "cd backend && python server.py" --port 3000 \
  --server "cd frontend && npm run dev" --port 5173 \
  -- python your_automation.py
```

To create an automation script, include only Playwright logic (servers are managed automatically):
```python
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True) # Always launch chromium in headless mode
    page = browser.new_page()
    page.goto('http://localhost:5173') # Server already running and ready
    page.wait_for_load_state('networkidle') # CRITICAL: Wait for JS to execute
    # ... your automation logic
    browser.close()
```

## Reconnaissance-Then-Action Pattern

1. **Inspect rendered DOM**:
   ```python
   page.screenshot(path='/tmp/inspect.png', full_page=True)
   content = page.content()
   page.locator('button').all()
   ```

2. **Identify selectors** from inspection results

3. **Execute actions** using discovered selectors

## Common Pitfall

❌ **Don't** inspect the DOM before waiting for `networkidle` on dynamic apps
✅ **Do** wait for `page.wait_for_load_state('networkidle')` before inspection

## Best Practices

- **Use bundled scripts as black boxes** - To accomplish a task, consider whether one of the scripts available in `scripts/` can help. These scripts handle common, complex workflows reliably without cluttering the context window. Use `--help` to see usage, then invoke directly. 
- Use `sync_playwright()` for synchronous scripts
- Always close the browser when done
- Use descriptive selectors: `text=`, `role=`, CSS selectors, or IDs
- Add appropriate waits: `page.wait_for_selector()` or `page.wait_for_timeout()`

## Reference Files

- **examples/** - Examples showing common patterns:
  - `element_discovery.py` - Discovering buttons, links, and inputs on a page
  - `static_html_automation.py` - Using file:// URLs for local HTML
  - `console_logging.py` - Capturing console logs during automation