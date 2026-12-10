import http from 'node:http'

export function startFixtureServer(port = 0) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const sendJson = (status, value) => {
      const body = JSON.stringify(value)
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body)
      })
      res.end(body)
    }

    if (url.pathname === '/') {
      const html = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>MockRoute Fixture</title></head>
<body>
<h1>MockRoute E2E Fixture</h1>
<script>
window.runFetch = async (path, options) => {
  try {
    const response = await fetch(path, options);
    return { ok: true, status: response.status, text: await response.text(), header: response.headers.get('x-mock') };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
};
window.runXhr = (path) => new Promise((resolve) => {
  const xhr = new XMLHttpRequest();
  xhr.open('GET', path);
  xhr.onload = () => resolve({ ok: true, status: xhr.status, text: xhr.responseText, header: xhr.getResponseHeader('x-mock') });
  xhr.onerror = () => resolve({ ok: false, status: xhr.status });
  xhr.send();
});
window.runDelay = async (path) => {
  const start = Date.now();
  const response = await fetch(path);
  await response.text();
  return Date.now() - start;
};
window.runUpload = async (path) => {
  const form = new FormData();
  form.append('note', 'hello-upload');
  form.append('file', new Blob(['file-content-123'], { type: 'text/plain' }), 'hello.txt');
  form.append(
    'binary',
    new Blob([new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253, 254, 255])], {
      type: 'application/octet-stream'
    }),
    'data.bin'
  );
  try {
    const response = await fetch(path, { method: 'POST', body: form });
    return { ok: true, status: response.status, text: await response.text() };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
};
window.runUploadXhr = (path) => new Promise((resolve) => {
  const form = new FormData();
  form.append('note', 'hello-xhr');
  form.append('file', new Blob(['xhr-file-content'], { type: 'text/plain' }), 'xhr.txt');
  form.append(
    'binary',
    new Blob([new Uint8Array([0, 1, 2, 3, 250, 251, 252, 253, 254, 255])], {
      type: 'application/octet-stream'
    }),
    'data.bin'
  );
  const xhr = new XMLHttpRequest();
  xhr.open('POST', path);
  xhr.onload = () => resolve({ ok: true, status: xhr.status, text: xhr.responseText });
  xhr.onerror = () => resolve({ ok: false, status: xhr.status });
  xhr.send(form);
});
</script>
</body></html>`
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
      return
    }

    if (url.pathname.startsWith('/target/') && req.method === 'POST') {
      const chunks = []
      req.on('data', (chunk) => chunks.push(chunk))
      req.on('end', () => {
        const body = Buffer.concat(chunks)
        sendJson(200, {
          target: true,
          path: url.pathname,
          query: url.search,
          method: req.method,
          contentType: req.headers['content-type'] || '',
          bytes: body.length,
          body: body.toString('utf8').slice(0, 4000),
          bodyBase64: body.toString('base64')
        })
      })
      return
    }

    if (url.pathname.startsWith('/target/')) {
      sendJson(200, { target: true, path: url.pathname, query: url.search })
      return
    }

    sendJson(200, { real: true, path: url.pathname, query: url.search })
  })

  return new Promise((resolve, reject) => {
    server.on('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      resolve({ server, port: address.port })
    })
  })
}
