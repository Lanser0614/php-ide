import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { indexPhpFile } from '../src/phpIndexer';
import {
    eloquentSuggestions, indexMigration, indexModel, loadLaravelApi, newEloquentIndex,
} from '../src/eloquentCompletion';

const index = newEloquentIndex();
const model = (code: string) => {
    const php = '<?php\nnamespace App\\Models;\nuse Illuminate\\Database\\Eloquent\\Model as Base;\n' + code;
    indexModel(index, indexPhpFile(php).classes[0], php);
};
model('abstract class AbstractOrder extends Base {}');
model('class Product extends Base {}');
model('class Item extends Base { public function product() { return $this->belongsTo(Product::class); } }');
model('class Plain extends Unrelated {}');
model([
    '/** @property string $total */',
    'class OrderRequest extends AbstractOrder {',
    "    protected $fillable = ['title'];",
    "    protected $casts = ['paid' => 'boolean'];",
    '    public function items() { return $this->hasMany(Item::class); }',
    '    public function scopeActive(Builder $query, int $limit) {}',
    '    #[Scope]',
    '    protected function published(Builder $query): void {}',
    '    public function cancel(): void {}',
    '    private function internal() {}',
    '}',
].join('\n'));
indexMigration(index, "<?php Schema::create('order_requests', function ($table) { $table->id(); $table->foreignId('user_id'); $table->timestamps(); });");
indexMigration(index, "<?php Schema::create('users', function ($table) { $table->string('unrelated'); });");

const prefix = '<?php\nnamespace App\\Http;\nuse App\\Models\\OrderRequest as Order;\n';
const fullChain = "Order::query()\n ->where('user_id', $request->user()->id)\n ->with('items.product')\n ->orderByDesc('created_at')";

test('миграции: только up(), renameColumn, dropColumn и удаление таблицы', () => {
    const schema = newEloquentIndex();
    indexMigration(schema, [
        '<?php return new class extends Migration {',
        'public function up(): void {',
        "    Schema::create('users', function (Blueprint $table) {",
        "        $table->id(); $table->string('name'); $table->string('old');",
        "        $table->integer('a'); $table->integer('b');",
        '    });',
        '}',
        "public function down(): void { Schema::dropIfExists('users'); }",
        '};',
    ].join('\n'));
    assert.deepEqual([...schema.columns.get('users')!], ['id', 'name', 'old', 'a', 'b']);
    indexMigration(schema, [
        '<?php class UpdateUsers extends Migration {',
        "public function down() { Schema::table('users', function ($t) { $t->string('old'); }); }",
        'public function up(): void {',
        "    Schema::table('users', function ($t) {",
        "        $t->renameColumn('name', 'display_name');",
        "        $t->dropColumn('old'); $t->dropColumn(['a', 'b']);",
        "        // $t->dropColumn('id'); }",
        '    });',
        "    /* Schema::drop('users'); */",
        '}',
        '}',
    ].join('\n'));
    assert.deepEqual([...schema.columns.get('users')!], ['id', 'display_name']);
    indexMigration(schema, "<?php Schema::dropIfExists('users');");
    assert.equal(schema.columns.has('users'), false);
});

test('Eloquent по исходникам установленного Laravel', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'php-ide-eloquent-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    assert.equal(await loadLaravelApi(root), undefined);
    function write(name: string, code: string) {
        const file = path.join(root, 'vendor/laravel/framework/src/Illuminate', name + '.php');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, '<?php\n' + code);
    }
    write('Database/Eloquent/Model', 'class Model { public static function query() {} public function save() {} }');
    write('Database/Eloquent/Builder', [
        'class Builder {',
        '    /** Filter by column.',
        '     * @return $this',
        '     */',
        '    public function where($column, $value) {}',
        '    /** @return $this */',
        '    public function with($relations) {}',
        '    public function get() {}',
        '    protected function protectedMethod() {}',
        '}',
    ].join('\n'));
    write('Database/Concerns/BuildsQueries', 'trait BuildsQueries { public function first() {} }');
    write('Database/Query/Builder', [
        'class Builder {',
        '    /** @return $this */',
        '    public function orderByDesc($column) {}',
        '    public function where($other) {}',
        '    public function count() {}',
        '}',
    ].join('\n'));
    write('Collections/Collection', 'class Collection { public function map($cb) {} }');
    const api = await loadLaravelApi(root);
    assert.ok(api);
    const items = (code: string) => eloquentSuggestions(prefix + code, index, api) ?? [];
    const names = (code: string) => items(code).map(item => item.name);

    await t.test('статические методы, builder, Query Builder и обе формы scopes', () => {
        const statics = names('Order::');
        for (const name of ['query', 'where', 'with', 'first', 'orderByDesc', 'active', 'published']) {
            assert.ok(statics.includes(name), name);
        }
        const methods = items('Order::query()->active(3)->published()->wh');
        const where = methods.find(item => item.name === 'where');
        assert.equal(where?.summary, 'Filter by column.');
        assert.match(where!.detail, /where\(\$column, \$value\)/);
        assert.match(methods.find(item => item.name === 'active')!.detail, /active\(int \$limit\)/);
        assert.ok(!methods.some(item => item.name === 'protectedMethod'));
        assert.ok(names(fullChain + '->').includes('get'));
    });

    await t.test('first возвращает модель, get — коллекцию, count завершает цепочку', () => {
        const first = names(fullChain + '->first()?->');
        for (const f of ['cancel', 'total', 'title', 'paid', 'user_id', 'save']) assert.ok(first.includes(f), f);
        assert.ok(!first.includes('internal') && !first.includes('map'));
        assert.deepEqual(names(fullChain + '->get()->'), ['map']);
        assert.ok(names('$orders = ' + fullChain + '->get();\n$orders->').includes('map'));
        assert.deepEqual(names('Order::query()->count()->'), []);
        assert.deepEqual(names('Order::query()->unknown()->'), []);
    });

    await t.test('поля из метаданных и миграций, вложенные связи', () => {
        const columns = names("Order::query()->where('us");
        assert.ok(columns.includes('user_id') && columns.includes('created_at') && columns.includes('title'));
        assert.ok(!columns.includes('unrelated'));
        assert.deepEqual(names("Order::with('"), ['items']);
        assert.deepEqual(names("Order::where('user_id', 1)->with('items."), ['product']);
        assert.deepEqual(names("Order::with('unrelated."), []);
    });

    await t.test('обычные классы, комментарии и чужие пространства имён не получают Eloquent', () => {
        for (const value of ['\\App\\Models\\Plain::query()->', '\\Other\\Order::', '// Order::query()->', 'Order::invalid()->']) {
            assert.deepEqual(names(value), []);
        }
    });
});
