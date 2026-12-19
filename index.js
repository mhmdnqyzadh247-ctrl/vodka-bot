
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

// --------------------
// RUBIKA API
// --------------------

async function rubika(method, data = {}) {
  if (!TOKEN) {
    throw new Error("RUBIKA_TOKEN is missing");
  }

  if (typeof method !== "string" || !method.trim()) {
    throw new Error("Rubika API method is empty");
  }

  const response = await fetch(
    `${API}/${TOKEN}/${method.trim()}`,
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
    throw new Error(
      `Rubika API error: ${JSON.stringify(result)}`
    );
  }

  return result.data || {};
}

// --------------------
// BOT STATUS
// --------------------

let offsetId = null;
let pollingEnabled = false;
let pollingLoopRunning = false;
let lastPollingError = null;
let lastUpdateAt = null;

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

// --------------------
// SECURITY
// --------------------

function authorized(req) {
  if (!CONTROL_SECRET) return false;

  const supplied = req.get("X-Control-Secret");

  if (!supplied) return false;

  const a = Buffer.from(CONTROL_SECRET);
  const b = Buffer.from(supplied);

  return (
    a.length === b.length &&
    crypto.timingSafeEqual(a, b)
  );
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

// --------------------
// MAIN ROUTES
// --------------------

app.get("/", (req, res) => {
  res.send("VODKA BOT - ROYAL EDITION");
});

app.get("/status", (req, res) => {
  res.json({
    bot: "VODKA BOT",
    server: "online",
    tokenConfigured: Boolean(TOKEN),
    botEnabled: pollingEnabled,
    polling: pollingLoopRunning
      ? "running"
      : "stopped",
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
    console.error(
      "Rubika test failed:",
      error.message
    );

    res.status(502).json({
      status: "error",
      message: "اتصال به روبیکا ناموفق بود."
    });
  }
});

// --------------------
// MESSAGE HANDLER
// --------------------

async function handleMessage(update) {
  const msg = update && update.new_message;

  if (!msg) return;

  const chatId = update.chat_id || msg.chat_id;
  const messageText = String(msg.text || "").trim();

  lastUpdateAt = new Date().toISOString();

  console.log("New message received", {
    chat_id: chatId,
    message_id: msg.message_id,
    sender_id: msg.sender_id
  });

  if (!chatId || !msg.message_id) return;

  // GROUP SETUP TEST
  
  // GROUP SETUP
  if (messageText === "/setup") {
    console.log("Group setup request received", {
      chat_id: chatId,
      sender_id: msg.sender_id
    });

    try {
      // دریافت اطلاعات واقعی فرستنده از روبیکا
      const result = await rubika("getChatMember", {
        chat_id: chatId,
        user_id: msg.sender_id
      });

      const member = result.chat_member;

      // بررسی هویت و نقش کاربر
      if (
        !member ||
        member.user_id !== msg.sender_id ||
        !["Creator", "Admin"].includes(member.status)
      ) {
        await rubika("sendMessage", {
          chat_id: chatId,
          text:
            "⛔ فقط سازنده یا مدیر گروه اجازه ثبت VODKA BOT را دارد.",
          reply_to_message_id: msg.message_id
        });

        console.log("Group setup denied");
        return;
      }

      // دریافت تنظیمات قبلی
      const groups = await loadGroupSettings();

      if (
        !groups ||
        typeof groups !== "object" ||
        Array.isArray(groups)
      ) {
        throw new Error("Invalid group settings database");
      }

      const existing = groups[chatId] || {};
      const now = new Date().toISOString();

      // ثبت گروه بدون پاک کردن تنظیمات قبلی
      groups[chatId] = {
        ...existing,
        group_id: chatId,
        setup_by: msg.sender_id,
        setup_by_role: member.status,
        registered_at: existing.registered_at || now,
        updated_at: now,
        status: "registered",
        channel_id: existing.channel_id || null,
        channel_link: existing.channel_link || null,
        force_subscription:
          existing.force_subscription === true
      };

      // ذخیره در JSONBin
      await saveGroupSettings(groups);

      console.log("Group registered successfully", {
        chat_id: chatId,
        setup_by_role: member.status
      });

      await rubika("sendMessage", {
        chat_id: chatId,
        text:
          "👑 ثبت گروه با موفقیت انجام شد!\n\n" +
          "نام ربات: VODKA BOT\n" +
          "وضعیت: ثبت‌شده در دیتابیس\n" +
          "نقش ثبت‌کننده: " + member.status + "\n\n" +
          "مرحله بعد: تنظیم کانال اختصاصی گروه در پنل مدیریت.",
        reply_to_message_id: msg.message_id
      });

    } catch (error) {
      console.error(
        "Group setup failed:",
        error.message
      );

      try {
        await rubika("sendMessage", {
          chat_id: chatId,
          text:
            "⚠️ ثبت گروه ناموفق بود.\n" +
            "لطفاً اتصال دیتابیس و لاگ سرور را بررسی کنیم.",
          reply_to_message_id: msg.message_id
        });
      } catch (replyError) {
        console.error(
          "Setup error reply failed:",
          replyError.message
        );
      }
    }

    return;
  }
 
        
  }

  // NORMAL BOT REPLY
  if (
    messageText === "بات" ||
    messageText === "/start"
  ) {
    try {
      await rubika("sendMessage", {
        chat_id: chatId,
        text:
          "سلام! 👑\n" +
          "VODKA BOT فعاله و آماده خدمته.",
        reply_to_message_id: msg.message_id
      });

      console.log("Reply sent successfully");

    } catch (error) {
      console.error(
        "Reply error:",
        error.message
      );
    }
  }
}

// --------------------
// POLLING
// --------------------

async function runPollingLoop() {
  if (pollingLoopRunning || !TOKEN) return;

  pollingLoopRunning = true;

  console.log(
    "VODKA BOT polling loop started"
  );

  try {
    while (pollingEnabled) {
      try {
        const payload = {
          limit: 10
        };

        if (offsetId) {
          payload.offset_id = offsetId;
        }

        const result = await rubika(
          "getUpdates",
          payload
        );

        const updates = Array.isArray(result.updates)
          ? result.updates
          : [];

        for (const update of updates) {
          if (!pollingEnabled) break;

          try {
            await handleMessage(update);

          } catch (error) {
            console.error(
              "Update handling failed:",
              error.message
            );
          }
        }

        if (result.next_offset_id) {
          offsetId = result.next_offset_id;
        }

        lastPollingError = null;

        if (updates.length === 0) {
          await sleep(1500);
        }

      } catch (error) {
        lastPollingError = error.message;

        console.error(
          "Polling error:",
          error.message
        );

        await sleep(5000);
      }
    }

  } finally {
    pollingLoopRunning = false;

    console.log(
      "VODKA BOT polling loop stopped"
    );

    if (pollingEnabled) {
      void runPollingLoop();
    }
  }
}

// --------------------
// START / STOP CONTROL
// --------------------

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

// --------------------
// JSONBIN DATABASE
// --------------------

function checkJsonBinConfig() {
  if (!JSONBIN_BIN_ID || !JSONBIN_ACCESS_KEY) {
    throw new Error(
      "JSONBIN_BIN_ID or JSONBIN_ACCESS_KEY is missing"
    );
  }
}

async function jsonBinRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(15000)
  });

  const rawText = await response.text();

  let data;

  try {
    data = rawText
      ? JSON.parse(rawText)
      : {};

  } catch {
    data = {
      message: rawText
    };
  }

  if (!response.ok) {
    const detail =
      data.message ||
      data.error ||
      rawText ||
      response.statusText;

    throw new Error(
      `JSONBin HTTP ${response.status}: ${String(detail).slice(0, 500)}`
    );
  }

  return data;
}

async function loadGroupSettings() {
  checkJsonBinConfig();

  const url =
    `${JSONBIN_API}/b/${JSONBIN_BIN_ID}/latest`;

  const data = await jsonBinRequest(url, {
    method: "GET",
    headers: {
      "X-Access-Key": JSONBIN_ACCESS_KEY
    }
  });

  return (
    data.record &&
    data.record.groups
  ) || {};
}

async function saveGroupSettings(groups) {
  checkJsonBinConfig();

  const url =
    `${JSONBIN_API}/b/${JSONBIN_BIN_ID}`;

  return jsonBinRequest(url, {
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

// --------------------
// DATABASE TEST
// --------------------

app.get(
  "/test-jsonbin",
  requireControlSecret,
  async (req, res) => {
    try {
      const groups = await loadGroupSettings();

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

// --------------------
// SERVER START
// --------------------

app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `VODKA BOT server started on port ${PORT}`
  );

  console.log(
    "Bot polling is initially stopped."
  );
});
