import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { detectPhpClass } from '../src/classIcon';

test('detectPhpClass: class/interface/trait/enum', () => {
    assert.deepEqual(detectPhpClass('<?php class Product {}'), { kind: 'class', name: 'Product' });
    assert.deepEqual(detectPhpClass('<?php final class Product {}'), { kind: 'class', name: 'Product' });
    assert.deepEqual(detectPhpClass('<?php interface Jsonable {}'), { kind: 'interface', name: 'Jsonable' });
    assert.deepEqual(detectPhpClass('<?php trait HasSlug {}'), { kind: 'trait', name: 'HasSlug' });
    assert.deepEqual(detectPhpClass('<?php enum Status: string {}'), { kind: 'enum', name: 'Status' });
});

test('detectPhpClass: игнорирует комментарии, строки и ::class', () => {
    assert.equal(detectPhpClass('<?php // class Fake {}'), null);
    assert.equal(detectPhpClass('<?php /* class Fake {} */'), null);
    assert.equal(detectPhpClass("<?php $x = 'class Fake {}';"), null);
    assert.equal(detectPhpClass('<?php $n = Foo::class;'), null);
    assert.equal(detectPhpClass('<?php $a = new class {};'), null);
});

test('detectPhpClass: анонимный класс с extends или implements', () => {
    assert.equal(detectPhpClass('<?php return new class extends Migration {};'), null);
    assert.deepEqual(detectPhpClass('<?php $a = new class implements X {}; class Real {}'), { kind: 'class', name: 'Real' });
});
