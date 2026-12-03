// Мини-сервер для отправки 4-значных кодов в WhatsApp через Green-API
// Переменные окружения (задаются на Render / Vercel / хостинге):
//   GREEN_ID    — ваш idInstance из Green-API
//   GREEN_TOKEN — ваш apiTokenInstance из Green-API
//   PORT        — задаётся хостингом автоматически (по умолчанию 3000)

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

      const id = process.env.GREEN_ID;
      const token = process.env.GREEN_TOKEN;
      if (!id || !token) return sendJson(res, 500, { ok: false, error: "Не заданы GREEN_ID и GREEN_TOKEN" });

      const code = String(Math.floor(1000 + Math.random() * 9000));
      codes.set(digits, { code, expires: Date.now() + 5 * 60 * 1000 });

      const apiUrl = `https://api.green-api.com/waInstance${id}/sendMessage/${token}`;
      const waRes = await fetch(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: `${digits}@c.us`,
          message: `Ваш код подтверждения для Shabnamstore: ${code}\nНикому не сообщайте этот код.`
        })
      });

      if (!waRes.ok) {
        const errTxt = await waRes.text();
        return sendJson(res, 502, { ok: false, error: "Ошибка Green-API: " + errTxt.slice(0, 120) });
      }
      return sendJson(res, 200, { ok: true });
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
