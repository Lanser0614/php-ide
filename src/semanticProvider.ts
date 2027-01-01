import * as vscode from 'vscode';
import {
    SEMANTIC_TOKEN_TYPES,
    SemanticTokenType,
    computeSemanticTokens,
} from './semanticTokens';

const TOKEN_TYPE_INDEX = new Map<SemanticTokenType, number>(
    SEMANTIC_TOKEN_TYPES.map((type, index) => [type, index]),
);

class PhpSemanticTokensProvider implements vscode.DocumentSemanticTokensProvider {
    private readonly legend: vscode.SemanticTokensLegend;

    constructor() {
        this.legend = new vscode.SemanticTokensLegend([...SEMANTIC_TOKEN_TYPES], []);
    }

    getLegend(): vscode.SemanticTokensLegend {
        return this.legend;
    }

    provideDocumentSemanticTokens(document: vscode.TextDocument): vscode.SemanticTokens {
        const tokens = computeSemanticTokens(document.getText());
        const builder = new vscode.SemanticTokensBuilder(this.legend);
        for (const token of tokens) {
            const typeIndex = TOKEN_TYPE_INDEX.get(token.type);
            if (typeIndex === undefined) {
                continue;
            }
            builder.push(token.line, token.start, token.length, typeIndex, 0);
        }
        return builder.build();
    }
}

export function registerSemanticHighlighting(): vscode.Disposable {
    const provider = new PhpSemanticTokensProvider();
    return vscode.languages.registerDocumentSemanticTokensProvider(
        { scheme: 'file', language: 'php' },
        provider,
        provider.getLegend(),
    );
}
