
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

      const m1 = "gemini-2.5-flash";
      const m2 = "gemini-2.0-flash";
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
          const bodyStr = JSON.stringify(payload);
          const r = await fetch(u, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(bodyStr, "utf8")) },
            body: bodyStr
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

  
  // Студийная обработка фото товара через Gemini Image (ключ только на сервере)
  
  // ИИ Фотостудия: 3 ракурса студийных фото + анализ пользы и популярности
  if (req.method === "POST" && req.url === "/studio-angles") {
    try {
      const { imageBase64, mimeType } = await readBody(req);
      const key = (process.env.GEMINI_KEY || "").trim();
      if (!key) return sendJson(res, 500, { ok: false, error: "На сервере не задан GEMINI_KEY" });
      if (!imageBase64) return sendJson(res, 400, { ok: false, error: "Нет фото" });

      const mime = mimeType || "image/jpeg";
      const anglePrompts = [
        "Create a clean luxury e-commerce studio photo of this exact cosmetic product from the front on a smooth pastel marble pedestal, removing hands and room background completely, soft daylight, no price tags.",
        "Create a clean luxury e-commerce studio photo of this exact cosmetic product viewed from a 45-degree three-quarter angle on a sleek stone pedestal with soft studio reflections, removing hands and background completely, no price tags.",
        "Create an artistic close-up studio detail photo of this exact cosmetic product highlighting its label, texture, and luxury packaging on a soft matching surface, removing hands and room background completely, no price tags."
      ];

      async function genOne(prompt) {
        for (const m of ["gemini-2.5-flash-image", "gemini-2.0-flash-exp-image-generation"]) {
          try {
            const u = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${encodeURIComponent(key)}`;
            const r = await fetch(u, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType: mime, data: imageBase64 } }] }],
                generationConfig: { responseModalities: ["IMAGE", "TEXT"] }
              })
            });
            const d = await r.json();
            const parts = (d && d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [];
            const imgPart = parts.find(p => p.inlineData && p.inlineData.data);
            if (r.ok && imgPart) return `data:${imgPart.inlineData.mimeType || "image/png"};base64,${imgPart.inlineData.data}`;
          } catch (e) {}
        }
        return null;
      }

      async function analyzeInfo() {
        try {
          const u = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`;
          const r = await fetch(u, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [
                { text: 'Проанализируй этот косметический товар по фото. Верни ТОЛЬКО JSON: {"n":"Название и бренд","c":"face|makeup|hair|scent","s":"объём","qtag":"Популярный · Хорошее качество|Хит продаж · Отличное качество|Оригинал · Люкс качество","desc":"насколько популярен и чем хорош (2 предложения)","purpose":"для чего используется и насколько полезен для кожи/волос","use":"как применять"}. Пиши по-русски.' },
                { inlineData: { mimeType: mime, data: imageBase64 } }
              ] }]
            })
          });
          const d = await r.json();
          const txt = d && d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts && d.candidates[0].content.parts[0] && d.candidates[0].content.parts[0].text;
          const jm = txt && txt.match(/\{[\s\S]*\}/);
          if (jm) return JSON.parse(jm[0]);
        } catch (e) {}
        return null;
      }

      const [a1, a2, a3, info] = await Promise.all([
        genOne(anglePrompts[0]),
        genOne(anglePrompts[1]),
        genOne(anglePrompts[2]),
        analyzeInfo()
      ]);
      const angles = [a1, a2, a3].filter(Boolean);
      if (!angles.length && !info) return sendJson(res, 502, { ok: false, error: "ИИ-студия сейчас недоступна" });
      return sendJson(res, 200, { ok: true, angles, info });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
    }
  }

  if (req.method === "POST" && req.url === "/studio-photo") {
    try {
      const { imageBase64, mimeType, stylePrompt } = await readBody(req);
      const key = (process.env.GEMINI_KEY || "").trim();
      if (!key) return sendJson(res, 500, { ok: false, error: "На сервере не задан GEMINI_KEY" });
      if (!imageBase64) return sendJson(res, 400, { ok: false, error: "Нет фото" });
      const prompt = stylePrompt || "Create a clean luxury e-commerce studio product photo of this exact cosmetic item, removing hands and room background completely. Place it upright on a soft pastel marble pedestal with gentle studio lighting and subtle matching tones.";
      const models = ["gemini-2.5-flash-image", "gemini-2.0-flash-exp-image-generation"];
      for (const m of models) {
        try {
          const u = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${encodeURIComponent(key)}`;
          const r = await fetch(u, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType: mimeType || "image/jpeg", data: imageBase64 } }] }],
              generationConfig: { responseModalities: ["IMAGE", "TEXT"] }
            })
          });
          const d = await r.json();
          const parts = (d && d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts) || [];
          const imgPart = parts.find(p => p.inlineData && p.inlineData.data);
          if (r.ok && imgPart) {
            return sendJson(res, 200, { ok: true, dataUrl: `data:${imgPart.inlineData.mimeType || "image/png"};base64,${imgPart.inlineData.data}` });
          }
        } catch (e) {}
      }
      return sendJson(res, 502, { ok: false, error: "Модель генерации фото недоступна" });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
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
