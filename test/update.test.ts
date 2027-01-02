import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { vsixIdentity } from '../src/vsix';
import { withVscode } from './withVscode';

function zip(files: Record<string, string>): Buffer {
    const local: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    for (const [name, text] of Object.entries(files)) {
        const data = deflateRawSync(text);
        const head = Buffer.alloc(30);
        head.writeUInt32LE(0x04034b50, 0);
        head.writeUInt16LE(name.length, 26);
        const entry = Buffer.alloc(46);
        entry.writeUInt32LE(0x02014b50, 0);
        entry.writeUInt16LE(8, 10);
        entry.writeUInt32LE(data.length, 20);
        entry.writeUInt16LE(name.length, 28);
        entry.writeUInt32LE(offset, 42);
        local.push(head, Buffer.from(name), data);
        central.push(entry, Buffer.from(name));
        offset += head.length + name.length + data.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...local, ...central, end]);
}
const vsix = (version: string, name = 'php-ide') =>
    zip({ 'extension.vsixmanifest': '<xml/>', 'extension/package.json': JSON.stringify({ publisher: 'local', name, version }) });

test('vsixIdentity читает package.json из архива', () => {
    assert.deepEqual(vsixIdentity(vsix('1.2.3')), { id: 'local.php-ide', version: '1.2.3' });
    assert.throws(() => vsixIdentity(Buffer.from('<html>')), /не является архивом/);
    assert.throws(() => vsixIdentity(zip({ a: '' })), /нет extension\/package.json/);
});

test('php-ide-update устанавливает только проверенный VSIX', { skip: process.platform === 'win32' }, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'php-ide-update-test-'));
    const { PATH, CODE_BIN } = process.env;
    t.after(() => {
        process.env.PATH = PATH;
        if (CODE_BIN === undefined) delete process.env.CODE_BIN; else process.env.CODE_BIN = CODE_BIN;
        fs.rmSync(dir, { recursive: true, force: true });
    });
    // curl отдаёт описание релиза или файл, редактор записывает свои аргументы.
    const script = (name: string, body: string) => fs.writeFileSync(path.join(dir, name), '#!/bin/sh\nset -eu\n' + body, { mode: 0o755 });
    script('curl', `for last; do :; done
case " $* " in *" --max-time "*) ;; *) exit 9 ;; esac
case "$last" in
  https://github.com/Lanser0614/php-ide/releases/latest/download/php-ide.json) cat '${dir}/release.json' ;;
  https://github.com/Lanser0614/php-ide/releases/download/v1.2.3/php-ide.vsix)
    while [ "$1" != -o ]; do shift; done; cp '${dir}/file.vsix' "$2" ;;
  *) exit 8 ;;
esac`);
    script('my-code', `[ -f "$4" ]; echo "$1 $2 $3 $5" >> '${dir}/calls'`);
    script('code', 'exit 7');
    process.env.PATH = dir + path.delimiter + PATH;
    process.env.CODE_BIN = 'my-code';

    let update!: () => Promise<void>;
    const errors: string[] = [];
    const infos: string[] = [];
    withVscode({
        ProgressLocation: {},
        commands: { registerCommand: (_: string, handler: typeof update) => { update = handler; } },
        workspace: { getConfiguration: () => ({ get: () => 'Профиль' }) },
        window: {
            withProgress: (_: unknown, task: () => unknown) => task(),
            showErrorMessage: (text: string) => errors.push(text),
            showInformationMessage: async (text: string) => { infos.push(text); },
        },
    }, () => require('../src/update') as typeof import('../src/update')).registerUpdateCommand();
    const release = (file: Buffer, sha256: string | null = createHash('sha256').update(file).digest('hex'), version = '1.2.3') => {
        fs.writeFileSync(path.join(dir, 'file.vsix'), file);
        fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({ version, sha256 }));
    };
    const calls = () => fs.existsSync(path.join(dir, 'calls')) ? fs.readFileSync(path.join(dir, 'calls'), 'utf8') : '';

    release(vsix('1.2.3'), 'a'.repeat(64));
    await update();
    release(vsix('1.2.2'));
    await update();
    release(vsix('1.2.3', 'other'));
    await update();
    release(vsix('1.2.3'), null);
    await update();
    release(vsix('1.2.3'), undefined, '../nightly');
    await update();
    fs.writeFileSync(path.join(dir, 'release.json'), '<html>');
    await update();
    assert.deepEqual(errors.map(text => text.replace(/^.* — /, '')), [
        'не совпала контрольная сумма php-ide.vsix', 'неожиданное расширение или версия: local.php-ide@1.2.2',
        'неожиданное расширение или версия: local.other@1.2.3', 'в php-ide.json нет версии или SHA-256',
        'в php-ide.json нет версии или SHA-256', 'не удалось прочитать php-ide.json',
    ]);
    assert.equal(calls(), '');

    release(vsix('1.2.3'));
    await update();
    assert.equal(errors.length, 6);
    assert.equal(calls(), '--profile Профиль --install-extension --force\n');
    assert.deepEqual(infos, ['PHP IDE обновлён до версии 1.2.3.']);
});
