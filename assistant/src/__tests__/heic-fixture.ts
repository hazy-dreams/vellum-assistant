/**
 * Image fixtures. The fake header exercises the conversion-failure fallback:
 * the ftyp sniff accepts it, the encoder rejects it.
 */

const PNG_1PX_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/**
 * A syntactically valid HEIF ftyp header followed by nothing decodable.
 * Sniffs as HEIF but fails conversion on every platform.
 */
export function fakeHeifHeaderBytes(brand = "heic"): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt32BE(24, 0);
  buf.write("ftyp", 4, "ascii");
  buf.write(brand, 8, "ascii");
  return buf;
}

export const PNG_1PX_BYTES = Buffer.from(PNG_1PX_BASE64, "base64");
