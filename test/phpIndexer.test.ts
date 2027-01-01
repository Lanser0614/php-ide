import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { indexPhpFile } from '../src/phpIndexer';

const productPhp = `<?php

namespace App\\Models;

final class Product extends Model
{
    public const STATUS_ACTIVE = 'active';
    private const SECRET = 'x';

    public string $name;
    protected static ?int $count = 0;
    private readonly array $tags;

    public function __construct(private string $sku)
    {
    }

    public function save(): bool
    {
        return true;
    }

    public static function find(int $id): ?self
    {
        return null;
    }

    protected function helper(): void {}
}

interface Jsonable {}
trait HasSlug { public function slug(): string { return ''; } }
enum Status: string { case Active = 'active'; }
`;

test('indexPhpFile находит класс, методы, свойства и константы', () => {
    const file = indexPhpFile(productPhp);
    assert.equal(file.namespace, 'App\\Models');

    const product = file.classes.find((cls) => cls.name === 'Product')!;
    assert.ok(product, 'Product должен быть в индексе');
    assert.equal(product.kind, 'class');
    assert.equal(product.fqcn, 'App\\Models\\Product');
    assert.equal(product.extends, 'Model');

    assert.deepEqual(
        product.methods.map((method) => ({ name: method.name, static: method.static })),
        [
            { name: '__construct', static: false },
            { name: 'save', static: false },
            { name: 'find', static: true },
            { name: 'helper', static: false },
        ],
    );

    assert.deepEqual(
        product.properties.map((property) => ({ name: property.name, static: property.static })),
        [
            { name: 'name', static: false },
            { name: 'count', static: true },
            { name: 'tags', static: false },
        ],
    );

    assert.deepEqual(product.constants, ['STATUS_ACTIVE', 'SECRET']);
});

test('indexPhpFile находит интерфейсы, трейты и enum', () => {
    const file = indexPhpFile(productPhp);
    const kinds = Object.fromEntries(file.classes.map((cls) => [cls.name, cls.kind]));
    assert.deepEqual(kinds, {
        Product: 'class',
        Jsonable: 'interface',
        HasSlug: 'trait',
        Status: 'enum',
    });

    const traitCls = file.classes.find((cls) => cls.name === 'HasSlug')!;
    assert.deepEqual(traitCls.methods.map((method) => method.name), ['slug']);
});

test('indexPhpFile находит функции верхнего уровня, но не методы классов', () => {
    const file = indexPhpFile(`<?php

namespace App\\Support;

function format_money(float $amount): string
{
    return number_format($amount, 2);
}

class Helper
{
    public function format(float $amount): string
    {
        return format_money($amount);
    }
}
`);
    assert.equal(file.namespace, 'App\\Support');
    assert.deepEqual(
        file.functions.map((fn) => ({ name: fn.name, fqcn: fn.fqcn })),
        [{ name: 'format_money', fqcn: 'App\\Support\\format_money' }],
    );
    assert.equal(file.classes.length, 1);
    assert.equal(file.classes[0].name, 'Helper');
});

test('indexPhpFile работает с файлом без namespace', () => {
    const file = indexPhpFile(`<?php

class Legacy
{
    public function run(): void {}
}
`);
    assert.equal(file.namespace, '');
    assert.equal(file.classes[0].fqcn, 'Legacy');
});
