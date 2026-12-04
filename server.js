```javascript
// Мини-сервер для WhatsApp-кодов (Green-API) и скрытого прокси Gemini AI
// Переменные окружения на Render:
//   GREEN_ID      — ваш idInstance из Green-API
//   GREEN_TOKEN   — ваш apiTokenInstance из Green-API
//   GREEN_API_URL — (необязательно) ваш apiUrl из Green-API
//   GEMINI_KEY    — ваш ключ Gemini API (скрыт от пользователей сайта!)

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
      if (body.length > 8_000_000) reject(new Error("Body too large"));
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
    return sendJson(res, 200, { ok: true, service: "Shabnamstore OTP + AI Proxy" });
  }

  // Скрытый прокси для Gemini AI (ключ хранится только в GEMINI_KEY на Render)
  if (req.method === "POST" && req.url === "/ai") {
    try {
      const payload = await readBody(req);
      const key = (process.env.GEMINI_KEY || "").trim();
      if (!key) return sendJson(res, 500, { error: { message: "На сервере не задан GEMINI_KEY" } });

      const m1 = "gemini-3.5-flash-lite";
      const m2 = "gemini-2.5-flash";
      const urls = key.startsWith("AQ.")
        ? [
            `https://aiplatform.googleapis.com/v1/publishers/google/models/${m1}:generateContent?key=${encodeURIComponent(key)}`,
            `https://generativelanguage.googleapis.com/v1beta/models/${m1}:generateContent?key=${encodeURIComponent(key)}`,
            `https://aiplatform.googleapis.com/v1/publishers/google/models/${m2}:generateContent?key=${encodeURIComponent(key)}`
          ]
        : [
            `https://generativelanguage.googleapis.com/v1beta/models/${m1}:generateContent?key=${encodeURIComponent(key)}`,
            `https://generativelanguage.googleapis.com/v1beta/models/${m2}:generateContent?key=${encodeURIComponent(key)}`
          ];

      let lastData = { error: { message: "Не удалось связаться с Gemini API" } };
      let lastStatus = 502;

      for (const u of urls) {
        try {
          const r = await fetch(u, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
          });
          const raw = await r.text();
          let data = {};
          try { data = JSON.parse(raw); } catch (e) {}
          if (r.ok && !data.error) return sendJson(res, 200, data);
          lastStatus = r.status;
          lastData = data.error ? data : { error: { message: `HTTP ${r.status} ${raw.slice(0, 120)}` } };
        } catch (err) {
          lastData = { error: { message: err.message } };
        }
      }
      return sendJson(res, lastStatus, lastData);
    } catch (e) {
      return sendJson(res, 500, { error: { message: e.message } });
    }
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
          if (waRes.ok) return sendJson(res, 200, { ok: true });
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
server.listen(PORT, () => console.log("Shabnamstore server listening on", PORT));
```
