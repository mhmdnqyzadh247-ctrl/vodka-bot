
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

// --------------------
// CORS
// --------------------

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

  const response = await fetch(
    `${API}/${TOKEN}/${method}`,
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
// SECURITY
// --------------------

function hashPairCode(code) {
  return crypto
    .createHash("sha256")
    .update(String(code))
    .digest("hex");
}

function isRubikaLink(value) {
  try {
    const url = new URL(value);

    return (
      url.protocol === "https:" &&
      (
        url.hostname === "rubika.ir" ||
        url.hostname === "www.rubika.ir"
      ) &&
      url.pathname.length > 1
    );
  } catch {
    return false;
  }
}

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
// JSONBIN DATABASE
// --------------------

function checkJsonBinConfig() {
  if (!JSONBIN_BIN_ID || !JSONBIN_ACCESS_KEY) {
    throw new Error("JSONBin configuration is missing");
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
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = { message: rawText };
  }

  if (!response.ok) {
    throw new Error(
      `JSONBin HTTP ${response.status}: ${
        data.message || data.error || response.statusText
      }`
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

  const groups = data.record?.groups || {};

  if (
    typeof groups !== "object" ||
    Array.isArray(groups)
  ) {
    throw new Error("Invalid groups database");
  }

  return groups;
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
// GROUP PAIRING ATTEMPT LIMIT
// --------------------

const pairAttempts = new Map();

function registerFailedAttempt(ip) {
  const now = Date.now();

  let attempt = pairAttempts.get(ip);

  if (!attempt || attempt.expires <= now) {
    attempt = {
      count: 0,
      expires: now + 10 * 60 * 1000
    };
  }

  attempt.count++;
  pairAttempts.set(ip, attempt);

  return attempt;
}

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

  if (!chatId || !msg.message_id || !msg.sender_id) {
    return;
  }

  // --------------------
  // GROUP SETUP
  // --------------------

  if (messageText === "/setup") {
    try {
      const result = await rubika("getChatMember", {
        chat_id: chatId,
        user_id: msg.sender_id
      });

      const member = result.chat_member;

      if (
        !member ||
        member.user_id !== msg.sender_id ||
        !["Creator", "Admin"].includes(member.status)
      ) {
        await rubika("sendMessage", {
          chat_id: chatId,
          text: "⛔ فقط سازنده یا مدیر گروه اجازه ثبت ربات را دارد.",
          reply_to_message_id: msg.message_id
        });

        return;
      }

      const groups = await loadGroupSettings();
      const existing = groups[chatId] || {};

      const pairCode = crypto
        .randomInt(10000000, 100000000)
        .toString();

      const now = new Date().toISOString();

      groups[chatId] = {
        ...existing,
        group_id: chatId,
        setup_by: msg.sender_id,
        setup_by_role: member.status,
        registered_at: existing.registered_at || now,
        updated_at: now,
        status: "registered",
        pair_code_hash: hashPairCode(pairCode),
        pair_code_expires: Date.now() + 10 * 60 * 1000,
        pending_group_link: null,
        pending_channel_link: null,
        pending_settings_expires: null
      };

      await saveGroupSettings(groups);

      await rubika("sendMessage", {
        chat_id: chatId,
        text:
          "👑 VODKA BOT\n\n" +
          "گروه با موفقیت ثبت شد.\n\n" +
          "کد اتصال پنل:\n" +
          pairCode +
          "\n\nاعتبار کد: ۱۰ دقیقه\n" +
          "کد را فقط در پنل رسمی خود وارد کنید.\n\n" +
          "پس از ثبت لینک‌ها در پنل، برای تأیید نهایی دستور زیر را بفرستید:\n" +
          "/confirmsettings",
        reply_to_message_id: msg.message_id
      });

      console.log("Group setup completed", {
        chat_id: chatId,
        role: member.status
      });

    } catch (error) {
      console.error("Group setup error:", error.message);

      try {
        await rubika("sendMessage", {
          chat_id: chatId,
          text: "⚠️ ثبت گروه ناموفق بود. لطفاً بعداً دوباره تلاش کنید.",
          reply_to_message_id: msg.message_id
        });
      } catch (replyError) {
        console.error("Setup reply error:", replyError.message);
      }
    }

    return;
  }

  // --------------------
  // CONFIRM GROUP SETTINGS
  // --------------------

  if (messageText === "/confirmsettings") {
    try {
      const groups = await loadGroupSettings();
      const group = groups[chatId];

      if (!group || !group.pending_group_link || !group.pending_channel_link) {
        await rubika("sendMessage", {
          chat_id: chatId,
          text: "⚠️ تنظیمات در انتظار تأیید پیدا نشد.",
          reply_to_message_id: msg.message_id
        });

        return;
      }

      if (
        Number(group.pending_settings_expires) <= Date.now()
      ) {
        await rubika("sendMessage", {
          chat_id: chatId,
          text: "⌛ مهلت تأیید تنظیمات تمام شده است. دوباره /setup را اجرا کنید.",
          reply_to_message_id: msg.message_id
        });

        return;
      }

      const result = await rubika("getChatMember", {
        chat_id: chatId,
        user_id: msg.sender_id
      });

      const member = result.chat_member;

      if (
        !member ||
        member.user_id !== msg.sender_id ||
        !["Creator", "Admin"].includes(member.status) ||
        msg.sender_id !== group.setup_by
      ) {
        await rubika("sendMessage", {
          chat_id: chatId,
          text: "⛔ فقط همان مدیر ثبت‌کننده گروه می‌تواند تنظیمات را تأیید کند.",
          reply_to_message_id: msg.message_id
        });

        return;
      }

      groups[chatId] = {
        ...group,
        group_link: group.pending_group_link,
        channel_link: group.pending_channel_link,
        channel_id: null,
        force_subscription: false,
        pending_group_link: null,
        pending_channel_link: null,
        pending_settings_expires: null,
        status: "registered",
        updated_at: new Date().toISOString()
      };

      await saveGroupSettings(groups);

      await rubika("sendMessage", {
        chat_id: chatId,
        text:
          "👑 تنظیمات گروه با موفقیت تأیید و ذخیره شد.\n\n" +
          "وضعیت عضویت اجباری: غیرفعال\n" +
          "برای فعال‌سازی، ابتدا باید دسترسی‌های ربات بررسی شوند.",
        reply_to_message_id: msg.message_id
      });

      console.log("Group settings confirmed", {
        chat_id: chatId,
        manager_id: msg.sender_id
      });

    } catch (error) {
      console.error("Settings confirmation error:", error.message);

      await rubika("sendMessage", {
        chat_id: chatId,
        text: "⚠️ تأیید تنظیمات ناموفق بود.",
        reply_to_message_id: msg.message_id
      }).catch(() => {});
    }

    return;
  }

  // --------------------
  // NORMAL BOT REPLY
  // --------------------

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
      console.error("Reply error:", error.message);
    }
  }
}

// --------------------
// GROUP SETTINGS API
// --------------------

app.post("/group-settings", async (req, res) => {
  const ip = req.ip || "unknown";
  const now = Date.now();

  try {
    let attempt = pairAttempts.get(ip);

    if (attempt && attempt.expires <= now) {
      pairAttempts.delete(ip);
      attempt = null;
    }

    if (attempt && attempt.count >= 5) {
      return res.status(429).json({
        status: "error",
        message: "تعداد تلاش بیش از حد مجاز است. ۱۰ دقیقه بعد تلاش کنید."
      });
    }

    const code = String(req.body.code || "").trim();
    const groupLink = String(req.body.group_link || "").trim();
    const channelLink = String(req.body.channel_link || "").trim();

    if (!/^\d{8}$/.test(code)) {
      registerFailedAttempt(ip);

      return res.status(400).json({
        status: "error",
        message: "کد اتصال باید ۸ رقم باشد."
      });
    }

    if (
      !isRubikaLink(groupLink) ||
      !isRubikaLink(channelLink)
    ) {
      return res.status(400).json({
        status: "error",
        message: "لینک گروه یا کانال روبیکا معتبر نیست."
      });
    }

    const groups = await loadGroupSettings();
    const codeHash = hashPairCode(code);

    const groupId = Object.keys(groups).find(id => {
      const group = groups[id] || {};

      return (
        group.pair_code_hash === codeHash &&
        Number(group.pair_code_expires) > now
      );
    });

    if (!groupId) {
      registerFailedAttempt(ip);

      return res.status(401).json({
        status: "error",
        message: "کد اتصال نامعتبر یا منقضی شده است."
      });
    }

    const group = groups[groupId];

    groups[groupId] = {
      ...group,
      pending_group_link: groupLink,
      pending_channel_link: channelLink,
      pending_settings_expires: now + 10 * 60 * 1000,
      pair_code_hash: null,
      pair_code_expires: null,
      updated_at: new Date().toISOString()
    };

    await saveGroupSettings(groups);

    pairAttempts.delete(ip);

    return res.json({
      status: "success",
      message: "لینک‌ها ثبت موقت شدند. برای تأیید نهایی، مدیر ثبت‌کننده باید دستور /confirmsettings را در گروه بفرستد."
    });

  } catch (error) {
    console.error("Group settings error:", error.message);

    return res.status(500).json({
      status: "error",
      message: "ذخیره تنظیمات ناموفق بود."
    });
  }
});

// --------------------
// POLLING
// --------------------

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

        const updates = Array.isArray(result.updates)
          ? result.updates
          : [];

        for (const update of updates) {
          if (!pollingEnabled) break;

          try {
            await handleMessage(update);
          } catch (error) {
            console.error("Update handling failed:", error.message);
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

        console.error("Polling error:", error.message);

        await sleep(5000);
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
    console.error("Rubika test failed:", error.message);

    res.status(502).json({
      status: "error",
      message: "اتصال به روبیکا ناموفق بود."
    });
  }
});

// --------------------
// START / STOP CONTROL
// --------------------

app.post(
  "/control/start",
  requireControlSecret,
  (req, res) => {
    console.log("Control start requested", {
      time: new Date().toISOString()
    });

    if (!TOKEN) {
      return res.status(503).json({
        status: "error",
        message: "Token missing"
      });
    }

    pollingEnabled = true;
    lastPollingError = null;

    console.log("Polling enabled by control request");

    if (!pollingLoopRunning) {
      void runPollingLoop();
    }

    return res.json({
      status: "success",
      botEnabled: true,
      polling: "starting",
      message: "درخواست فعال‌سازی ربات ثبت شد."
    });
  }
);

app.post(
  "/control/stop",
  requireControlSecret,
  (req, res) => {
    console.log("Control stop requested", {
      time: new Date().toISOString()
    });

    pollingEnabled = false;

    return res.json({
      status: "success",
      botEnabled: false,
      message: "درخواست توقف ربات ثبت شد."
    });
  }
);

// --------------------
// DATABASE TEST
// --------------------

async function databaseTestHandler(req, res) {
  try {
    const groups = await loadGroupSettings();

    console.log("Database test succeeded", {
      groupsCount: Object.keys(groups).length,
      time: new Date().toISOString()
    });

    return res.json({
      status: "success",
      message: "JSONBin connected successfully",
      groupsCount: Object.keys(groups).length
    });

  } catch (error) {
    console.error("JSONBin test failed:", error.message);

    return res.status(500).json({
      status: "error",
      message: "آزمایش دیتابیس ناموفق بود."
    });
  }
}

app.get(
  "/test-jsonbin",
  requireControlSecret,
  databaseTestHandler
);

app.post(
  "/test-jsonbin",
  requireControlSecret,
  databaseTestHandler
);

// --------------------
// SERVER START
// --------------------

app.listen(PORT, "0.0.0.0", () => {
  console.log(`VODKA BOT server started on port ${PORT}`);
  console.log("Bot polling is initially stopped.");
  console.log("Status endpoint: /status");
  console.log("Database test endpoint: /test-jsonbin");
});
