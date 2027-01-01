import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

test('findLaravelRoots: корень, подпапки, vendor и глубина', (t) => {
    const Module = require('node:module') as { _load: (id: string, ...args: unknown[]) => unknown };
    const load = Module._load;
    Module._load = (id, ...args) => id === 'vscode' ? {} : load(id, ...args);
    t.after(() => { Module._load = load; });
    const { findLaravelRoots } = require('../src/laravelProject') as typeof import('../src/laravelProject');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'php-ide-projects-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const artisan = (folder: string) => {
        fs.mkdirSync(path.join(root, folder), { recursive: true });
        fs.writeFileSync(path.join(root, folder, 'artisan'), '');
    };
    assert.deepEqual(findLaravelRoots(root), []);
    for (const folder of ['backend', 'services/orders', 'vendor/pkg', 'a/b/c/d']) artisan(folder);
    assert.deepEqual(findLaravelRoots(root).map(item => path.relative(root, item)).sort(), ['backend', path.join('services', 'orders')]);
    artisan('.');
    assert.deepEqual(findLaravelRoots(root), [root]);
});
