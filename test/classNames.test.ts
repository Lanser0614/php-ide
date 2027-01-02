import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { classNamePosition, insertClass } from '../src/classNames';

const at = (code: string) => { const found = classNamePosition('<?php\n' + code); return found && `${found.kind}:${found.prefix}`; };

test('classNamePosition: где пишут имя класса', () => {
    for (const code of ['prod', 'new prod', 'function a(prod', '$a = prod', 'class A extends prod', 'class A { use prod', '[prod', 'return $x instanceof prod']) {
        assert.equal(at(code), 'reference:prod', code);
    }
    assert.equal(at('namespace App;\nuse prod'), 'import:prod');
    assert.equal(at('final class prod'), 'declaration:prod');
    for (const code of ['$prod', '$a->prod', 'A::prod', "'prod", '// prod', 'function prod', 'const prod', 'namespace prod', 'App\\prod', 'use A as prod', 'new ']) {
        assert.equal(at(code), undefined, code);
    }
});

test('insertClass: use, то же пространство имён и конфликты', () => {
    const free = () => false;
    const insert = (code: string, taken = free, kind: 'reference' | 'import' = 'reference') => insertClass(code, 'App\\Models\\Product', kind, taken);
    const text = 'use App\\Models\\Product;\n';
    assert.deepEqual(insert('<?php\n\nnamespace App\\Http;\n\nuse A\\B;\nuse A\\C;\n\nclass T { use Some; }'), { text: 'Product', use: { line: 6, text } });
    assert.deepEqual(insert('<?php\n\nnamespace App\\Http;\n\nclass T {}'), { text: 'Product', use: { line: 3, text: '\n' + text } });
    assert.deepEqual(insert('<?php\n\nclass T {}'), { text: 'Product', use: { line: 1, text: '\n' + text } });
    assert.deepEqual(insert('<?php\nnamespace App\\Models;\nclass T {}'), { text: 'Product' });
    assert.deepEqual(insert('<?php\nuse App\\Models\\Product;\n'), { text: 'Product' });
    assert.deepEqual(insert('<?php\nuse Other\\Product;\n'), { text: '\\App\\Models\\Product' });
    assert.deepEqual(insert('<?php\nnamespace App\\Http;\n', () => true), { text: '\\App\\Models\\Product' });
    assert.deepEqual(insert('<?php\nuse prod', free, 'import'), { text: 'App\\Models\\Product' });
});

test('classNamePosition: $class и анонимный класс — не объявление', () => {
    for (const code of ['$class inst', 'foreach ($enum a', '$a->class inst']) assert.notEqual(at(code)?.split(':')[0], 'declaration', code);
    for (const code of ['new class ext', 'return new readonly class impl']) assert.equal(at(code), undefined, code);
    assert.equal(at('new class extends prod'), 'reference:prod');
    assert.equal(at('new class(1) implements prod'), 'reference:prod');
    assert.equal(at('readonly class prod'), 'declaration:prod');
});

test('insertClass: $class до импортов и трейты анонимного класса', () => {
    const line = (code: string) => insertClass(code, 'App\\Models\\Product', 'reference', () => false).use?.line;
    assert.equal(line('<?php\nif ($class instanceof Foo) {}\nuse A\\B;\n'), 3);
    for (const head of ['class', 'class(1)', 'class extends Migration', 'readonly class implements X']) {
        assert.equal(line(`<?php\nuse A\\B;\n\nreturn new ${head} {\n    use Some;\n};`), 2, head);
        // Класс ещё не закрыт: его пишут прямо сейчас.
        assert.equal(line(`<?php\nuse A\\B;\n\nreturn new ${head} {\n    use Some;\n`), 2, head);
    }
});
