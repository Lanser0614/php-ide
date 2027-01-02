import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isExcluded, pintConfig, projectPint, runPint } from '../src/pint';

test('Форматирование через Pint', async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'php-ide-pint-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const defaults = path.resolve(__dirname, '../../config/pint.json');
    const own = path.join(root, 'pint.json');

    await t.test('правила берутся только из pint.json проекта', () => {
        assert.equal(pintConfig(root), undefined);
        assert.equal(projectPint(root), undefined);
        assert.equal(isExcluded(undefined, root, path.join(root, 'app/A.php')), false);
        assert.equal(isExcluded(undefined, root, path.join(root, 'vendor/A.php')), true);
        assert.equal(JSON.parse(fs.readFileSync(defaults, 'utf8')).preset, 'laravel');
        fs.writeFileSync(own, JSON.stringify({ exclude: ['app/Legacy'], notName: ['*Stub.php'], notPath: ['gen/a.php'] }));
        assert.equal(pintConfig(root), own);
    });
    await t.test('исключения из pint.json и служебные папки', () => {
        const check = (file: string) => isExcluded(own, root, path.join(root, file));
        for (const file of ['vendor/a/B.php', 'bootstrap/cache/x.php', 'resources/views/a.blade.php', 'app/Legacy/A.php', 'app/UserStub.php', 'gen/a.php']) {
            assert.equal(check(file), true, file);
        }
        for (const file of ['app/A.php', 'app/LegacyNew/A.php', 'bootstrap/app.php']) assert.equal(check(file), false, file);
    });
    // Вместо Pint — скрипт с тем же интерфейсом: последний аргумент это файл.
    const script = (body: string) => {
        const file = path.join(root, 'fake.js');
        fs.writeFileSync(file, 'const fs = require("fs"), file = process.argv.at(-1);\n' + body);
        return [process.execPath, file];
    };
    await t.test('возвращает исправленный текст и удаляет временный файл', async () => {
        const command = script('fs.writeFileSync(file, fs.readFileSync(file, "utf8").toUpperCase() + file + process.argv.includes("--config=" + process.cwd() + "/pint.json"));');
        const result = await runPint(command, fs.realpathSync(root), path.join(fs.realpathSync(root), 'pint.json'), 'A.php', 'код ');
        assert.match(result, /^КОД .*A\.phptrue$/);
        assert.equal(fs.existsSync(result.slice('КОД '.length, -'true'.length)), false);
    });
    await t.test('без pint.json правила не передаются', async () => {
        const command = script('fs.writeFileSync(file, String(process.argv.some(arg => arg.startsWith("--config"))));');
        assert.equal(await runPint(command, root, undefined, 'A.php', ''), 'false');
    });
    await t.test('сообщает синтаксическую ошибку', async () => {
        const command = script('console.log(JSON.stringify({ errors: [{ message: \'unexpected token "{"\' }] })); process.exit(1);');
        await assert.rejects(runPint(command, root, own, 'A.php', ''), { message: 'unexpected token "{"' });
    });
});
