export type CheckedImage = {
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';
  width: number;
  height: number;
};

/** A tiny file can claim an enormous canvas and exhaust the phone showing it. */
const MAX_SIDE = 8_000;
const MAX_PIXELS = 40_000_000;

/**
 * Works out what a file really is from its own bytes, ignoring what the sender
 * calls it. Returns null for anything that is not a picture we accept.
 */
export function checkImage(data: Buffer): CheckedImage | null {
  let image: CheckedImage | null = null;
  try {
    image = readPng(data) ?? readGif(data) ?? readWebp(data) ?? readJpeg(data);
  } catch {
    // Reading past the end: the file is cut short.
    return null;
  }
  if (!image || image.width < 1 || image.height < 1) return null;
  if (image.width > MAX_SIDE || image.height > MAX_SIDE) return null;
  return image.width * image.height > MAX_PIXELS ? null : image;
}

function ascii(data: Buffer, start: number, end: number): string {
  return data.toString('latin1', start, end);
}

function readPng(data: Buffer): CheckedImage | null {
  if (data.toString('hex', 0, 8) !== '89504e470d0a1a0a' || ascii(data, 12, 16) !== 'IHDR') return null;
  return { mime: 'image/png', width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

function readGif(data: Buffer): CheckedImage | null {
  if (!['GIF87a', 'GIF89a'].includes(ascii(data, 0, 6))) return null;
  return { mime: 'image/gif', width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
}

function readWebp(data: Buffer): CheckedImage | null {
  if (ascii(data, 0, 4) !== 'RIFF' || ascii(data, 8, 12) !== 'WEBP') return null;
  const mime = 'image/webp';
  switch (ascii(data, 12, 16)) {
    case 'VP8X':
      return { mime, width: data.readUIntLE(24, 3) + 1, height: data.readUIntLE(27, 3) + 1 };
    case 'VP8L': {
      if (data[20] !== 0x2f) return null;
      const bits = data.readUInt32LE(21);
      return { mime, width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    case 'VP8 ':
      if (data.toString('hex', 23, 26) !== '9d012a') return null;
      return { mime, width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
    default:
      return null;
  }
}

function readJpeg(data: Buffer): CheckedImage | null {
  if (data.toString('hex', 0, 3) !== 'ffd8ff') return null;
  let offset = 2;
  while (offset < data.length) {
    if (data[offset] !== 0xff) return null;
    const marker = data[offset + 1]!;
    // Padding before a marker is allowed.
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    // SOF0..SOF15 carry the size, apart from three that are not frames.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return {
        mime: 'image/jpeg',
        height: data.readUInt16BE(offset + 5),
        width: data.readUInt16BE(offset + 7),
      };
    }
    offset += 2 + data.readUInt16BE(offset + 2);
  }
  return null;
}
