
const express = require("express");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

const TOKEN = process.env.RUBIKA_TOKEN;
const CONTROL_SECRET = process.env.CONTROL_SECRET;

const JSONBIN_BIN_ID = process.env.JSONBIN_BIN_ID;
const JSONBIN_ACCESS_KEY = process.env.JSONBIN_ACCESS_KEY;

const API = "https://botapi.rubika.ir/v3";
const JSONBIN_API = "https://api.jsonbin.io/v3";

app.use(express.json({ limit: "100kb" }));

// ==============================
// CORS
// ==============================

const ALLOWED_ORIGINS = [
  "https://appassets.androidplatform.net",
  "null"
];

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, X-Control-Secret"
    );
    res.setHeader(
      "Access-Control-Allow-Methods",
      "GET, POST, OPTIONS"
    );
  }

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

// ==============================
// RUBIKA API
// ==============================

async function rubika(method, data = {}) {
  if (!TOKEN) {
    throw new Error("RUBIKA_TOKEN is missing");
  }

  if (!method || typeof method !== "string") {
    throw new Error("Rubika API method is empty");
  }

  const apiMethod = method.trim();

  if (!apiMethod) {
    throw new Error("Rubika API method is empty");
  }

  const response = await fetch(
    `${API}/${TOKEN}/${apiMethod}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(20000)
    }
  );

  const result = await response.json();

  if (!response.ok || result.status !== "OK") {
  throw new Error(JSON.stringify(result));
}

return result.data || {};
  }


// ==============================
// BOT STATE
// ==============================

let offsetId = null;
let pollingEnabled = false;
let pollingLoopRunning = false;
let lastPollingError = null;
let lastUpdateAt = null;

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

// ==============================
// ADMIN SECURITY
// ==============================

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

// ==============================
// HOME
// ==============================

app.get("/", (req, res) => {
  res.send("VODKA BOT - ROYAL EDITION");
});

// ==============================
// STATUS
// ==============================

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

// ==============================
// RUBIKA TEST
// ==============================

app.get("/test-rubika", async (req, res) => {
  try {
    const bot = await rubika("getMe");

    res.json({
      status: "success",
      message: "Rubika connected",
      bot
    });
  } catch (error) {
    console.error("Rubika test failed:", error.message);

    res.status(502).json({
      status: "error",
      message: "اتصال به روبیکا ناموفق بود."
    });
  }
});

// ==============================
// START BOT
// ==============================

app.post(
  "/control/start",
  requireControlSecret,
  (req, res) => {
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
  }
);

// ==============================
// STOP BOT
// ==============================

app.post(
  "/control/stop",
  requireControlSecret,
  (req, res) => {
    pollingEnabled = false;

    res.json({
      status: "success",
      botEnabled: false
    });
  }
);

// ==============================
// HANDLE MESSAGES
// ==============================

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

  if (!chatId || !msg.message_id) return;

  if (
    messageText === "بات" ||
    messageText === "/start"
  ) {
    try {
      await rubika("sendMessage", {
        chat_id: chatId,
        text: "سلام! 👑\nVODKA BOT فعاله و آماده خدمته.",
        reply_to_message_id: msg.message_id
      });

      console.log("Reply sent successfully");
    } catch (error) {
      console.error("Reply error:", error.message);
    }
  }
}

// ==============================
// POLLING
// ==============================

async function runPollingLoop() {
  if (pollingLoopRunning || !TOKEN) return;

  pollingLoopRunning = true;
  console.log("VODKA BOT polling loop started");

  try {
    // Skip pending old updates before processing new messages
    let startupOffset = offsetId;

    for (let i = 0; i < 20; i++) {
      const result = await rubika("getUpdates", {
        limit: 100,
        ...(startupOffset ? { offset_id: startupOffset } : {})
      });

      const updates = result.updates || [];
      const nextOffset = result.next_offset_id;

      if (!updates.length || !nextOffset || nextOffset === startupOffset) {
        break;
      }

      startupOffset = nextOffset;

      if (updates.length < 100) break;
    }

    offsetId = startupOffset;
    console.log("Old updates skipped.");

    while (pollingEnabled) {
      try {
        const result = await rubika("getUpdates", {
          limit: 100,
          ...(offsetId ? { offset_id: offsetId } : {})
        });

        for (const update of result.updates || []) {
          if (!pollingEnabled) break;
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

  } catch (error) {
    lastPollingError = error.message;
    console.error("Polling startup error:", error.message);

  } finally {
    pollingLoopRunning = false;
    console.log("VODKA BOT polling loop stopped");

    if (pollingEnabled) {
      void runPollingLoop();
    }
  }
  }

// ==============================
// JSONBIN CONFIGURATION
// ==============================

function checkJsonBinConfig() {
  if (!JSONBIN_BIN_ID || !JSONBIN_ACCESS_KEY) {
    throw new Error(
      "JSONBIN_BIN_ID or JSONBIN_ACCESS_KEY is missing"
    );
  }
}

// ==============================
// JSONBIN REQUEST HELPER
// ==============================

async function jsonBinRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(15000)
  });

  const rawText = await response.text();

  let data;

  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = { message: rawText };
  }

  if (!response.ok) {
    const detail =
      data.message ||
      data.error ||
      rawText ||
      response.statusText;

    console.error("JSONBin API error:", {
      status: response.status,
      message: String(detail).slice(0, 500)
    });

    throw new Error(
      `JSONBin HTTP ${response.status}: ${String(detail).slice(0, 500)}`
    );
  }

  return data;
}

// ==============================
// LOAD GROUP SETTINGS
// ==============================

async function loadGroupSettings() {
  checkJsonBinConfig();

  const url =
    `${JSONBIN_API}/b/${JSONBIN_BIN_ID}/latest`;
console.log("JSONBin request URL:", url);
  const data = await jsonBinRequest(url, {
    method: "GET",
    headers: {
      "X-Access-Key": JSONBIN_ACCESS_KEY
    }
  });

  return data.record?.groups || {};
}

// ==============================
// SAVE GROUP SETTINGS
// ==============================

async function saveGroupSettings(groups) {
  checkJsonBinConfig();

  const url =
    `${JSONBIN_API}/b/${JSONBIN_BIN_ID}`;

  return await jsonBinRequest(url, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Access-Key": JSONBIN_ACCESS_KEY
    },
    body: JSON.stringify({
      bot: "VODKA BOT",
      server: "online",
      groups
    })
  });
}

// ==============================
// JSONBIN TEST
// READ ONLY
// ==============================

app.get(
  "/test-jsonbin",
  requireControlSecret,
  async (req, res) => {
    try {
      const groups = await loadGroupSettings();

      console.log("JSONBin test successful", {
        groupsCount: Object.keys(groups).length
      });

      res.json({
        status: "success",
        message: "JSONBin connected successfully",
        groupsCount: Object.keys(groups).length
      });

    } catch (error) {
      console.error(
        "JSONBin test failed:",
        error.message
      );

      res.status(500).json({
        status: "error",
        message: error.message
      });
    }
  }
);

// ==============================
// SERVER START
// ==============================

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    "VODKA BOT server started on port " + PORT
  );

  console.log("Bot polling is initially stopped.");
});
