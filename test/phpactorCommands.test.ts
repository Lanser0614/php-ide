import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import type { LanguageClient } from 'vscode-languageclient/node';
import { withVscode } from './withVscode';

test('Команды двух Phpactor регистрируются один раз и уходят серверу своего приложения', async () => {
    const commands = new Map<string, (...args: unknown[]) => Promise<unknown>>();
    const { PhpactorCommands } = withVscode({
        Uri: { parse: (text: string) => text },
        window: { activeTextEditor: { document: { uri: 'file:///two/Active.php' } } },
        commands: {
            registerCommand(id: string, handler: (...args: unknown[]) => Promise<unknown>) {
                if (commands.has(id)) throw new Error(`command '${id}' already exists`);
                commands.set(id, handler);
                return { dispose: () => commands.delete(id) };
            },
        },
    }, () => require('../src/phpactorCommands') as typeof import('../src/phpactorCommands'));

    const sent: unknown[] = [];
    const create = (name: string) => {
        const feature = { register(_: unknown) { assert.fail('Стандартная регистрация приводит к конфликту'); } };
        return {
            getFeature: () => feature,
            start: () => feature.register({ registerOptions: { commands: ['name_import', 'transform'] } }),
            sendRequest: async (method: string, params: unknown) => { sent.push([name, method, params]); return name; },
        };
    };
    const clients: Record<string, ReturnType<typeof create>> = { one: create('one'), two: create('two') };
    const shared = new PhpactorCommands(uri => clients[String(uri).split('/')[3]] as unknown as LanguageClient);
    for (const client of Object.values(clients)) {
        shared.attach(client as unknown as LanguageClient);
        client.start();
    }
    clients.one.start(); // перезапуск сервера
    assert.deepEqual([...commands.keys()], ['name_import', 'transform']);

    assert.equal(await commands.get('name_import')!('file:///two/A.php', 5), 'two');
    assert.equal(await commands.get('transform')!('file:///one/A.php'), 'one');
    assert.equal(await commands.get('transform')!(), 'two');
    assert.deepEqual(sent[0], ['two', 'workspace/executeCommand', { command: 'name_import', arguments: ['file:///two/A.php', 5] }]);
    await assert.rejects(commands.get('transform')!('file:///other/A.php'), /Phpactor не запущен/);
    shared.dispose();
    assert.equal(commands.size, 0);
});
