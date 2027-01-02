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
            { name: 'sku', static: false },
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

test('indexPhpFile: анонимный класс не попадает в индекс и не отдаёт свои методы', () => {
    assert.deepEqual(indexPhpFile('<?php return new class extends Migration { function up() {} };'), { namespace: '', classes: [], functions: [] });
    const [outer, ...rest] = indexPhpFile(`<?php
class Outer {
    public function a() { return new class(fn () => [1], function () { return 2; }) implements X { public int $inner; public function hidden() {} }; }
    public function b() {}
}`).classes;
    assert.deepEqual(rest, []);
    assert.deepEqual(outer.methods.map(method => method.name), ['a', 'b']);
    assert.deepEqual(outer.properties, []);
});

test('indexPhpFile: case в enum, составные типы, private(set) и типизированные константы', () => {
    const [status, model] = indexPhpFile(`<?php
enum Status: string {
    case Active = 'a';
    case Off = 'o';
    const string DEFAULT = 'a';
    public function label(): string { switch ($this->value) { case FOO: return ''; } }
}
class Model extends \\Base\\Model {
    public A&B $both;
    public (A&B)|null $dnf;
    public private(set) string $name;
    private(set) int $id;
    protected int | string $spaced;
    const string A = 'a';
    final public const ?int B = 1;
    const C = 2;
    public function run() { $f = static fn(A $x) => $x; }
}`).classes;
    assert.deepEqual(status.constants, ['Active', 'Off', 'DEFAULT']);
    assert.deepEqual(model.constants, ['A', 'B', 'C']);
    assert.deepEqual(model.properties.map(({ name, visibility }) => [name, visibility]),
        [['both', 'public'], ['dnf', 'public'], ['name', 'public'], ['id', 'public'], ['spaced', 'protected']]);
    assert.equal(model.parentFqcn, 'Base\\Model');
});

const properties = (code: string) => indexPhpFile('<?php\n' + code).classes[0].properties
    .map(({ name, visibility, static: isStatic }) => `${visibility} ${isStatic ? 'static ' : ''}${name}`);
const constants = (code: string) => indexPhpFile('<?php\n' + code).classes[0].constants;

test('indexPhpFile: атрибуты на одной строке с объявлением', () => {
    const code = `class A {
    #[Inject] private Foo $f;
    #[Inject(new Bag([1, [2]])), Other] #[Third(']')] protected static ?int $g = 1;
    #[Multi(
        [1],
    )] public $h;
    #[Flag] const X = 1;
    #[Get('/x')] private static function run(#[SensitiveParameter] string $secret) {}
}`;
    assert.deepEqual(properties(code), ['private f', 'protected static g', 'public h']);
    assert.deepEqual(constants(code), ['X']);
    assert.deepEqual(indexPhpFile('<?php\n' + code).classes[0].methods.map(({ name, visibility, static: isStatic }) => [name, visibility, isStatic]),
        [['run', 'private', true]]);
});

test('indexPhpFile: несколько объявлений в одном операторе и на одной строке', () => {
    const code = `class A { public int $a; protected $b = [1, 'x, $no' => [2, 3]], $c,
        $d = self::X; const X = 1, Y = [1, 2], Z = 'a, B = 1'; final public const int P = 1, Q = 2; private ?Foo $e; }`;
    assert.deepEqual(properties(code), ['public a', 'protected b', 'protected c', 'protected d', 'private e']);
    assert.deepEqual(constants(code), ['X', 'Y', 'Z', 'P', 'Q']);
});

test('indexPhpFile: promoted-свойства в одну и в несколько строк', () => {
    const expected = ['private sku', 'public limit', 'protected list', 'public both'];
    assert.deepEqual(properties(`class A {
    public function __construct(private string $sku, int $plain, readonly int $limit = 5, protected array $list = [1, 2], $last = null, public A&B $both = new C(1, 2)) {}
}`), expected);
    assert.deepEqual(properties(`class A {
    public function __construct(
        private string $sku,
        int $plain,
        #[Config('a')] readonly int $limit = 5,
        protected array $list = [1, 2],
        $last = null,
        public A&B $both = new C(1, 2),
    ) {}
}`), expected);
    assert.deepEqual(properties('class A { public function __construct(private $a, $b, string $c) {} public function run(int $d, $e) {} }'), ['private a']);
});

test('indexPhpFile: переменные внутри методов не становятся свойствами', () => {
    assert.deepEqual(properties(`class A {
    public function a() { static $cache = [], $other; $f = static fn ($x) => $x; }
    public function b()
    {
        static $line;
    }
    public string $hook { get => $this->hook; set (string $value) { static $n; $this->hook = $value; } }
    public int $after;
}`), ['public hook', 'public after']);
});

test('indexPhpFile: недописанный код не скрывает остальные члены', () => {
    for (const broken of ['$this->', 'if ($x) {', '$this->call(', 'return new class extends X {']) {
        const [symbol] = indexPhpFile(`<?php
class A {
    private int $before;
    public function a() {
        ${broken}
    }
    public int $x, $y;
    public function b() {}
}`).classes;
        assert.deepEqual(symbol.methods.map(method => method.name), ['a', 'b'], broken);
        assert.deepEqual(symbol.properties.map(property => property.name), ['before', 'x', 'y'], broken);
    }
});

test('indexPhpFile: сигнатура, описание и @return', () => {
    const [{ methods }] = indexPhpFile(`<?php
class A {
    /**
     * Находит запись.
     *
     * @return static|null
     */
    public static function find(int $id, string $by = 'id'): ?static {}
}`).classes;
    assert.deepEqual(methods, [{ name: 'find', signature: "find(int $id, string $by = 'id'): ?static", summary: 'Находит запись.',
        returns: 'static|null', static: true, visibility: 'public' }]);
});

test('indexPhpFile: enum с case, методом и константой', () => {
    const [symbol] = indexPhpFile("<?php enum Status: string { case New = 'new'; #[Label('x')] case Old = 'old'; const string DEFAULT = 'new'; public function label(): string {} }").classes;
    assert.equal(symbol.kind, 'enum');
    assert.deepEqual(symbol.constants, ['New', 'Old', 'DEFAULT']);
    assert.deepEqual(symbol.methods.map(method => method.name), ['label']);
});

test('indexPhpFile: переменные $class и $enum не создают классов', () => {
    const { classes } = indexPhpFile(`<?php
use Lib\\Enum as BaseEnum;
use Trait as Other;
class Real {
    public function a($class) { if ($class instanceof Foo) {} foreach ($enum as $v) {} foreach ($this->enum as $v) {} }
    public function b() {}
}
if ($interface instanceof Foo) { function helper() {} }
final class Second {}`);
    assert.deepEqual(classes.map(item => [item.name, item.methods.map(method => method.name)]), [['Real', ['a', 'b']], ['Second', []]]);
});
