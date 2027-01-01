import * as fs from 'node:fs';
import * as path from 'node:path';
import type { PhpClassKind } from './classIcon';

export const ICON_THEME_ID = 'php-ide-icons';
/** Ключ — «папка/файл» в нижнем регистре: так VS Code различает одноимённые файлы. */
export type PhpIcons = Record<string, PhpClassKind>;

interface IconDefinition { iconPath?: string; [key: string]: unknown }
interface IconAssociations { fileNames?: Record<string, string>; [key: string]: unknown }
export interface IconTheme extends IconAssociations {
    iconDefinitions: Record<string, IconDefinition>;
    fonts?: { src?: { path: string }[]; [key: string]: unknown }[];
    light?: IconAssociations;
    highContrast?: IconAssociations;
}

const KINDS: PhpClassKind[] = ['class', 'interface', 'trait', 'enum'];
const definition = (kind: PhpClassKind) => `_php_ide_${kind}`;

export function iconKey(fsPath: string): string {
    return `${path.basename(path.dirname(fsPath))}/${path.basename(fsPath)}`.toLowerCase();
}

/** Запасная база на случай, если Atom Material Icons не установлен. */
function fallbackTheme(iconsDir: string, themeDir: string): IconTheme {
    const icon = (name: string) => ({ iconPath: relative(themeDir, path.join(iconsDir, name + '.svg')) });
    return {
        iconDefinitions: { _file: icon('file'), _folder: icon('folder'), _folder_open: icon('folder-open') },
        file: '_file',
        folder: '_folder',
        folderExpanded: '_folder_open',
    };
}

function relative(from: string, to: string): string {
    const result = path.relative(from, to);
    if (path.isAbsolute(result)) {
        throw new Error('Иконки лежат на другом диске: ' + to);
    }
    return './' + result.split(path.sep).join('/');
}

/** Читает чужую тему и пересчитывает пути к её иконкам и шрифтам относительно нашей темы. */
function loadBase(baseFile: string, themeDir: string): IconTheme {
    const theme = JSON.parse(fs.readFileSync(baseFile, 'utf8').replace(/^\uFEFF/, '')) as IconTheme;
    const rebase = (file: string) => relative(themeDir, path.resolve(path.dirname(baseFile), file));
    for (const item of Object.values(theme.iconDefinitions)) {
        if (item.iconPath) {
            item.iconPath = rebase(item.iconPath);
        }
    }
    for (const source of theme.fonts?.flatMap((font) => font.src ?? []) ?? []) {
        source.path = rebase(source.path);
    }
    return theme;
}

export function buildIconTheme(themeFile: string, iconsDir: string, icons: PhpIcons, baseFile?: string): IconTheme {
    const themeDir = path.dirname(themeFile);
    const theme = baseFile ? loadBase(baseFile, themeDir) : fallbackTheme(iconsDir, themeDir);
    for (const kind of KINDS) {
        theme.iconDefinitions[definition(kind)] = { iconPath: relative(themeDir, path.join(iconsDir, `php-${kind}.svg`)) };
    }
    const names = Object.fromEntries(Object.entries(icons).map(([key, kind]) => [key, definition(kind)]));
    // Секции light/highContrast перекрывают основную, поэтому дополняем и их.
    for (const section of [theme, theme.light, theme.highContrast]) {
        if (section) {
            section.fileNames = { ...section.fileNames, ...names };
        }
    }
    return theme;
}

/** Пишет тему, только если она изменилась: каждая запись заставляет VS Code перечитать иконки. */
export function writeIconTheme(themeFile: string, theme: IconTheme): boolean {
    const text = JSON.stringify(theme);
    if (fs.existsSync(themeFile) && fs.readFileSync(themeFile, 'utf8') === text) {
        return false;
    }
    fs.writeFileSync(themeFile, text);
    return true;
}

// Сборка: VS Code требует, чтобы файл темы существовал до первого запуска расширения.
if (require.main === module) {
    const root = path.resolve(__dirname, '../..');
    const file = path.join(root, 'out', 'php-ide-icon-theme.json');
    writeIconTheme(file, buildIconTheme(file, path.join(root, 'icons'), {}));
}
