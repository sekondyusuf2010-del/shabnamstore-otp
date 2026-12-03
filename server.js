```javascript
// Мини-сервер для отправки 4-значных кодов в WhatsApp через Green-API
// Переменные окружения на Render:
//   GREEN_ID      — ваш idInstance из Green-API
//   GREEN_TOKEN   — ваш apiTokenInstance из Green-API
//   GREEN_API_URL — (необязательно) ваш apiUrl из кабинета Green-API, например https://7103.api.greenapi.com

const http = require("http");
const codes = new Map(); // phone -> { code, expires }

function normPhone(p) {
  let d = String(p || "").replace(/\D/g, "");
  if (d.length === 9) d = "992" + d;
  return d;
}

function sendJson(res, status, obj) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 10000) reject(new Error("Body too large"));
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(body || "{}"));
      } catch (e) {
        reject(new Error("Invalid JSON"));
      }
    });
  });
}

function getApiHosts(id) {
  const custom = (process.env.GREEN_API_URL || "").trim().replace(/\/$/, "");
  const hosts = [];
  if (custom) hosts.push(custom);
  const prefix = String(id || "").slice(0, 4);
  if (/^\d{4}$/.test(prefix)) hosts.push(`https://${prefix}.api.greenapi.com`);
  hosts.push("https://api.green-api.com");
  hosts.push("https://api.greenapi.com");
  return [...new Set(hosts)];
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });

  if (req.method === "GET" && req.url === "/") {
    return sendJson(res, 200, { ok: true, service: "Shabnamstore WhatsApp OTP" });
  }

  if (req.method === "POST" && req.url === "/send-code") {
    try {
      const { phone } = await readBody(req);
      const digits = normPhone(phone);
      if (digits.length < 9) return sendJson(res, 400, { ok: false, error: "Неверный номер телефона" });

      const id = (process.env.GREEN_ID || "").trim();
      const token = (process.env.GREEN_TOKEN || "").trim();
      if (!id || !token) return sendJson(res, 500, { ok: false, error: "Не заданы GREEN_ID и GREEN_TOKEN" });

      const code = String(Math.floor(1000 + Math.random() * 9000));
      codes.set(digits, { code, expires: Date.now() + 5 * 60 * 1000 });

      const hosts = getApiHosts(id);
      let lastErr = "Не удалось связаться с Green-API";

      for (const host of hosts) {
        const apiUrl = `${host}/waInstance${id}/sendMessage/${token}`;
        try {
          const waRes = await fetch(apiUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chatId: `${digits}@c.us`,
              message: `Ваш код подтверждения для Shabnamstore: ${code}\nНикому не сообщайте этот код.`
            })
          });
          if (waRes.ok) {
            return sendJson(res, 200, { ok: true });
          }
          const errTxt = await waRes.text();
          lastErr = `Green-API (${host}): HTTP ${waRes.status} ${errTxt.slice(0, 120)}`;
        } catch (err) {
          const reason = err.cause ? `${err.message}: ${err.cause.message || err.cause.code || ""}` : err.message;
          lastErr = `Ошибка сети (${host}): ${reason}`;
        }
      }

      return sendJson(res, 502, { ok: false, error: lastErr });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
    }
  }

  if (req.method === "POST" && req.url === "/verify-code") {
    try {
      const { phone, code } = await readBody(req);
      const digits = normPhone(phone);
      const rec = codes.get(digits);
      if (!rec) return sendJson(res, 400, { ok: false, error: "Сначала запросите код" });
      if (Date.now() > rec.expires) {
        codes.delete(digits);
        return sendJson(res, 400, { ok: false, error: "Срок кода истёк, запросите новый" });
      }
      if (String(code || "").trim() !== rec.code) {
        return sendJson(res, 400, { ok: false, error: "Неверный код" });
      }
      codes.delete(digits);
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
    }
  }

  sendJson(res, 404, { ok: false, error: "Not found" });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log("Shabnamstore OTP server listening on", PORT));
```
