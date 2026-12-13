// Local dev: node server.js  (needs DATABASE_URL and APP_PASSWORD)
const http = require("http"), fs = require("fs"), path = require("path");
const { handler } = require("./api/_core");
const PUB = path.join(__dirname, "public");
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
http.createServer((req, res) => {
  if (req.url.startsWith("/api/")) return handler(req, res);
  let f = path.join(PUB, decodeURIComponent(req.url.split("?")[0]));
  if (f.endsWith("/")) f += "index.html";
  if (!f.startsWith(PUB) || !fs.existsSync(f)) { res.statusCode = 404; return res.end("not found"); }
  res.setHeader("Content-Type", types[path.extname(f)] || "application/octet-stream");
  fs.createReadStream(f).pipe(res);
}).listen(process.env.PORT || 3000, "127.0.0.1", () => console.log("http://127.0.0.1:" + (process.env.PORT || 3000)));
