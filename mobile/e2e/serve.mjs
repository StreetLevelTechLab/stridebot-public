// Tiny static server with SPA fallback for the exported web bundle —
// deep-link paths (/app/portfolio) must serve index.html so the
// app's Linking initial-URL routing sees them. Usage:
//   node e2e/serve.mjs <dist-dir> <port>
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const root = process.argv[2] || "dist-web";
const port = Number(process.argv[3] || 4173);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const server = createServer(async (req, res) => {
  try {
    const urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    let filePath = join(root, normalize(urlPath).replace(/^(\.\.[/\\])+/, ""));
    try {
      const body = await readFile(filePath);
      res.writeHead(200, { "Content-Type": MIME[extname(filePath)] || "application/octet-stream" });
      res.end(body);
    } catch {
      // SPA fallback for extensionless routes (deep links).
      if (!extname(urlPath)) {
        filePath = join(root, "index.html");
        const body = await readFile(filePath);
        res.writeHead(200, { "Content-Type": MIME[".html"] });
        res.end(body);
      } else {
        res.writeHead(404).end();
      }
    }
  } catch {
    res.writeHead(500).end();
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`[serve] ${root} on http://127.0.0.1:${port}`);
});
