/**
 * tools/serve-preview.js —— 零依赖静态服务器，只为让 preview/ 能以 ES module 打开。
 * （浏览器不允许 file:// 下 import 模块，所以必须有 http。）
 *
 * 跑法：node web3d/tools/serve-preview.js [端口]
 *      默认 http://127.0.0.1:8099/preview/
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.join(import.meta.dirname, '..')); // web3d/
const PORT = Number(process.argv[2] || 8099);
const HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.glb': 'model/gltf-binary',
};

const server = http.createServer((req, res) => {
  try {
    const raw = decodeURIComponent((req.url || '/').split('?')[0]);
    let rel = raw === '/' ? '/preview/' : raw;
    const target = path.resolve(path.join(ROOT, rel));
    // 目录穿越防线：必须落在 web3d/ 之内
    if (!target.startsWith(ROOT + path.sep) && target !== ROOT) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('403 越界');
      return;
    }
    let file = target;
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`404 ${rel}`);
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('500 ' + e.message);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[preview] http://${HOST}:${PORT}/preview/  （根目录：${ROOT}）`);
  console.log('Ctrl+C 结束。此服务只读本地文件，不接服务端、不写任何东西。');
});
