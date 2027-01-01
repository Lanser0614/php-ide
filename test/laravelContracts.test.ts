import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { contractMethods, contractSuggestions, isFalseContractError } from '../src/laravelContracts';

const error = (method: string, contract = 'Filesystem\\Filesystem') =>
    `Method "${method}" does not exist on interface "Illuminate\\Contracts\\${contract}"`;

test('Методы реализации за интерфейсами Laravel', async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'php-ide-contracts-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const source = (name: string, code: string) => {
        const file = path.join(root, 'vendor/laravel/framework/src/Illuminate', name + '.php');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '<?php\n' + code);
    };
    source('Filesystem/FilesystemAdapter', `namespace Illuminate\\Filesystem;
use Illuminate\\Support\\Traits\\Conditionable;
class FilesystemAdapter extends Base {
    use Conditionable;
    public function download($path, $name = null) {}
    protected function hidden() {}
}`);
    source('Filesystem/Base', 'namespace Illuminate\\Filesystem;\nclass Base { public function fromParent() {} }');
    source('Support/Traits/Conditionable', 'namespace Illuminate\\Support\\Traits;\ntrait Conditionable { public function when() {} }');
    source('Support/Facades/Storage', `namespace Illuminate\\Support\\Facades;
/**
 * @method static \\Illuminate\\Contracts\\Filesystem\\Filesystem disk(string|null $name = null)
 * @method static bool exists(string $path)
 */
class Storage extends Facade {}`);

    await t.test('скрывается только реально существующий публичный метод', async () => {
        assert.equal(await isFalseContractError(root, error('download')), true);
        assert.equal(await isFalseContractError(root, error('downlod')), false);
        assert.equal(await isFalseContractError(root, error('hidden')), false);
        assert.equal(await isFalseContractError(root, error('download', 'Unknown\\Thing')), false);
        assert.equal(await isFalseContractError('/нет', error('download')), false);
        assert.equal(await isFalseContractError(root, 'Method "download" does not exist on class "App\\Foo"'), false);
    });
    await t.test('учитываются родитель и трейты', async () => {
        const methods = await contractMethods(root, '\\Illuminate\\Contracts\\Filesystem\\Filesystem');
        assert.deepEqual([...methods!.keys()].sort(), ['download', 'fromparent', 'when']);
    });
    await t.test('подсказки после фасада и через переменную', async () => {
        const use = '<?php\nuse Illuminate\\Support\\Facades\\Storage;\n';
        const names = async (code: string) => (await contractSuggestions(root, use + code))?.map(item => item.name);
        const expected = ['download', 'when', 'fromParent'];
        assert.deepEqual(await names("Storage::disk('public')->"), expected);
        assert.deepEqual(await names("Storage::disk('public')->down"), expected);
        assert.deepEqual(await names("$disk = Storage::disk('public');\n$disk->"), expected);
        assert.equal(await names("Storage::exists('a')->"), undefined);
        assert.equal(await names("Storage::disk('public')->download('x')->"), undefined);
        assert.equal(await names('$other->'), undefined);
    });
});
