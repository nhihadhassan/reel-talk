import { describe, expect, it } from 'vitest';

import { checkImage } from './image-check';

function png(width: number, height: number): Buffer {
  const data = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(data);
  data.write('IHDR', 12, 'latin1');
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
}

function webp(kind: string, fill: (data: Buffer) => void): Buffer {
  const data = Buffer.alloc(40);
  data.write('RIFF', 0, 'latin1');
  data.write(`WEBP${kind}`, 8, 'latin1');
  fill(data);
  return data;
}

const gif = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0x40, 0x01, 0xf0, 0x00])]);
const jpeg = Buffer.from('ffd8ffe000040000ffc0001108012c019003', 'hex');

describe('checkImage', () => {
  it('reads the type and size from the file itself', () => {
    expect(checkImage(png(640, 480))).toEqual({ mime: 'image/png', width: 640, height: 480 });
    expect(checkImage(gif)).toEqual({ mime: 'image/gif', width: 320, height: 240 });
    expect(checkImage(jpeg)).toEqual({ mime: 'image/jpeg', width: 400, height: 300 });
  });

  it('reads all three kinds of WebP', () => {
    const size = { mime: 'image/webp', width: 200, height: 100 };
    expect(checkImage(webp('VP8X', (d) => { d.writeUIntLE(199, 24, 3); d.writeUIntLE(99, 27, 3); }))).toEqual(size);
    expect(checkImage(webp('VP8L', (d) => { d[20] = 0x2f; d.writeUInt32LE(199 | (99 << 14), 21); }))).toEqual(size);
    expect(checkImage(webp('VP8 ', (d) => {
      Buffer.from('9d012a', 'hex').copy(d, 23);
      d.writeUInt16LE(200, 26);
      d.writeUInt16LE(100, 28);
    }))).toEqual(size);
  });

  it('refuses files that only claim to be pictures', () => {
    expect(checkImage(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
    expect(checkImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(checkImage(Buffer.from('MZ executable'))).toBeNull();
    expect(checkImage(Buffer.alloc(0))).toBeNull();
    expect(checkImage(jpeg.subarray(0, 11))).toBeNull();
  });

  it('refuses empty and enormous canvases', () => {
    expect(checkImage(png(0, 10))).toBeNull();
    expect(checkImage(png(60_000, 10))).toBeNull();
    expect(checkImage(png(7_900, 7_900))).toBeNull();
  });
});
