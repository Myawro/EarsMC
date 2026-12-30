// Minimal synchronous zlib/DEFLATE decoder (RFC 1950/1951).
// Kept dependency-free on purpose: content scripts must decode skins without
// going through <canvas>, which premultiplies alpha and may be randomised by
// anti-fingerprinting, either of which destroys the data Ears hides in pixels.

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Huffman {
  counts: Uint16Array;
  symbols: Uint16Array;
}

function buildHuffman(lengths: ArrayLike<number>, offset: number, n: number): Huffman {
  const counts = new Uint16Array(16);
  for (let i = 0; i < n; i++) counts[lengths[offset + i]]++;
  counts[0] = 0;
  const offs = new Uint16Array(16);
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
  const symbols = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const len = lengths[offset + i];
    if (len !== 0) symbols[offs[len]++] = i;
  }
  return { counts, symbols };
}

let fixedLit: Huffman | undefined;
let fixedDist: Huffman | undefined;

export function inflateRaw(input: Uint8Array, start = 0): Uint8Array {
  let pos = start;
  let bitBuf = 0;
  let bitCnt = 0;
  let out = new Uint8Array(Math.max(1024, input.length * 4));
  let outPos = 0;

  const bits = (n: number): number => {
    while (bitCnt < n) {
      if (pos >= input.length) throw new Error('inflate: unexpected end of data');
      bitBuf |= input[pos++] << bitCnt;
      bitCnt += 8;
    }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return v;
  };

  const decode = (h: Huffman): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const count = h.counts[len];
      if (code - count < first) return h.symbols[index + (code - first)];
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error('inflate: invalid Huffman code');
  };

  const ensure = (n: number): void => {
    if (outPos + n <= out.length) return;
    let size = out.length * 2;
    while (size < outPos + n) size *= 2;
    const grown = new Uint8Array(size);
    grown.set(out.subarray(0, outPos));
    out = grown;
  };

  let last = 0;
  do {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0;
      bitCnt = 0;
      if (pos + 4 > input.length) throw new Error('inflate: truncated stored block');
      const len = input[pos] | (input[pos + 1] << 8);
      const nlen = input[pos + 2] | (input[pos + 3] << 8);
      pos += 4;
      if ((len ^ 0xffff) !== nlen) throw new Error('inflate: corrupt stored block');
      if (pos + len > input.length) throw new Error('inflate: truncated stored block');
      ensure(len);
      out.set(input.subarray(pos, pos + len), outPos);
      outPos += len;
      pos += len;
    } else if (type === 1 || type === 2) {
      let lit: Huffman;
      let dist: Huffman;
      if (type === 1) {
        if (!fixedLit || !fixedDist) {
          const l = new Uint8Array(288 + 30);
          l.fill(8, 0, 144);
          l.fill(9, 144, 256);
          l.fill(7, 256, 280);
          l.fill(8, 280, 288);
          l.fill(5, 288, 318);
          fixedLit = buildHuffman(l, 0, 288);
          fixedDist = buildHuffman(l, 288, 30);
        }
        lit = fixedLit;
        dist = fixedDist;
      } else {
        const hlit = bits(5) + 257;
        const hdist = bits(5) + 1;
        const hclen = bits(4) + 4;
        if (hlit > 286 || hdist > 30) throw new Error('inflate: bad counts');
        const cl = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) cl[CODE_LENGTH_ORDER[i]] = bits(3);
        const clh = buildHuffman(cl, 0, 19);
        const lengths = new Uint8Array(hlit + hdist);
        let i = 0;
        while (i < hlit + hdist) {
          const sym = decode(clh);
          if (sym < 16) {
            lengths[i++] = sym;
          } else {
            let prev = 0;
            let rep: number;
            if (sym === 16) {
              if (i === 0) throw new Error('inflate: repeat without previous length');
              prev = lengths[i - 1];
              rep = 3 + bits(2);
            } else if (sym === 17) {
              rep = 3 + bits(3);
            } else {
              rep = 11 + bits(7);
            }
            if (i + rep > hlit + hdist) throw new Error('inflate: too many lengths');
            while (rep--) lengths[i++] = prev;
          }
        }
        lit = buildHuffman(lengths, 0, hlit);
        dist = buildHuffman(lengths, hlit, hdist);
      }
      for (;;) {
        const sym = decode(lit);
        if (sym < 256) {
          ensure(1);
          out[outPos++] = sym;
        } else if (sym === 256) {
          break;
        } else {
          const li = sym - 257;
          if (li >= 29) throw new Error('inflate: bad length symbol');
          const len = LENGTH_BASE[li] + bits(LENGTH_EXTRA[li]);
          const di = decode(dist);
          if (di >= 30) throw new Error('inflate: bad distance symbol');
          const d = DIST_BASE[di] + bits(DIST_EXTRA[di]);
          if (d > outPos) throw new Error('inflate: distance too far back');
          ensure(len);
          for (let k = 0; k < len; k++, outPos++) out[outPos] = out[outPos - d];
        }
      }
    } else {
      throw new Error('inflate: invalid block type');
    }
  } while (!last);

  return out.slice(0, outPos);
}

/** Decode a zlib stream (2-byte header, raw deflate, Adler-32 trailer which is not verified). */
export function inflate(input: Uint8Array): Uint8Array {
  if (input.length < 2) throw new Error('inflate: too short');
  const cmf = input[0];
  const flg = input[1];
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) | flg) % 31 !== 0) throw new Error('inflate: not a zlib stream');
  if (flg & 0x20) throw new Error('inflate: preset dictionaries are not supported');
  return inflateRaw(input, 2);
}
