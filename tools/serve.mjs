// 手元でプレイヤーを動かす。usage: node tools/serve.mjs [port]
import http from 'node:http';
import {createReadStream, statSync} from 'node:fs';
import {extname, normalize} from 'node:path';
import {handleApi} from '../worker/api.js';

const root = new URL('../', import.meta.url).pathname;
const types = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.wasm': 'application/wasm',
    '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png'
};
const port = +(process.argv[2] ?? 8620);
const find = path => {
    if (path.endsWith('/')) path += 'index.html';
    // Same layout as the published site: web/ at the root, next to dist/ and assets/.
    const at = root + (/^\/(dist|assets|corpus|web)\//.test(path) ? '' : 'web') + path;
    return statSync(at, {throwIfNoEntry: false})?.isFile() ? at : null;
};

http.createServer(async (request, response) => {
    try {
        const url = new URL(request.url, `http://127.0.0.1:${port}`);
        if (url.pathname.startsWith('/api/')) {
            const answer = await handleApi(new Request(url, {method: request.method}));
            response.writeHead(answer.status, Object.fromEntries(answer.headers));
            return response.end(Buffer.from(await answer.arrayBuffer()));
        }
        const file = find(normalize(decodeURIComponent(url.pathname)));
        response.writeHead(file ? 200 : 404, {'content-type': file && types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache'});
        if (file) createReadStream(file).pipe(response);
        else response.end();
    } catch (error) {
        console.error(error);
        if (!response.headersSent) response.writeHead(400);
        response.end();
    }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}/`));
