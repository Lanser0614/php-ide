// Скачивает Laravel Pint в bin/ перед сборкой VSIX, чтобы не хранить бинарный файл в git.
// Для обновления поменяйте версию и контрольную сумму. 1.29.3 работает на PHP 8.2; версии новее заметно больше или требуют PHP 8.3.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const VERSION = 'v1.29.3';
const SHA256 = '1d613e43c851493871fc9efa55f5a3985ff445f043ff8cb6dc65eb1bae2e9c48';
const BASE = 'https://raw.githubusercontent.com/laravel/pint/' + VERSION;
const bin = path.join(__dirname, '..', 'bin');
const phar = path.join(bin, 'pint.phar');
const hash = (data) => createHash('sha256').update(data).digest('hex');

if (!fs.existsSync(phar) || hash(fs.readFileSync(phar)) !== SHA256) {
    fs.mkdirSync(bin, { recursive: true });
    const load = (url) => execFileSync('curl', ['-fsSL', '--retry', '2', '--max-time', '120', url], { maxBuffer: 64 * 1024 * 1024 });
    const data = load(BASE + '/builds/pint');
    if (hash(data) !== SHA256) throw new Error('Контрольная сумма Pint ' + VERSION + ' не совпала: ' + hash(data));
    fs.writeFileSync(path.join(bin, 'PINT-LICENSE.md'), load(BASE + '/LICENSE.md'));
    fs.writeFileSync(phar, data);
    console.log('Pint ' + VERSION + ' скачан');
}
