/**
 * 이 저장소를 GitHub Pages처럼 내주는 작은 서버(시험용). 모든 응답에 Access-Control-Allow-Origin: *를 붙이고
 * ?v= 같은 물음표 뒤는 무시한다.
 *
 * 쓰는 법: node tools/serve.mjs [--port 8792]
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { REPO_ROOT, parseArgs } from './lib.mjs';

const args = parseArgs();
const port = Number(args.port) || 8792;
const TYPES = {
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  if (!rel || rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(REPO_ROOT, rel);
  const head = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=600' };
  if (!file.startsWith(REPO_ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile() || rel.split('/').includes('node_modules')) {
    res.writeHead(404, head).end('not found');
    return;
  }
  res.writeHead(200, { ...head, 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`http://localhost:${port}/client/demo.html`));
