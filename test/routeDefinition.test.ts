import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
    findClassOffset,
    findMethodOffset,
    offsetToPosition,
    routeActionAt,
} from '../src/routeAction';

test('routeActionAt: [Controller::class, \'method\']', () => {
    const line = `Route::get('/catalog', [CatalogController::class, 'index'])->name('catalog.index');`;
    const methodIndex = line.indexOf("'index'") + 1;
    assert.deepEqual(routeActionAt(line, methodIndex), {
        controller: 'CatalogController',
        method: 'index',
        kind: 'method',
    });
    const classIndex = line.indexOf('CatalogController') + 3;
    assert.deepEqual(routeActionAt(line, classIndex), {
        controller: 'CatalogController',
        method: 'index',
        kind: 'class',
    });
});

test('routeActionAt: \'Namespace\\Controller@method\'', () => {
    const line = `Route::get('/x', 'App\\Http\\Controllers\\CatalogController@index');`;
    const methodIndex = line.indexOf('@index') + 1;
    assert.deepEqual(routeActionAt(line, methodIndex), {
        controller: 'App\\Http\\Controllers\\CatalogController',
        method: 'index',
        kind: 'method',
    });
    const classIndex = line.indexOf('CatalogController') + 3;
    assert.deepEqual(routeActionAt(line, classIndex), {
        controller: 'App\\Http\\Controllers\\CatalogController',
        method: 'index',
        kind: 'class',
    });
});

test('routeActionAt: вне действия возвращает null', () => {
    const line = `Route::get('/plain', function () { return view('home'); });`;
    assert.equal(routeActionAt(line, 10), null);
});

test('findMethodOffset находит имя метода', () => {
    const content = `<?php
namespace App\\Http\\Controllers;
class CatalogController
{
    public function index(Request $request)
    {
        return view('catalog');
    }
}
`;
    const offset = findMethodOffset(content, 'index');
    assert.ok(offset > 0);
    assert.equal(content.slice(offset, offset + 5), 'index');
});

test('findClassOffset находит имя класса', () => {
    const content = `<?php
namespace App\\Http\\Controllers;
final class CatalogController
{
}
`;
    const offset = findClassOffset(content, 'CatalogController');
    assert.ok(offset > 0);
    assert.equal(content.slice(offset, offset + 17), 'CatalogController');
});

test('offsetToPosition считает строку и символ', () => {
    const content = 'ab\ncd\nef';
    assert.deepEqual(offsetToPosition(content, 7), { line: 2, character: 1 });
    assert.deepEqual(offsetToPosition(content, 6), { line: 2, character: 0 });
});
