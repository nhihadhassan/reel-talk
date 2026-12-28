import { ImportFileError, type ImportFile } from './types';

const MAX_FILE = 60 * 1024 * 1024;
const MAX_TOTAL = 150 * 1024 * 1024;

/**
 * Reads the wanted files from a zip, in the browser, so nobody has to unpack
 * one on a phone and nothing else in the archive leaves the device.
 */
export async function unzip(archive: Blob, wanted: (path: string) => boolean): Promise<ImportFile[]> {
  const notAZip = new ImportFileError('That zip could not be read. Download it again, or unzip it and choose the files inside.');
  if (archive.size > MAX_TOTAL) throw new ImportFileError('That zip is too large to read here.');
  const view = new DataView(await archive.arrayBuffer());

  // The directory's address is at the end, before a comment of up to 64 KB.
  let end = view.byteLength - 22;
  const stop = Math.max(0, end - 0xffff);
  while (end >= stop && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < stop || end < 0) throw notAZip;

  const files: ImportFile[] = [];
  let total = 0;
  try {
    let at = view.getUint32(end + 16, true);
    for (let left = view.getUint16(end + 10, true); left > 0; left -= 1) {
      if (view.getUint32(at, true) !== 0x02014b50) throw notAZip;
      const flags = view.getUint16(at + 8, true);
      const method = view.getUint16(at + 10, true);
      const packed = view.getUint32(at + 20, true);
      const nameLength = view.getUint16(at + 28, true);
      const path = new TextDecoder().decode(new Uint8Array(view.buffer, at + 46, nameLength));
      const local = view.getUint32(at + 42, true);
      at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
      if (!wanted(path)) continue;
      if (flags & 1) {
        throw new ImportFileError(
          'That zip is locked with a password. TV Time sent it in a second email. Unzip it on a computer with that password, then choose the files inside.',
        );
      }
      if (method !== 0 && method !== 8) throw notAZip;
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const body = new Blob([new Uint8Array(view.buffer, start, packed)]).stream();
      const reader = (method ? body.pipeThrough(new DecompressionStream('deflate-raw')) : body).getReader();
      const decoder = new TextDecoder();
      let text = '';
      let size = 0;
      // Counted as it unpacks: the size a zip claims is not to be trusted.
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        total += value.byteLength;
        if (size > MAX_FILE || total > MAX_TOTAL) {
          await reader.cancel();
          throw new ImportFileError('That zip is too large to read here.');
        }
        text += decoder.decode(value, { stream: true });
      }
      files.push({ name: path, text: text + decoder.decode() });
    }
  } catch (error) {
    throw error instanceof ImportFileError ? error : notAZip;
  }
  return files;
}
