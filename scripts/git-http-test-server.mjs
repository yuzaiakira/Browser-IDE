import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import path from "node:path";

const execFileAsync = promisify(execFile);

/** Local Git smart-HTTP fixture backed by the host's real git-http-backend CGI. */
export async function startGitHttpTestServer(projectRoot, { requireAuth = false, corsOrigin = "" } = {}) {
  const backend = path.join((await execFileAsync("git", ["--exec-path"], { encoding: "utf8" })).stdout.trim(), "git-http-backend");
  const server = createServer(async (request, response) => {
    const corsHeaders = corsOrigin ? {
      "access-control-allow-origin": corsOrigin,
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "authorization, content-type, git-protocol, x-git-upload-pack, x-git-receive-pack",
      "access-control-expose-headers": "content-type, git-protocol",
      "access-control-max-age": "600"
    } : {};
    if (request.method === "OPTIONS") {
      response.writeHead(204, corsHeaders);
      response.end();
      return;
    }
    const authorization = request.headers.authorization || "";
    if (requireAuth && authorization !== `Basic ${Buffer.from("test-user:ephemeral-secret").toString("base64")}` && authorization !== `Basic ${Buffer.from("peer:peer-token").toString("base64")}`) {
      response.writeHead(401, { ...corsHeaders, "www-authenticate": "Basic realm=\"local git test\"" });
      response.end("Authentication required");
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(request.url, "http://127.0.0.1");
    const child = spawn(backend, [], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: projectRoot,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers["content-type"] || "",
        CONTENT_LENGTH: String(body.length),
        REMOTE_USER: authorization ? "authenticated" : "",
        REMOTE_ADDR: "127.0.0.1",
        REQUEST_URI: request.url,
        SCRIPT_NAME: "",
        SERVER_PROTOCOL: "HTTP/1.1",
        SERVER_NAME: "127.0.0.1",
        SERVER_PORT: String(server.address()?.port || 0),
        HTTP_HOST: request.headers.host || "127.0.0.1",
        HTTP_USER_AGENT: request.headers["user-agent"] || "browser-ide-test"
      },
      stdio: ["pipe", "pipe", "pipe"]
    });
    const output = [];
    let errors = "";
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => { errors += chunk.toString(); });
    child.on("error", () => { if (!response.headersSent) { response.writeHead(500, corsHeaders); response.end("Git backend unavailable"); } });
    child.on("close", (code) => {
      if (response.headersSent) return;
      const data = Buffer.concat(output);
      const delimiter = data.indexOf("\r\n\r\n");
      if (delimiter < 0) {
        response.writeHead(500, corsHeaders);
        response.end(errors || `Invalid CGI response (${code})`);
        return;
      }
      const headerText = data.subarray(0, delimiter).toString("latin1");
      const headers = { ...corsHeaders };
      let status = 200;
      for (const line of headerText.split("\r\n")) {
        const colon = line.indexOf(":");
        if (colon < 0) continue;
        const name = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        if (name === "status") status = Number(value.match(/^\d+/)?.[0]) || 200;
        else headers[name] = value;
      }
      response.writeHead(status, headers);
      response.end(data.subarray(delimiter + 4));
    });
    child.stdin.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}
