import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildIconTheme, iconKey, writeIconTheme } from '../src/iconTheme';

test('iconKey: папка и файл в нижнем регистре', () => {
    assert.equal(iconKey(path.join('/app', 'Interfaces', 'UniqueJob.php')), 'interfaces/uniquejob.php');
});

test('buildIconTheme: одноимённые класс и интерфейс, запасная база', () => {
    const theme = buildIconTheme('/ide/out/theme.json', '/ide/icons', { 'models/user.php': 'class', 'contracts/user.php': 'interface' });
    assert.deepEqual(theme.fileNames, { 'models/user.php': '_php_ide_class', 'contracts/user.php': '_php_ide_interface' });
    assert.equal(theme.iconDefinitions._php_ide_class.iconPath, './../icons/php-class.svg');
    assert.equal(theme.folder, '_folder');
});

test('buildIconTheme: чужая база сохраняется, пути пересчитываются', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'php-ide-icons-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const base = path.join(dir, 'atom/dist/theme.json');
    fs.mkdirSync(path.dirname(base), { recursive: true });
    fs.writeFileSync(base, JSON.stringify({
        iconDefinitions: { js: { iconPath: '../icons/js.svg' } }, fonts: [{ id: 'f', src: [{ path: './f.woff' }] }],
        fileNames: { 'package.json': 'js' }, folderNames: { http: 'js' }, light: { fileNames: {} },
    }));
    const file = path.join(dir, 'ide/out/theme.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const theme = buildIconTheme(file, path.join(dir, 'ide/icons'), { 'a/b.php': 'enum' }, base);
    assert.equal(theme.iconDefinitions.js.iconPath, './../../atom/icons/js.svg');
    assert.equal(theme.fonts?.[0].src?.[0].path, './../../atom/dist/f.woff');
    assert.deepEqual(theme.fileNames, { 'package.json': 'js', 'a/b.php': '_php_ide_enum' });
    assert.deepEqual(theme.light?.fileNames, { 'a/b.php': '_php_ide_enum' });
    assert.deepEqual(theme.folderNames, { http: 'js' });
    assert.equal(writeIconTheme(file, theme), true);
    assert.equal(writeIconTheme(file, theme), false);
});
