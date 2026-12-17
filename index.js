
const express = require("express");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

const TOKEN = process.env.RUBIKA_TOKEN;
const CONTROL_SECRET = process.env.CONTROL_SECRET;

const API = "https://botapi.rubika.ir/v3";

app.use(express.json({ limit: "100kb" }));
const APP_ORIGIN = "https://appassets.androidplatform.net";

app.use((req, res, next) => {
  if (req.headers.origin === APP_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", APP_ORIGIN);
    res.setHeader("Vary", "Origin");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, X-Control-Secret"
    );
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  }

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});
async function rubika(method, data = {}) {
  if (!TOKEN) {
    throw new Error("RUBIKA_TOKEN is missing");
  }

  const response = await fetch(`${API}/${TOKEN}/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(20000)
  });

  const result = await response.json();

  if (!response.ok || result.status !== "OK") {
    throw new Error(JSON.stringify(result));
  }

  return result.data;
}

let offsetId = null;
let pollingEnabled = false;
let pollingLoopRunning = false;
let lastPollingError = null;
let lastUpdateAt = null;

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

function authorized(req) {
  if (!CONTROL_SECRET) return false;

  const supplied = req.get("X-Control-Secret");

  if (!supplied) return false;

  const a = Buffer.from(CONTROL_SECRET);
  const b = Buffer.from(supplied);

  return a.length === b.length &&
    crypto.timingSafeEqual(a, b);
}

function requireControlSecret(req, res, next) {
  if (!CONTROL_SECRET) {
    return res.status(503).json({
      status: "error",
      message: "CONTROL_SECRET missing"
    });
  }

  if (!authorized(req)) {
    return res.status(401).json({
      status: "error",
      message: "رمز مدیریت نادرست است."
    });
  }

  next();
}

app.get("/", (req, res) => {
  res.send("VODKA BOT - ROYAL EDITION");
});

app.get("/status", (req, res) => {
  res.json({
    bot: "VODKA BOT",
    server: "online",
    tokenConfigured: Boolean(TOKEN),
    botEnabled: pollingEnabled,
    polling: pollingLoopRunning ? "running" : "stopped",
    lastPollingError,
    lastUpdateAt
  });
});

app.get("/test-rubika", async (req, res) => {
  try {
    const bot = await rubika("getMe");

    res.json({
      status: "success",
      message: "Rubika connected",
      bot
    });
  } catch (error) {
    res.status(502).json({
      status: "error",
      message: "اتصال به روبیکا ناموفق بود.",
      detail: error.message
    });
  }
});

app.post("/control/start", requireControlSecret, (req, res) => {
  if (!TOKEN) {
    return res.status(503).json({
      status: "error",
      message: "Token missing"
    });
  }

  pollingEnabled = true;
  lastPollingError = null;

  if (!pollingLoopRunning) {
    void runPollingLoop();
  }

  res.json({
    status: "success",
    botEnabled: true
  });
});

app.post("/control/stop", requireControlSecret, (req, res) => {
  pollingEnabled = false;

  res.json({
    status: "success",
    botEnabled: false
  });
});

async function handleMessage(update) {
  const msg = update.new_message;

  if (!msg) return;

  const chatId = update.chat_id || msg.chat_id;
  const messageText = String(msg.text || "").trim();

  lastUpdateAt = new Date().toISOString();

  console.log("New message received", {
    chat_id: chatId,
    message_id: msg.message_id,
    sender_id: msg.sender_id,
    text: messageText
  });

  if (!chatId || !msg.message_id) {
    console.error("Message is missing chat_id or message_id");
    return;
  }

  if (messageText === "بات" || messageText === "/start") {
    try {
      const result = await rubika("sendMessage", {
        chat_id: chatId,
        text: "سلام! 👑\nVODKA BOT فعاله و آماده خدمته.",
        reply_to_message_id: msg.message_id
      });

      console.log("Reply sent successfully", result);

    } catch (error) {
      console.error("Reply error:", error.message);
    }
  }
}

async function runPollingLoop() {
  if (pollingLoopRunning || !TOKEN) return;

  pollingLoopRunning = true;

  console.log("VODKA BOT polling loop started");

  try {
    while (pollingEnabled) {
      try {
        const payload = { limit: 10 };

        if (offsetId) {
          payload.offset_id = offsetId;
        }

        const result = await rubika("getUpdates", payload);

        for (const update of result.updates || []) {
          await handleMessage(update);
        }

        offsetId = result.next_offset_id || offsetId;
        lastPollingError = null;

        await sleep(1200);

      } catch (error) {
        lastPollingError = error.message;

        console.error("Polling error:", error.message);

        await sleep(4000);
      }
    }

  } finally {
    pollingLoopRunning = false;

    console.log("VODKA BOT polling loop stopped");

    if (pollingEnabled) {
      void runPollingLoop();
    }
  }
}

app.listen(PORT, "0.0.0.0", () => {
  console.log("VODKA BOT server started on port " + PORT);
  console.log("Bot polling is initially stopped.");
});
