/** Загружает модуль расширения с имитацией API редактора. */
export function withVscode<T>(api: unknown, load: () => T): T {
    const Module = require('node:module') as { _load: (id: string, ...args: unknown[]) => unknown };
    const original = Module._load;
    Module._load = (id, ...args) => id === 'vscode' ? api : original(id, ...args);
    try {
        // Модуль мог быть загружен другим тестом с другой имитацией.
        for (const key of Object.keys(require.cache)) if (/[\\/]out[\\/]src[\\/]/.test(key)) delete require.cache[key];
        return load();
    } finally {
        Module._load = original;
    }
}
