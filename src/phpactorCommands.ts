import * as vscode from 'vscode';
import type { LanguageClient } from 'vscode-languageclient/node';

const EXECUTE = 'workspace/executeCommand';

/**
 * Команды VS Code глобальны, а клиент LSP регистрирует команды своего сервера сам.
 * Второй Phpactor в том же окне падал с «command already exists». Поэтому регистрируем
 * каждую команду один раз и передаём её серверу приложения, которому принадлежит файл.
 */
export class PhpactorCommands implements vscode.Disposable {
    private readonly registered = new Map<string, vscode.Disposable>();

    constructor(private readonly clientFor: (uri: vscode.Uri) => LanguageClient | undefined) {}

    /** Вызывать до client.start(). */
    attach(client: LanguageClient): void {
        const feature = client.getFeature(EXECUTE) as unknown as
            { register(data: { registerOptions: { commands?: string[] } }): void };
        feature.register = ({ registerOptions }) => {
            for (const command of registerOptions.commands ?? []) {
                if (this.registered.has(command)) continue;
                this.registered.set(command, vscode.commands.registerCommand(command, (...args) => this.execute(command, args)));
            }
        };
    }

    private async execute(command: string, args: unknown[]): Promise<unknown> {
        // Первый аргумент всех команд Phpactor — URI файла.
        const uri = typeof args[0] === 'string' ? vscode.Uri.parse(args[0]) : vscode.window.activeTextEditor?.document.uri;
        const client = uri && this.clientFor(uri);
        if (!client) throw new Error('Phpactor не запущен для этого файла');
        return client.sendRequest(EXECUTE, { command, arguments: args });
    }

    dispose(): void {
        for (const command of this.registered.values()) command.dispose();
        this.registered.clear();
    }
}
