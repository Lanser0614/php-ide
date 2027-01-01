import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import {
    classInFolder,
    generateClassCode,
    namespaceFromFolder,
    parsePsr4,
    resolveClassPath,
    splitFqcn,
} from '../src/classGenerator';

const composer = JSON.stringify({
    autoload: {
        'psr-4': {
            'App\\': 'app/',
            'App\\Models\\': ['app/Models/', 'extra/Models/'],
        },
    },
    'autoload-dev': {
        'psr-4': {
            'Tests\\': 'tests/',
            'App\\Dev\\': 'dev/',
        },
    },
});

test('parsePsr4 нормализует префиксы и сортирует по длине', () => {
    const entries = parsePsr4(composer);
    assert.deepEqual(
        entries.map((entry) => entry.prefix),
        ['App\\Models\\', 'App\\Dev\\', 'Tests\\', 'App\\'],
    );

    const models = entries.find((entry) => entry.prefix === 'App\\Models\\')!;
    assert.deepEqual(models.dirs, ['app/Models', 'extra/Models']);
    assert.equal(models.dev, false);

    const dev = entries.find((entry) => entry.prefix === 'App\\Dev\\')!;
    assert.equal(dev.dev, true);
});

test('parsePsr4 поддерживает префикс без обратного слэша', () => {
    const entries = parsePsr4(JSON.stringify({ autoload: { 'psr-4': { App: 'src' } } }));
    assert.equal(entries[0].prefix, 'App\\');
});

test('resolveClassPath выбирает самый длинный префикс', () => {
    const entries = parsePsr4(composer);
    assert.equal(resolveClassPath('App\\Models\\User', entries)!.relativePath, 'app/Models/User.php');
    assert.equal(
        resolveClassPath('App\\Services\\Billing\\Invoice', entries)!.relativePath,
        'app/Services/Billing/Invoice.php',
    );
    assert.equal(
        resolveClassPath('Tests\\Feature\\LoginTest', entries)!.relativePath,
        'tests/Feature/LoginTest.php',
    );
});

test('resolveClassPath возвращает null, если неймспейс не покрыт', () => {
    const entries = parsePsr4(composer);
    assert.equal(resolveClassPath('Other\\Thing', entries), null);
});

test('resolveClassPath поддерживает fallback-префикс ""', () => {
    const entries = parsePsr4(JSON.stringify({ autoload: { 'psr-4': { '': 'src/' } } }));
    assert.equal(resolveClassPath('Foo\\Bar', entries)!.relativePath, 'src/Foo/Bar.php');
});

test('splitFqcn разбирает имя и допускает ведущий слэш', () => {
    assert.deepEqual(splitFqcn('\\App\\Models\\Product'), {
        namespace: 'App\\Models',
        shortName: 'Product',
        fqcn: 'App\\Models\\Product',
    });
    assert.deepEqual(splitFqcn('Product'), {
        namespace: '',
        shortName: 'Product',
        fqcn: 'Product',
    });
});

test('splitFqcn отклоняет невалидные имена', () => {
    assert.throws(() => splitFqcn('App\\1Bad'));
    assert.throws(() => splitFqcn(''));
    assert.throws(() => splitFqcn('App\\\\Thing'));
});

test('generateClassCode — базовый класс', () => {
    const code = generateClassCode({ namespace: 'App\\Models', shortName: 'Product' });
    assert.equal(
        code,
        '<?php\n\ndeclare(strict_types=1);\n\nnamespace App\\Models;\n\nclass Product\n{\n\n}\n',
    );
});

test('generateClassCode — final + extends + implements', () => {
    const code = generateClassCode({
        namespace: 'App\\Services',
        shortName: 'Stripe',
        modifier: 'final class',
        extends: '\\App\\Services\\Gateway',
        implements: ['\\JsonSerializable', 'Countable'],
    });
    assert.match(code, /final class Stripe extends \\App\\Services\\Gateway implements \\JsonSerializable, Countable/);
});

test('Проводник сохраняет выбранный каталог и требует относительное имя', () => {
    const folder = '/project/extra/Models';
    const ns = namespaceFromFolder(folder, '/project', parsePsr4(composer))!;
    const target = classInFolder('Payment\\Invoice', ns, folder, '/project');
    assert.equal(target.relativePath, 'extra/Models/Payment/Invoice.php');
    assert.equal(target.info.fqcn, 'App\\Models\\Payment\\Invoice');
    for (const input of ['', '   ', '\\', '/', 'A\\..\\Item']) {
        assert.throws(() => classInFolder(input, ns, folder, '/project'));
    }
});

test('Зарезервированные имена отклоняются только на месте имени класса', () => {
    for (const name of ['Match', 'CLASS', 'sElf', 'null', 'string', 'yield', 'readonly']) {
        assert.throws(() => splitFqcn('App\\' + name));
    }
    assert.equal(splitFqcn('App\\Match\\Product').shortName, 'Product');
});

test('generateClassCode — без namespace и strict_types', () => {
    const code = generateClassCode({ shortName: 'Legacy', strictTypes: false });
    assert.equal(code, '<?php\n\nclass Legacy\n{\n\n}\n');
});

test('namespaceFromFolder выводит неймспейс из пути папки', () => {
    const root = '/project';
    const entries = parsePsr4(composer);

    assert.equal(namespaceFromFolder(path.join(root, 'app', 'Models'), root, entries), 'App\\Models');
    assert.equal(namespaceFromFolder(path.join(root, 'app'), root, entries), 'App');
    assert.equal(namespaceFromFolder(path.join(root, 'tests'), root, entries), 'Tests');
    assert.equal(namespaceFromFolder(path.join(root, 'extra', 'Models', 'Payment'), root, entries), 'App\\Models\\Payment');
    assert.equal(namespaceFromFolder(path.join(root, 'other'), root, entries), null);
});
