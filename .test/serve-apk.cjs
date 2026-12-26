const http = require('http');
const fs = require('fs');
const path = require('path');

const apkPath = path.resolve(__dirname, '..', '简账-v2.4.0.apk');
const port = 38928;
const host = '0.0.0.0';

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, apkExists: fs.existsSync(apkPath), port }));
    return;
  }
  if (url.pathname === '/jianzhang-diag.apk') {
    fs.stat(apkPath, (err, stat) => {
      if (err) {
        res.writeHead(404);
        res.end('APK not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Length': stat.size,
        'Content-Disposition': 'attachment; filename="Jianzhang-v2.4.0-diagnostic.apk"',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(apkPath).pipe(res);
      console.log(`${new Date().toISOString()} GET apk from ${req.socket.remoteAddress}`);
    });
    return;
  }
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width">
<title>简账 2.4.0 诊断版</title>
<h2>简账 2.4.0 自动记账诊断版</h2>
<p>仅用于本次自动记账故障排查。</p>
<p><a href="/jianzhang-diag.apk" style="display:inline-block;padding:14px 22px;font-size:20px">下载 APK</a></p>
<p>下载完成后，点通知或到“文件管理 → 下载”里点这个 APK，选择“更新/覆盖安装”，无需卸载旧版，原有账目会保留。</p>`);
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

server.listen(port, host, () => console.log(`APK server listening on ${host}:${port}`));
