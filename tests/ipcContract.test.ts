// ALC-434-1 — CONTRAT IPC Rust ↔ Svelte, vérifié par la SOURCE des deux côtés :
// 1. toute commande citée depuis `src/lib` existe en `#[tauri::command]` ;
// 2. toute clé d'argument envoyée par le TypeScript est le camelCase d'un paramètre Rust (aucune clé
//    ignorée en silence, aucune valeur de repli fabriquée par un nom de clé faux) ;
// 3. toute structure RENVOYÉE par une commande porte `serde(rename_all = "camelCase")` — le seul
//    moyen d'éviter des clés `snake_case` côté TypeScript.
// Le contrat était déjà tenu : ce fichier est la garde qui empêche toute régression.
// Lancement : node --import ./tests/loader.mjs --test tests/ipcContract.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

function walk(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, exts));
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}

const RUST = walk(join(ROOT, 'src-tauri', 'src'), ['.rs']);
const TS = [...walk(join(ROOT, 'src', 'lib'), ['.ts']), ...walk(join(ROOT, 'src', 'lib'), ['.svelte'])];

/** Découpe une liste au niveau 0 (les génériques contiennent des virgules). */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if ('<([{'.includes(ch)) depth += 1;
    else if (">)]}".includes(ch)) depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** Le camelCase attendu côté Rust pour une clé Tauri : `deckAMeta` → `deck_a_meta`. */
function snake(camel: string): string {
  // Deux passes : la frontière minuscule→MAJUSCULE, puis la fin d'un sigle (`deckAMeta` → `deck_a_meta`,
  // `trackAId` → `track_a_id`) — la règle exacte de Tauri pour les arguments de commande.
  return camel
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

/**
 * Nom de la structure RENVOYÉE : `Result<Vec<LibraryTrack>, Error>` → `LibraryTrack`,
 * `Option<(String, String)>` → `null` (aucune structure nommée), `tauri::ipc::Response` → `null`.
 */
function returnTypeName(rt: string): string | null {
  let t = rt.trim();
  for (let i = 0; i < 3; i += 1) {
    const m = /^(?:Result|Option|Vec)\s*<\s*([\s\S]*)$/.exec(t);
    if (!m) break;
    t = m[1];
  }
  let depth = 0;
  let out = '';
  for (const ch of t) {
    if (ch === '<') depth += 1;
    else if (ch === '>') {
      if (depth === 0) break;
      depth -= 1;
    } else if (ch === ',' && depth === 0) break;
    out += ch;
  }
  const name = out.trim().replace(/^&/, '').split('::').pop()!.trim();
  return /^[A-Z]\w*$/.test(name) ? name : null;
}

interface RustCommand {
  name: string;
  params: string[];
  ret: string;
  file: string;
}
const COMMANDS: RustCommand[] = [];
const SERIALIZABLE = new Map<string, { camel: boolean; file: string }>();

for (const file of RUST) {
  const src = read(file);
  for (const m of src.matchAll(/#\[tauri::command\][\s\S]{0,200}?fn\s+(\w+)\s*\(([\s\S]*?)\)\s*->\s*([^{]+)\{/g)) {
    const params: string[] = [];
    for (const p of splitTop(m[2])) {
      if (!p.includes(':')) continue;
      const [rawName, rawType] = [p.slice(0, p.indexOf(':')), p.slice(p.indexOf(':') + 1)];
      const name = rawName.trim().replace(/^mut\s+/, '');
      // Les entrées d'infrastructure ne viennent pas du TypeScript : elles ne comptent pas.
      if (/(State|AppHandle|Window|Webview|Channel)\s*</.test(rawType) || /\b(AppHandle|WebviewWindow)\b/.test(rawType)) continue;
      params.push(name);
    }
    COMMANDS.push({ name: m[1], params, ret: m[3].trim(), file });
  }
  for (const m of src.matchAll(/((?:#\[[^\]]*\]\s*)*)pub (?:struct|enum) (\w+)/g)) {
    if (!/Serialize/.test(m[1])) continue;
    SERIALIZABLE.set(m[2], { camel: /rename_all = "camelCase"/.test(m[1]), file });
  }
}

/** Appels repérés côté TypeScript : commande citée + clés de son objet d'arguments. */
interface TsCall {
  command: string;
  keys: string[];
  file: string;
}
const CALLS: TsCall[] = [];
for (const file of TS) {
  const src = read(file);
  for (const m of src.matchAll(/['"]([a-z][a-z0-9_]{2,40})['"]/g)) {
    const command = m[1];
    if (!COMMANDS.some((c) => c.name === command)) continue;
    const after = src.slice(m.index! + m[0].length, m.index! + m[0].length + 400);
    const b0 = after.indexOf('{');
    const keys: string[] = [];
    if (b0 !== -1 && !after.slice(0, b0).includes(')')) {
      let depth = 0;
      let end = -1;
      for (let i = b0; i < after.length; i += 1) {
        if (after[i] === '{') depth += 1;
        else if (after[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      if (end > b0) {
        for (const part of splitTop(after.slice(b0 + 1, end))) {
          if (part.includes(':')) keys.push(part.slice(0, part.indexOf(':')).trim());
          else if (part.includes('=')) keys.push(part.slice(0, part.indexOf('=')).trim().replace(/\.\.\./, ''));
        }
      }
    }
    CALLS.push({ command, keys: keys.filter((k) => /^[A-Za-z_]\w*$/.test(k)), file });
  }
}

test('ALC-434-1 — les deux surfaces sont bien lues (garde contre un audit qui ne lit rien)', () => {
  assert.ok(COMMANDS.length >= 40, `commandes Rust lues : ${COMMANDS.length}`);
  assert.ok(COMMANDS.every((c) => c.name && c.file), 'chaque commande a un nom et un fichier');
  assert.ok(SERIALIZABLE.size >= 25, `structures sérialisables lues : ${SERIALIZABLE.size}`);
  assert.ok(CALLS.length >= 30, `appels cités depuis src/lib : ${CALLS.length}`);
  assert.ok(COMMANDS.some((c) => c.name === 'generate_chef_arrangement_score'), 'la commande du duo est lue');
});

test('ALC-434-1 — chaque commande citée depuis src/lib existe côté Rust', () => {
  const missing = [...new Set(CALLS.map((c) => c.command))].filter((c) => !COMMANDS.some((r) => r.name === c));
  assert.deepEqual(missing, [], `commande(s) appelée(s) sans #[tauri::command] : ${missing.join(', ')}`);
});

test('ALC-434-1 — camelCase côté TS = snake_case côté Rust, sans exception', () => {
  const offenders: string[] = [];
  let checked = 0;
  for (const call of CALLS) {
    const rust = COMMANDS.find((c) => c.name === call.command)!;
    const params = new Set(rust.params.map((p) => p.toLowerCase()));
    for (const key of call.keys) {
      checked += 1;
      if (params.has(key.toLowerCase()) || params.has(snake(key))) continue;
      offenders.push(`${call.command} : clé « ${key} » (attendu ${snake(key)}) — ${call.file}`);
    }
  }
  assert.ok(checked >= 15, `clés d'arguments réellement vérifiées : ${checked}`);
  assert.deepEqual(offenders, []);
  // Aucune clé snake_case ne doit être envoyée : Tauri attend la forme camelCase du paramètre Rust.
  const snakeKeys = CALLS.flatMap((c) => c.keys.filter((k) => k.includes('_')).map((k) => `${c.command}.${k}`));
  assert.deepEqual(snakeKeys, [], `clé(s) snake_case envoyée(s) depuis le TypeScript : ${snakeKeys.join(', ')}`);
});

test('ALC-434-1 — les clés de métadonnées de platine sont bien nommées des deux côtés', () => {
  const chef = COMMANDS.find((c) => c.name === 'generate_chef_arrangement_score')!;
  assert.deepEqual(chef.params, ['deck_a_meta', 'deck_b_meta'], 'paramètres Rust du duo');
  const call = CALLS.find((c) => c.command === 'generate_chef_arrangement_score')!;
  assert.deepEqual(call.keys.sort(), ['deckAMeta', 'deckBMeta'], 'clés TypeScript du duo');
  for (const k of call.keys) {
    assert.ok(chef.params.includes(snake(k)), `${k} → ${snake(k)}`);
  }
});

test('ALC-434-1 — toute structure RENVOYÉE par une commande sérialise en camelCase', () => {
  const EXEMPTES = new Set([
    // Jamais renvoyée par une commande : résultat interne de `audio::analyze`, consommé en Rust.
    'AudioAnalysis',
    // Jamais renvoyée par une commande : DTO du fichier de configuration du pont externe
    // (`serde(default)` — lu depuis le disque, pas depuis le WebView).
    'ExternalSeparatorConfig',
  ]);
  const offenders: string[] = [];
  let checked = 0;
  for (const cmd of COMMANDS) {
    const base = returnTypeName(cmd.ret);
    if (!base) continue; // types primitifs, tuples, chemins (`Response`), `String`, `usize`, `bool`
    const info = SERIALIZABLE.get(base);
    if (!info) continue; // type défini hors des sources lues (jamais le cas ici)
    checked += 1;
    if (!info.camel && !EXEMPTES.has(base)) offenders.push(`${cmd.name} → ${base} (${info.file})`);
  }
  assert.ok(checked >= 12, `structures de retour réellement vérifiées : ${checked}`);
  assert.deepEqual(offenders, [], `structure(s) renvoyée(s) sans rename_all camelCase : ${offenders.join(', ')}`);
  // Les deux exempts sont documentés, donc ils doivent exister : une exemption périmée se voit.
  for (const name of EXEMPTES) assert.ok(SERIALIZABLE.has(name), `exemption périmée (structure disparue) : ${name}`);
});

test('ALC-434-1 — la surface Rust non exposée est NOMMÉE, jamais subie', () => {
  // Ces commandes existent en Rust mais ne sont citées nulle part dans src/lib : surface réservée du
  // pont externe (ALC-411) et deux commandes de Librairie. Les figer ici fait apparaître toute
  // nouvelle commande orpheline — et toute commande câblée sans mise à jour de cette liste.
  const ORPHELINES_CONNUES = [
    'check_cached_stems_external',
    'find_negative_arrangement_notes',
    'get_external_separator_status',
    'library_reanalyze_analysis',
    'separate_stems_external',
  ];
  const cited = new Set(CALLS.map((c) => c.command));
  const orphelines = COMMANDS.filter((c) => !cited.has(c.name)).map((c) => c.name).sort();
  assert.deepEqual(orphelines, [...ORPHELINES_CONNUES].sort(), 'surface Rust non appelée');
  // Chacune reste une commande VALIDE du contrat : elles ne sont pas mortes, elles sont réservées.
  for (const name of ORPHELINES_CONNUES) assert.ok(COMMANDS.some((c) => c.name === name), name);
});
