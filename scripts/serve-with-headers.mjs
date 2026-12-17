// Serves a built app (dist) with the live site's security header on every file, so browser tests see what phones see.
// Usage: node scripts/serve-with-headers.mjs <dist> <port> "<Content-Security-Policy value>"
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'
const [root, port, csp] = process.argv.slice(2)
const types = { '.js':'text/javascript', '.mjs':'text/javascript', '.html':'text/html', '.css':'text/css', '.json':'application/json', '.webmanifest':'application/manifest+json', '.svg':'image/svg+xml', '.png':'image/png', '.gz':'application/gzip', '.wasm':'application/wasm' }
http.createServer((q, r) => {
  let f = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname))
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(root, 'index.html')
  r.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'application/octet-stream', 'content-security-policy': csp })
  fs.createReadStream(f).pipe(r)
}).listen(+port)
