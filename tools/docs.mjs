// Serves docs/ on loopback so the Runic documentation can be read in a browser.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../docs/", import.meta.url));
const port = Number(process.env.PORT ?? 8788);
const types = { ".html": "text/html; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml" };

async function load(path) {
  let file = join(root, path);
  if (!file.startsWith(root)) return undefined;
  if ((await stat(file)).isDirectory()) file = join(file, "index.html");
  return { body: await readFile(file), type: types[extname(file)] ?? "application/octet-stream" };
}

createServer(async (request, response) => {
  const path = normalize(decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname));
  const found = await load(path).catch(() => undefined);
  if (!found) {
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
    return;
  }
  response.writeHead(200, { "content-type": found.type });
  response.end(found.body);
}).listen(port, "127.0.0.1", () => console.log(`docs: http://127.0.0.1:${port}/`));
