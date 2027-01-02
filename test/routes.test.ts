import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { LaravelRoute, attachLocations, controllerMethods, parseRouteList, scanRouteFile, singular, splitCommand } from '../src/routes';

const brief = (route: LaravelRoute) => [
    `${route.methods.join('|')} ${route.uri}`, route.name, route.controller && `${route.controller}@${route.method}`, route.location && route.location.line + 1,
];
const scan = (code: string) => scanRouteFile('routes/web.php', '<?php\nuse App\\C;\n' + code);

test('scanRouteFile: действие, замыкание, invokable, строка Controller@method', () => {
    assert.deepEqual(scan(`Route::get('/', function () { return view('x'); })->name('home');
Route::post('a', [C::class, 'save'])
    ->name('a.save');
Route::any('/b', C::class);
Route::get('c', 'C@show');
// Route::get('/old', [C::class, 'old']);
$x->get('/nope', [C::class, 'nope']);`).map(brief), [
        ['GET /', 'home', undefined, 3],
        ['POST /a', 'a.save', 'App\\C@save', 4],
        ['ANY /b', undefined, 'App\\C@__invoke', 6],
        ['GET /c', undefined, 'App\\Http\\Controllers\\C@show', 7],
    ]);
});

test('scanRouteFile: вложенные группы в обоих стилях', () => {
    assert.deepEqual(scan(`Route::group(['prefix' => 'v1', 'as' => 'v1.'], function () {
    Route::controller(C::class)->prefix('orders')->group(function () {
        Route::match(['put', 'patch'], '/{id}', 'update')->name('orders.update');
    });
});
Route::middleware('auth')->get('/after', [C::class, 'after']);`).map(brief), [
        ['PUT|PATCH /v1/orders/{id}', 'v1.orders.update', 'App\\C@update', 5],
        ['GET /after', undefined, 'App\\C@after', 8],
    ]);
});

test('scanRouteFile: resource, вложенный ресурс и only/except', () => {
    assert.equal(scan("Route::resource('photos', C::class);").length, 7);
    assert.deepEqual(scan("Route::apiResource('categories.posts', C::class)->only(['show']);").map(brief),
        [['GET /categories/{category}/posts/{post}', 'categories.posts.show', 'App\\C@show', 3]]);
    assert.deepEqual(scan("Route::apiResources([\n'a' => C::class,\n'b' => C::class]);").filter(r => r.method === 'index').map(brief),
        [['GET /a', 'a.index', 'App\\C@index', 4], ['GET /b', 'b.index', 'App\\C@index', 5]]);
});

test('parseRouteList: предупреждения перед JSON, HEAD, ANY и путь замыкания', () => {
    const row = { domain: null, name: null, middleware: ['web'] };
    const routes = parseRouteList('Deprecated: [something] in x.php\n' + JSON.stringify([
        { ...row, method: 'GET|HEAD', uri: '/', action: 'Closure', path: 'routes/web.php:8' },
        { ...row, method: 'GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS', uri: 'a', action: 'App\\C', name: 'admin.' },
    ]));
    assert.deepEqual(routes.map(brief), [['GET /', undefined, undefined, 8], ['ANY /a', undefined, 'App\\C@__invoke', undefined]]);
    assert.deepEqual(parseRouteList('[]'), []);
    assert.throws(() => parseRouteList('Class "Foo" not found'), /Class "Foo" not found/);
});

test('attachLocations: два роута на один метод и префикс, добавленный снаружи файла', () => {
    const scanned = scan("Route::get('/x/{id}', [C::class, 'show']);\nRoute::get('/y', [C::class, 'show']);\nRoute::get('/ping', fn () => 1);");
    const route = (uri: string, controller?: string): LaravelRoute => ({ methods: ['GET'], uri, middleware: [], controller, method: controller && 'show' });
    const lines = attachLocations([route('/api/y', 'App\\C'), route('/api/x/{item}', 'App\\C'), route('/api/ping'), route('/z', 'App\\D')], scanned)
        .map(item => item.location?.line);
    assert.deepEqual(lines, [3, 2, 4, undefined]);
});

test('controllerMethods: только публичные нестатические методы', () => {
    assert.deepEqual(controllerMethods(`<?php
namespace App;
class C {
    public function a() { $f = function () {}; }
    private function b() {}
    public static function s() {}
    // public function c() {}
    function __invoke() {}
}`), [{ controller: 'App\\C', method: 'a', line: 3 }, { controller: 'App\\C', method: '__invoke', line: 7 }]);
});

test('splitCommand: кавычки', () => {
    assert.deepEqual(splitCommand('docker exec -T "my app" php artisan'), ['docker', 'exec', '-T', 'my app', 'php', 'artisan']);
});

test('controllerMethods: анонимный класс внутри метода не сбивает контроллер', () => {
    assert.deepEqual(controllerMethods(`<?php
namespace App;
class C {
    public function a() {
        return new class extends Resource {
            public function toArray() {}
        };
    }
    public function b() {}
}`), [{ controller: 'App\\C', method: 'a', line: 3 }, { controller: 'App\\C', method: 'b', line: 8 }]);
});

test('scanRouteFile: middleware из массива группы', () => {
    const middleware = (code: string) => scan(code).map(route => route.middleware);
    assert.deepEqual(middleware(`Route::group(['middleware' => ['auth', 'can:edit,post'], 'prefix' => 'a'], function () {
    Route::get('x', [C::class, 'x'])->middleware('own');
});
Route::middleware('web')->group(function () { Route::group(['middleware' => 'guest'], fn () => Route::get('y', [C::class, 'y'])); });`),
    [['auth', 'can:edit,post', 'own'], ['web', 'guest']]);
});

test('singular: параметры ресурсов', () => {
    const words = {
        statuses: 'status', addresses: 'address', 'user-addresses': 'user-address', photos: 'photo', categories: 'category',
        movies: 'movie', boxes: 'box', branches: 'branch', caches: 'cache', houses: 'house', courses: 'course', databases: 'database',
        people: 'person', children: 'child', analyses: 'analysis', news: 'news', series: 'series', menus: 'menu', status: 'status',
        heroes: 'hero', buses: 'bus', women: 'woman', properties: 'property', indices: 'index',
    };
    for (const [plural, expected] of Object.entries(words)) assert.equal(singular(plural), expected, plural);
    assert.equal(scan("Route::apiResource('user-addresses', C::class)->only(['show']);")[0].uri, '/user-addresses/{user_address}');
});

test('controllerMethods: атрибуты на одной строке с методом', () => {
    assert.deepEqual(controllerMethods(`<?php
namespace App;
#[Prefix('a')] class C {
    #[Get('/x')] public function one() {}
    #[Get('/y', [1, [2]])] #[Auth(new Role(['admin'])), Log] public function two() {}
    #[Post(
        '/z',
    )] function three(#[Query] int $page) {}
    #[Get('/hidden')] private function hidden() {}
}`).map(({ method, line }) => [method, line + 1]), [['one', 4], ['two', 5], ['three', 8]]);
});

test('controllerMethods: анонимный класс с implements и недописанный код', () => {
    for (const code of ['return new class implements X { public function no() {} };', '$this->', 'if ($x) {']) {
        assert.deepEqual(controllerMethods(`<?php
namespace App;
class C {
    public function a() {
        ${code}
    }
    public function b() {}
}`).map(item => [item.controller, item.method, item.line + 1]), [['App\\C', 'a', 4], ['App\\C', 'b', 7]], code);
    }
});

test('controllerMethods: кириллица и эмодзи не сдвигают строки', () => {
    assert.deepEqual(controllerMethods(`<?php
// Привет, мир 🎉🎉
namespace App;
/* 👩‍💻 */
class C {
    #[Get('/привет/🎉')] public function a() { return 'ёж 🦔'; }
    public function b() {}
}`).map(({ method, line }) => [method, line + 1]), [['a', 6], ['b', 7]]);
});

test('controllerMethods: $class, ->class и импорт Enum не считаются объявлением класса', () => {
    assert.deepEqual(controllerMethods(`<?php
namespace App;
use Lib\\Enum as BaseEnum;
class C {
    public function a($class, $enum) {
        if ($class instanceof Foo) {}
        foreach ($enum as $value) {}
        return $this->class instanceof Foo || $this?->trait instanceof Foo;
    }
    public function b() {}
}`).map(({ controller, method, line }) => [controller, method, line + 1]), [['App\\C', 'a', 5], ['App\\C', 'b', 10]]);
});
