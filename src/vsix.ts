import { inflateRawSync } from 'node:zlib';

/** Читает один файл из ZIP. Размеры берём из центрального каталога: в заголовке записи они могут быть нулевыми. */
function readZipEntry(zip: Buffer, name: string): Buffer {
    const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
    if (end < 0) throw new Error('файл не является архивом VSIX');
    let at = zip.readUInt32LE(end + 16);
    for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
        const nameLength = zip.readUInt16LE(at + 28);
        if (zip.toString('utf8', at + 46, at + 46 + nameLength) === name) {
            const header = zip.readUInt32LE(at + 42);
            const start = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28);
            const data = zip.subarray(start, start + zip.readUInt32LE(at + 20));
            return zip.readUInt16LE(at + 10) === 0 ? data : inflateRawSync(data);
        }
        at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    }
    throw new Error('в VSIX нет ' + name);
}

/** Идентификатор и версия расширения внутри VSIX. */
export function vsixIdentity(vsix: Buffer): { id: string; version: string } {
    const manifest = JSON.parse(readZipEntry(vsix, 'extension/package.json').toString('utf8')) as
        { publisher: string; name: string; version: string };
    return { id: (manifest.publisher + '.' + manifest.name).toLowerCase(), version: manifest.version };
}
