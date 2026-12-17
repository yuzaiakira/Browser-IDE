import assert from "node:assert/strict";

export async function activatePreviewButton(debugPort) {
  const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((response) => response.json());
  const frame = targets.find((item) => item.type === "iframe" && item.url === "about:srcdoc");
  assert.ok(frame?.webSocketDebuggerUrl, "the isolated preview frame has its own browser execution target");
  const socket = new WebSocket(frame.webSocketDebuggerUrl);
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject, method } = pending.get(message.id);
    pending.delete(message.id);
    message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result);
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const command = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject, method });
    socket.send(JSON.stringify({ id, method, params }));
  });
  try {
    await command("Runtime.enable");
    const result = await command("Runtime.evaluate", {
      expression: "document.querySelector('button')?.click()",
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    });
    assert.ok(!result.exceptionDetails, "the isolated preview button handler runs");
  } finally {
    socket.close();
  }
}
