// @ts-nocheck  // ALC-272 : mock ESM de `@tauri-apps/api/core` pour tests IPC (hors WebView2 / Tauri).
// Le loader `tests/loader.mjs` redirige la bare specifier `@tauri-apps/api/core` vers ce module,
// de sorte qu'un test puisse import `client.ts` et espionner les arguments envoyés à `invoke`.

let _target = async () => {
  throw new Error('invoke() non simulé — installer un spy via __setInvoke()');
};
const calls = [];

/** Installe la fonction appelée par `invoke(command, args)`. */
export function __setInvoke(fn) {
  _target = typeof fn === 'function' ? fn : async () => null;
}

/** Retourne la liste des appels `{ command, args }` enregistrés par le mock. */
export function __getCalls() {
  return calls;
}

/** Vide les appels enregistrés et réinitialise la cible par défaut. */
export function __reset() {
  calls.length = 0;
  _target = async () => {
    throw new Error('invoke() non simulé — installer un spy via __setInvoke()');
  };
}

/** Signature compatible Tauri v2 : `async (command: string, args?: Record<string, unknown>)`. */
export async function invoke(command, args) {
  calls.push({ command, args });
  return _target(command, args);
}

/** Constructeur de canal de progression (utilisé par `installChefLlmModel`). */
export function Channel() {}