import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { computeSemanticTokens, SemanticTokenType } from '../src/semanticTokens';

const php = String.raw`<?php

declare(strict_types=1);

namespace App\Services;

use App\Models\User;

final class ProductService
{
    private const STATUS_ACTIVE = 'active';

    public string $name;

    public function __construct(private User $owner)
    {
    }

    public function handle(\App\Models\Product $product, int $limit): ?User
    {
        // class Fake in comment should be ignored
        $name = 'class StringFake $notAVariable';
        $product->save();
        $product->getName();
        User::find(1);
        self::STATUS_ACTIVE;
        $this->name = $name;

        return $this->owner;
    }
}
`;

const tokens = computeSemanticTokens(php);

function hasTokenOnLine(
    lineContains: string,
    token: string,
    type: SemanticTokenType,
    occurrenceInLine = 0,
): boolean {
    const lines = php.split('\n');
    const lineIndex = lines.findIndex((line) => line.includes(lineContains));
    assert.notEqual(lineIndex, -1, `строка не найдена: ${lineContains}`);
    const line = lines[lineIndex];
    let position = -1;
    for (let i = 0; i <= occurrenceInLine; i++) {
        position = line.indexOf(token, position + 1);
        assert.notEqual(position, -1, `токен ${token} не найден в строке: ${lineContains}`);
    }
    return tokens.some(
        (t) => t.line === lineIndex && t.start === position && t.length === token.length && t.type === type,
    );
}

test('semantic: namespace и use размечаются по сегментам', () => {
    assert.ok(hasTokenOnLine('namespace App\\Services;', 'App', 'namespace'));
    assert.ok(hasTokenOnLine('namespace App\\Services;', 'Services', 'namespace'));

    assert.ok(hasTokenOnLine('use App\\Models\\User;', 'App', 'namespace'));
    assert.ok(hasTokenOnLine('use App\\Models\\User;', 'Models', 'namespace'));
    assert.ok(hasTokenOnLine('use App\\Models\\User;', 'User', 'class'));
});

test('semantic: объявления класса, константы, свойства, метода', () => {
    assert.ok(hasTokenOnLine('final class ProductService', 'ProductService', 'class'));
    assert.ok(hasTokenOnLine('private const STATUS_ACTIVE', 'STATUS_ACTIVE', 'constant'));
    assert.ok(hasTokenOnLine('public string $name;', '$name', 'property'));
    assert.ok(hasTokenOnLine('public function __construct', '__construct', 'method'));
    assert.ok(hasTokenOnLine('public function __construct', 'User', 'class'));
    assert.ok(hasTokenOnLine('public function __construct', '$owner', 'property'));
});

test('semantic: сигнатура метода — классы, параметры и возвращаемый тип', () => {
    const line = 'public function handle(\\App\\Models\\Product $product, int $limit): ?User';
    assert.ok(hasTokenOnLine(line, 'handle', 'method'));
    assert.ok(hasTokenOnLine(line, 'App', 'namespace'));
    assert.ok(hasTokenOnLine(line, 'Models', 'namespace'));
    assert.ok(hasTokenOnLine(line, 'Product', 'class'));
    assert.ok(hasTokenOnLine(line, '$product', 'parameter'));
    assert.ok(hasTokenOnLine(line, '$limit', 'parameter'));
    assert.ok(hasTokenOnLine(line, 'User', 'class'));
});

test('semantic: вызовы методов, свойства и статический доступ', () => {
    assert.ok(hasTokenOnLine('$product->save();', 'save', 'method'));
    assert.ok(hasTokenOnLine('$product->save();', '$product', 'variable'));
    assert.ok(hasTokenOnLine('$product->getName();', 'getName', 'method'));
    assert.ok(hasTokenOnLine('User::find(1);', 'User', 'class'));
    assert.ok(hasTokenOnLine('User::find(1);', 'find', 'method'));
    assert.ok(hasTokenOnLine('self::STATUS_ACTIVE;', 'STATUS_ACTIVE', 'constant'));
    assert.ok(hasTokenOnLine('$this->name = $name;', 'name', 'property'));
    assert.ok(hasTokenOnLine('$this->name = $name;', '$this', 'variable'));
    assert.ok(hasTokenOnLine('return $this->owner;', 'owner', 'property'));
});

test('semantic: строки и комментарии не размечаются', () => {
    const lines = php.split('\n');
    const commentLine = lines.findIndex((line) => line.includes('class Fake in comment'));
    assert.equal(tokens.some((t) => t.line === commentLine), false);

    const stringLine = lines.findIndex((line) => line.includes('StringFake'));
    const lineTokens = tokens.filter((t) => t.line === stringLine);
    assert.equal(lineTokens.length, 1);
    assert.equal(lineTokens[0].type, 'variable');
    assert.equal(lines[stringLine].slice(lineTokens[0].start, lineTokens[0].start + lineTokens[0].length), '$name');
});

test('semantic: heredoc и HTML вне PHP не размечаются', () => {
    const mixed = String.raw`<div class="HtmlFake"><?php
$text = <<<EOT
class HeredocFake $nope
EOT;
$x = 1;
?></div>`;
    const result = computeSemanticTokens(mixed);
    const lineOf = (text: string) => mixed.slice(0, mixed.indexOf(text)).split('\n').length - 1;
    assert.equal(result.some((t) => t.line === lineOf('HeredocFake')), false);
    assert.equal(result.some((t) => t.line === lineOf('HtmlFake')), false);
    assert.ok(result.some((t) => t.line === lineOf('$x = 1;') && t.type === 'variable'));
    assert.ok(result.some((t) => t.line === lineOf('$text = <<<EOT') && t.type === 'variable'));
});

test('semantic: токены отсортированы и не пересекаются', () => {
    for (let i = 0; i < tokens.length; i++) {
        assert.ok(tokens[i].length > 0);
        if (i > 0) {
            const prev = tokens[i - 1];
            const cur = tokens[i];
            assert.ok(
                prev.line < cur.line || (prev.line === cur.line && prev.start + prev.length <= cur.start),
                `пересечение токенов на строке ${cur.line}`,
            );
        }
    }
});

test('semantic: закрывающий тег в строках, блоке комментария и heredoc не завершает PHP', () => {
    const code = [
        '<?php', '$a = "?>";', "$b = '?>';", '/* ?> */', '$text = <<<END', '?>', 'END;',
        'class Visible {}', '// ?> class Outside {}', '<?php class Again {}',
    ].join('\n');
    const names = computeSemanticTokens(code).filter(t => t.type === 'class')
        .map(t => code.split('\n')[t.line].slice(t.start, t.start + t.length));
    assert.deepEqual(names, ['Visible', 'Again']);
});

test('semantic: анонимный класс и типизированная константа', () => {
    const code = '<?php return new class extends Migration { const string NAME = 1; public function up() {} };';
    const types = Object.fromEntries(computeSemanticTokens(code).map(({ start, length, type }) => [code.slice(start, start + length), type]));
    assert.deepEqual(types, { Migration: 'class', NAME: 'constant', up: 'method' });
});

test('semantic: слова после $class и $enum не подсвечиваются как имена классов', () => {
    const code = '<?php if ($class instanceof Foo) {} foreach ($enum as $value) {} $this->trait instanceof Foo;';
    const types = computeSemanticTokens(code).map(({ start, length, type }) => [code.slice(start, start + length), type]);
    assert.deepEqual(types, [['$class', 'variable'], ['Foo', 'class'], ['$enum', 'variable'], ['$value', 'variable'],
        ['$this', 'variable'], ['trait', 'property'], ['Foo', 'class']]);
});
