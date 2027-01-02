// Собирает расширение с зависимостями в out/extension.js, чтобы не класть node_modules в VSIX.
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const out = path.join(root, 'out');
const options = {
    absWorkingDir: root, entryPoints: ['src/extension.ts'], outfile: 'out/extension.js',
    bundle: true, platform: 'node', format: 'cjs', target: 'node20', external: ['vscode'],
    sourcemap: true, metafile: true, logLevel: 'warning',
};

/** LSP-клиент ищет этот скрипт рядом с собой, чтобы завершить зависший сервер. */
function copyRuntimeFiles() {
    const script = path.join(out, 'terminateProcess.sh');
    fs.copyFileSync(path.join(root, 'node_modules/vscode-languageclient/lib/node/terminateProcess.sh'), script);
    fs.chmodSync(script, 0o755);
}

/** Лицензии библиотек, код которых попал в сборку. */
function writeLicenses(inputs) {
    const packages = [...new Set(Object.keys(inputs)
        .map(file => file.match(/^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]).filter(Boolean))].sort();
    const text = packages.map(folder => {
        const license = fs.readdirSync(path.join(root, folder)).find(name => /^licen[cs]e/i.test(name));
        if (!license) throw new Error('Не найдена лицензия: ' + folder);
        return folder.replace(/^.*node_modules\//, '') + '\n\n' + fs.readFileSync(path.join(root, folder, license), 'utf8').trim();
    });
    fs.writeFileSync(path.join(out, 'THIRD-PARTY-LICENSES.txt'), text.join('\n\n' + '-'.repeat(80) + '\n\n') + '\n');
}

(async () => {
    fs.mkdirSync(out, { recursive: true });
    copyRuntimeFiles();
    if (process.argv.includes('--watch')) return (await esbuild.context({ ...options, logLevel: 'info' })).watch();
    writeLicenses((await esbuild.build(options)).metafile.inputs);
})().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
