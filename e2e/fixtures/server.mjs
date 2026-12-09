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
</script>
</body></html>`
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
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
