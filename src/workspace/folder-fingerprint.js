export async function fingerprintBytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("This browser cannot safely compare host-file contents. Use ZIP export or a browser with Web Crypto support.");
  const view = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes
    : bytes.slice();
  const digest = new Uint8Array(await subtle.digest("SHA-256", view));
  return `sha256:${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export async function fingerprintFile(file) {
  return fingerprintBytes(new Uint8Array(await file.arrayBuffer()));
}
