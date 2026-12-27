import zlib from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface PngCompareResult {
  identical: boolean;
  diffPixelCount: number;
  totalPixels: number;
  expectedWidth: number;
  expectedHeight: number;
  actualWidth: number;
  actualHeight: number;
  dimensionMismatch: boolean;
  diffPng: Buffer | null;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffers: readonly Uint8Array[]): number {
  let c = 0xffffffff;
  for (const buf of buffers) {
    for (let i = 0; i < buf.length; i += 1) {
      c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function makeChunk(type: string, data: Uint8Array): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32([typeBuf, data]), 0);
  return Buffer.concat([lenBuf, typeBuf, Buffer.from(data), crcBuf]);
}

export function decodePng(buffer: Buffer): DecodedPng {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Buffer[] = [];

  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw new Error(`Truncated PNG chunk "${type}"`);
    }
    const data = buffer.subarray(dataStart, dataEnd);
    offset = dataEnd + 4;

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      const compression = data[10];
      const filter = data[11];
      interlace = data[12];
      if (compression !== 0 || filter !== 0) {
        throw new Error(`Unsupported PNG compression/filter (${compression}/${filter})`);
      }
    } else if (type === 'PLTE') {
      palette = new Uint8Array(data);
    } else if (type === 'tRNS') {
      trns = new Uint8Array(data);
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (width <= 0 || height <= 0) {
    throw new Error('Missing or invalid PNG IHDR dimensions');
  }
  if (bitDepth !== 8) {
    throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
  }
  if (interlace !== 0) {
    throw new Error(`Unsupported interlaced PNG (interlace=${interlace})`);
  }

  const channelsByColorType: Record<number, number> = {
    0: 1, // grayscale
    2: 3, // RGB
    3: 1, // indexed palette
    4: 2, // grayscale + alpha
    6: 4, // RGBA
  };
  const bpp = channelsByColorType[colorType];
  if (!bpp) {
    throw new Error(`Unsupported PNG color type: ${colorType}`);
  }

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const rowBytes = width * bpp;
  const expectedLen = (rowBytes + 1) * height;
  if (inflated.length < expectedLen) {
    throw new Error(`Unexpected PNG inflated length: got ${inflated.length}, expected ${expectedLen}`);
  }

  const recon = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const srcRowStart = y * (rowBytes + 1);
    const filterType = inflated[srcRowStart];
    const dstRowStart = y * rowBytes;

    for (let x = 0; x < rowBytes; x += 1) {
      const raw = inflated[srcRowStart + 1 + x];
      const left = x >= bpp ? recon[dstRowStart + x - bpp] : 0;
      const up = y > 0 ? recon[dstRowStart - rowBytes + x] : 0;
      const upLeft = y > 0 && x >= bpp ? recon[dstRowStart - rowBytes + x - bpp] : 0;

      let val: number;
      switch (filterType) {
        case 0:
          val = raw;
          break;
        case 1:
          val = (raw + left) & 0xff;
          break;
        case 2:
          val = (raw + up) & 0xff;
          break;
        case 3:
          val = (raw + ((left + up) >>> 1)) & 0xff;
          break;
        case 4:
          val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`Unknown PNG filter type ${filterType} at row ${y}`);
      }
      recon[dstRowStart + x] = val;
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: recon };
  }

  const rgba = new Uint8Array(width * height * 4);
  const pixelCount = width * height;
  for (let i = 0; i < pixelCount; i += 1) {
    const out = i * 4;
    if (colorType === 2) {
      const src = i * 3;
      rgba[out] = recon[src];
      rgba[out + 1] = recon[src + 1];
      rgba[out + 2] = recon[src + 2];
      rgba[out + 3] = 255;
    } else if (colorType === 0) {
      const g = recon[i];
      rgba[out] = g;
      rgba[out + 1] = g;
      rgba[out + 2] = g;
      rgba[out + 3] = 255;
    } else if (colorType === 4) {
      const src = i * 2;
      const g = recon[src];
      rgba[out] = g;
      rgba[out + 1] = g;
      rgba[out + 2] = g;
      rgba[out + 3] = recon[src + 1];
    } else if (colorType === 3) {
      if (!palette) throw new Error('Indexed PNG missing PLTE chunk');
      const idx = recon[i];
      rgba[out] = palette[idx * 3] ?? 0;
      rgba[out + 1] = palette[idx * 3 + 1] ?? 0;
      rgba[out + 2] = palette[idx * 3 + 2] ?? 0;
      rgba[out + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }

  return { width, height, rgba };
}

export function encodePng(image: DecodedPng): Buffer {
  const { width, height, rgba } = image;
  if (rgba.length !== width * height * 4) {
    throw new Error(`Expected ${width * height * 4} RGBA bytes, got ${rgba.length}`);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filter
  ihdr[12] = 0; // non-interlaced

  const rowBytes = width * 4;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const dst = y * (rowBytes + 1);
    raw[dst] = 0; // filter None
    const srcStart = y * rowBytes;
    raw.set(rgba.subarray(srcStart, srcStart + rowBytes), dst + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', new Uint8Array(0)),
  ]);
}

/**
 * Zero-tolerance exact pixel comparator.
 * Fails on ANY dimension mismatch OR ANY single channel difference >= 1 in ANY pixel.
 */
export function comparePngExact(expectedBuf: Buffer, actualBuf: Buffer): PngCompareResult {
  const expected = decodePng(expectedBuf);
  if (expectedBuf.equals(actualBuf)) {
    return {
      identical: true,
      diffPixelCount: 0,
      totalPixels: expected.width * expected.height,
      expectedWidth: expected.width,
      expectedHeight: expected.height,
      actualWidth: expected.width,
      actualHeight: expected.height,
      dimensionMismatch: false,
      diffPng: null,
    };
  }

  const actual = decodePng(actualBuf);
  const dimensionMismatch =
    expected.width !== actual.width || expected.height !== actual.height;
  const outWidth = Math.max(expected.width, actual.width);
  const outHeight = Math.max(expected.height, actual.height);
  const totalPixels = outWidth * outHeight;

  const diffRgba = new Uint8Array(totalPixels * 4);
  let diffPixelCount = 0;

  for (let y = 0; y < outHeight; y += 1) {
    for (let x = 0; x < outWidth; x += 1) {
      const outIdx = (y * outWidth + x) * 4;
      const inExpected = x < expected.width && y < expected.height;
      const inActual = x < actual.width && y < actual.height;

      if (!inExpected || !inActual) {
        diffPixelCount += 1;
        diffRgba[outIdx] = 255;
        diffRgba[outIdx + 1] = 46;
        diffRgba[outIdx + 2] = 151;
        diffRgba[outIdx + 3] = 255;
        continue;
      }

      const eIdx = (y * expected.width + x) * 4;
      const aIdx = (y * actual.width + x) * 4;
      const er = expected.rgba[eIdx];
      const eg = expected.rgba[eIdx + 1];
      const eb = expected.rgba[eIdx + 2];
      const ea = expected.rgba[eIdx + 3];
      const ar = actual.rgba[aIdx];
      const ag = actual.rgba[aIdx + 1];
      const ab = actual.rgba[aIdx + 2];
      const aa = actual.rgba[aIdx + 3];

      if (er !== ar || eg !== ag || eb !== ab || ea !== aa) {
        diffPixelCount += 1;
        diffRgba[outIdx] = 255;
        diffRgba[outIdx + 1] = 46;
        diffRgba[outIdx + 2] = 151;
        diffRgba[outIdx + 3] = 255;
      } else {
        // Dim unchanged pixels over dark canvas (#0c0f14) so diffs stand out clearly
        diffRgba[outIdx] = Math.round(12 + (er - 12) * 0.25);
        diffRgba[outIdx + 1] = Math.round(15 + (eg - 15) * 0.25);
        diffRgba[outIdx + 2] = Math.round(20 + (eb - 20) * 0.25);
        diffRgba[outIdx + 3] = 255;
      }
    }
  }

  const identical = !dimensionMismatch && diffPixelCount === 0;
  return {
    identical,
    diffPixelCount,
    totalPixels,
    expectedWidth: expected.width,
    expectedHeight: expected.height,
    actualWidth: actual.width,
    actualHeight: actual.height,
    dimensionMismatch,
    diffPng: identical ? null : encodePng({ width: outWidth, height: outHeight, rgba: diffRgba }),
  };
}
