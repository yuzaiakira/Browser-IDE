export function isBinaryContent(content) {
  return content instanceof Uint8Array || content instanceof ArrayBuffer;
}

export function cloneContent(content) {
  if (content instanceof Uint8Array) return content.slice();
  if (content instanceof ArrayBuffer) return content.slice(0);
  return content;
}

export function contentEquals(left, right) {
  if (left === right) return true;
  if (!isBinaryContent(left) || !isBinaryContent(right)) return false;
  const a = left instanceof Uint8Array ? left : new Uint8Array(left);
  const b = right instanceof Uint8Array ? right : new Uint8Array(right);
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

export function byteLength(content) {
  if (content instanceof Uint8Array) return content.byteLength;
  if (content instanceof ArrayBuffer) return content.byteLength;
  return new TextEncoder().encode(String(content ?? "")).byteLength;
}

export function toBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export function fromBase64(encoded) {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
