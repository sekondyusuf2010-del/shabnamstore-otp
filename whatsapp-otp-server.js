// Мини-сервер для WhatsApp-кодов (Green-API) и скрытого прокси Gemini AI
// Переменные окружения на Render:
//   GREEN_ID      — ваш idInstance из Green-API
//   GREEN_TOKEN   — ваш apiTokenInstance из Green-API
//   GREEN_API_URL — (необязательно) ваш apiUrl из Green-API
//   GEMINI_KEY    — ваш ключ Gemini API (скрыт от пользователей сайта!)

const http = require("http");
const tls = require("tls");
const codes = new Map(); // phone -> { code, expires }
const emailCodes = new Map(); // email -> { code, expires }

function normPhone(p) {
  const s = String(p || "").trim();
  let d = s.replace(/\D/g, "");
  if (!d) return "";
  if (!s.startsWith("+") && d.length === 9) d = "992" + d;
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


function sendGmailSmtp(user, pass, to, subject, text) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect(465, "smtp.gmail.com", { servername: "smtp.gmail.com" });
    sock.setTimeout(15000);
    let buf = "", step = 0;
    const b64 = v => Buffer.from(String(v), "utf8").toString("base64");
    const subj = `=?UTF-8?B?${b64(subject)}?=`;
    const msg = [
      `From: "Shabnamstore" <${user}>`,
      `To: <${to}>`,
      `Subject: ${subj}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      b64(text),
      "."
    ].join("\r\n");
    const cmds = [
      () => `EHLO shabnamstore.local\r\n`,
      () => `AUTH LOGIN\r\n`,
      () => `${b64(user)}\r\n`,
      () => `${b64(pass)}\r\n`,
      () => `MAIL FROM:<${user}>\r\n`,
      () => `RCPT TO:<${to}>\r\n`,
      () => `DATA\r\n`,
      () => `${msg}\r\n`,
      () => `QUIT\r\n`
    ];
    sock.on("data", chunk => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\r\n");
      buf = lines.pop();
      for (const line of lines) {
        if (!line || /^\d{3}-/.test(line)) continue;
        const code = parseInt(line.slice(0, 3), 10);
        if (code >= 400) {
          sock.destroy();
          return reject(new Error("Gmail SMTP: " + line));
        }
        if (step < cmds.length) {
          sock.write(cmds[step++]());
        } else {
          sock.end();
          return resolve(true);
        }
      }
    });
    sock.on("timeout", () => { sock.destroy(); reject(new Error("SMTP timeout")); });
    sock.on("error", err => reject(err));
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

  // Скрытый прокси для Gemini AI и Claude (Anthropic)
  if (req.method === "POST" && req.url === "/ai") {
    try {
      const payload = await readBody(req);
      const prov = payload.provider || "auto";
      const gKey = (process.env.GEMINI_KEY || "").trim();
      const cKey = (process.env.ANTHROPIC_KEY || "").trim();

      async function callClaude() {
        if (!cKey) return { ok: false, status: 500, data: { error: { message: "На сервере не задан ANTHROPIC_KEY для Claude" } } };
        const sys = (payload.systemInstruction && payload.systemInstruction.parts && payload.systemInstruction.parts[0] && payload.systemInstruction.parts[0].text) || "";
        const msgs = (payload.contents || []).map(m => ({
          role: m.role === "model" ? "assistant" : "user",
          content: (m.parts || []).map(p => p.text || "").join("\n")
        }));
        const bodyStr = JSON.stringify({ model: "claude-3-5-haiku-latest", max_tokens: 700, system: sys, messages: msgs });
        const r = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": String(Buffer.byteLength(bodyStr, "utf8")),
            "x-api-key": cKey,
            "anthropic-version": "2023-06-01"
          },
          body: bodyStr
        });
        const raw = await r.text();
        let data = {};
        try { data = JSON.parse(raw); } catch (e) {}
        if (r.ok && data.content && data.content[0]) {
          return { ok: true, status: 200, data: { candidates: [{ content: { parts: [{ text: data.content.map(c => c.text || "").join("") }] } }] } };
        }
        return { ok: false, status: r.status, data: { error: { message: (data.error && data.error.message) || ("Claude HTTP " + r.status) } } };
      }

      async function callGemini() {
        if (!gKey) return { ok: false, status: 500, data: { error: { message: "На сервере не задан GEMINI_KEY" } } };
        const cleanPayload = { systemInstruction: payload.systemInstruction, contents: payload.contents };
        const m1 = "gemini-2.5-flash", m2 = "gemini-2.0-flash";
        const urls = gKey.startsWith("AQ.")
          ? [`https://aiplatform.googleapis.com/v1/publishers/google/models/${m1}:generateContent?key=${encodeURIComponent(gKey)}`, `https://generativelanguage.googleapis.com/v1beta/models/${m1}:generateContent?key=${encodeURIComponent(gKey)}`, `https://aiplatform.googleapis.com/v1/publishers/google/models/${m2}:generateContent?key=${encodeURIComponent(gKey)}`]
          : [`https://generativelanguage.googleapis.com/v1beta/models/${m1}:generateContent?key=${encodeURIComponent(gKey)}`, `https://generativelanguage.googleapis.com/v1beta/models/${m2}:generateContent?key=${encodeURIComponent(gKey)}`];
        let lastData = { error: { message: "Не удалось связаться с Gemini API" } }, lastStatus = 502;
        for (const u of urls) {
          try {
            const bodyStr = JSON.stringify(cleanPayload);
            const r = await fetch(u, { method: "POST", headers: { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(bodyStr, "utf8")) }, body: bodyStr });
            const raw = await r.text();
            let data = {};
            try { data = JSON.parse(raw); } catch (e) {}
            if (r.ok && !data.error) return { ok: true, status: 200, data };
            lastStatus = r.status;
            lastData = data.error ? data : { error: { message: `HTTP ${r.status} ${raw.slice(0, 120)}` } };
          } catch (err) { lastData = { error: { message: err.message } }; }
        }
        return { ok: false, status: lastStatus, data: lastData };
      }

      if (prov === "claude") {
        const cr = await callClaude();
        return sendJson(res, cr.status, cr.data);
      }
      if (prov === "gemini") {
        const gr = await callGemini();
        return sendJson(res, gr.status, gr.data);
      }
      // Unified AI mode: run Gemini & Claude in parallel and return the fastest successful answer
      const tasks = [];
      if (cKey) tasks.push(callClaude().then(r => r.ok ? r : Promise.reject(r)));
      if (gKey) tasks.push(callGemini().then(r => r.ok ? r : Promise.reject(r)));
      if (tasks.length) {
        try {
          const winner = await Promise.any(tasks);
          return sendJson(res, 200, winner.data);
        } catch (agg) {
          const firstErr = (agg && agg.errors && agg.errors[0]) || { status: 502, data: { error: { message: "Оба ИИ временно недоступны" } } };
          return sendJson(res, firstErr.status || 502, firstErr.data);
        }
      }
      return sendJson(res, 500, { error: { message: "На сервере не заданы GEMINI_KEY или ANTHROPIC_KEY" } });
    } catch (e) {
      return sendJson(res, 500, { error: { message: e.message } });
    }
  }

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


  if (req.method === "POST" && req.url === "/send-email-code") {
    try {
      const { email } = await readBody(req);
      const em = String(email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
        return sendJson(res, 400, { ok: false, error: "Неверный формат Email" });
      }
      const smtpUser = (process.env.SMTP_USER || "").trim();
      const smtpPass = (process.env.SMTP_PASS || "").trim().replace(/\s+/g, "");
      if (!smtpUser || !smtpPass) {
        return sendJson(res, 500, { ok: false, error: "На сервере не заданы SMTP_USER и SMTP_PASS (пароль приложения Google)" });
      }
      const code = String(Math.floor(100000 + Math.random() * 900000));
      emailCodes.set(em, { code, expires: Date.now() + 10 * 60 * 1000 });
      await sendGmailSmtp(
        smtpUser,
        smtpPass,
        em,
        "Код восстановления Shabnamstore: " + code,
        `Здравствуйте!\n\nВаш 6-значный код для восстановления пароля в Shabnamstore: ${code}\n\nКод действует 10 минут. Если вы не запрашивали восстановление, просто проигнорируйте это письмо.`
      );
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 502, { ok: false, error: e.message || "Ошибка отправки письма" });
    }
  }

  if (req.method === "POST" && req.url === "/verify-email-code") {
    try {
      const { email, code } = await readBody(req);
      const em = String(email || "").trim().toLowerCase();
      const rec = emailCodes.get(em);
      if (!rec) return sendJson(res, 400, { ok: false, error: "Сначала запросите 6-значный код на почту" });
      if (Date.now() > rec.expires) {
        emailCodes.delete(em);
        return sendJson(res, 400, { ok: false, error: "Срок действия кода истёк, запросите новый" });
      }
      if (String(code || "").trim() !== rec.code) {
        return sendJson(res, 400, { ok: false, error: "Неверный 6-значный код" });
      }
      emailCodes.delete(em);
      return sendJson(res, 200, { ok: true });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: e.message });
    }
  }


  if (req.method === "POST" && req.url === "/notify-admin") {
    try {
      const { text } = await readBody(req);
      const token = (process.env.TG_BOT_TOKEN || "").trim();
      const chatId = (process.env.TG_CHAT_ID || "").trim();
      if (!token || !chatId) {
        return sendJson(res, 200, { ok: false, skipped: true, error: "TG_BOT_TOKEN / TG_CHAT_ID не заданы" });
      }
      const msg = String(text || "").slice(0, 3500);
      if (!msg) return sendJson(res, 400, { ok: false, error: "Пустое сообщение" });
      const bodyStr = JSON.stringify({ chat_id: chatId, text: msg, disable_web_page_preview: true });
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(bodyStr, "utf8")) },
        body: bodyStr
      });
      if (r.ok) return sendJson(res, 200, { ok: true });
      return sendJson(res, 502, { ok: false, error: "Telegram HTTP " + r.status });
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
