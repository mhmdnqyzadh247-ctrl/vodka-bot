
"use strict";

const express = require("express");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const TOKEN = process.env.RUBIKA_TOKEN || "";
const BIN_ID = process.env.JSONBIN_BIN_ID || "";
const BIN_KEY = process.env.JSONBIN_ACCESS_KEY || "";
const OWNER_USERNAME = cleanUsername(process.env.OWNER_USERNAME || "");

const RUBIKA_API = "https://botapi.rubika.ir/v3";
const JSONBIN_API = "https://api.jsonbin.io/v3/b";

function cleanUsername(value) {
  return String(value || "").trim().toLowerCase()
    .replace(/[^a-z0-9_.-]/g, "").slice(0, 30);
}

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("hex");
}

function hash(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) {
    return false;
  }

  const x = Buffer.from(a);
  const y = Buffer.from(b);

  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function validPassword(value) {
  return typeof value === "string" &&
    value.length >= 10 && value.length <= 128;
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt,
    active: user.active
  };
}

function emptyDatabase() {
  return {
    users: [],
    sessions: [],
    groups: [],
    pairings: [],
    audit: [],
    settings: {
      botEnabled: true,
      pollingEnabled: true,
      autoReplyEnabled: false,
      autoReplyText: "پیام شما دریافت شد. 👑",
      ownerRecoveryCompleted: false,
      rubikaOffsetId: null
    }
  };
}

// --------------------------------------------------
// CORS
// --------------------------------------------------

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const allowed = [
    "https://appassets.androidplatform.net",
    "null"
  ];

  if (!origin || allowed.includes(origin)) {
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
    }

    res.setHeader("Vary", "Origin");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Group-Token"
    );
    res.setHeader(
      "Access-Control-Allow-Methods",
      "GET, POST, PATCH, DELETE, OPTIONS"
    );
  }

  if (req.method === "OPTIONS") {
    return res.sendStatus(204);
  }

  next();
});

app.use("/panel", express.static(path.join(__dirname, "panel")));

// --------------------------------------------------
// DATABASE
// --------------------------------------------------

let database = emptyDatabase();
let databaseReady = false;
let writeQueue = Promise.resolve();

async function loadDatabase() {
  if (!BIN_ID || !BIN_KEY) {
    throw new Error(
      "JSONBIN_BIN_ID یا JSONBIN_ACCESS_KEY تنظیم نشده است."
    );
  }

  const response = await fetch(
    `${JSONBIN_API}/${BIN_ID}/latest`,
    {
      headers: { "X-Access-Key": BIN_KEY },
      signal: AbortSignal.timeout(20000)
    }
  );

  const body = await response.text();

  if (!response.ok) {
    throw new Error(
      `خطای JSONBin (${response.status}): ${body.slice(0, 300)}`
    );
  }

  let result;

  try {
    result = JSON.parse(body);
  } catch {
    throw new Error("پاسخ JSONBin معتبر نیست.");
  }

  const record = result.record || {};
  database = { ...emptyDatabase(), ...record };

  let changed = false;

  for (const key of [
    "users",
    "sessions",
    "pairings",
    "audit"
  ]) {
    if (!Array.isArray(database[key])) {
      database[key] = [];
      changed = true;
    }
  }

  // Preserve and migrate existing groups.
  const oldGroups = database.groups;
  let entries = [];

  if (Array.isArray(oldGroups)) {
    entries = oldGroups.map((g, i) => [String(i), g]);
  } else if (oldGroups && typeof oldGroups === "object") {
    entries = Object.entries(oldGroups);
    changed = true;
  } else {
    changed = true;
  }

  database.groups = entries.map(([key, oldGroup]) => {
    const group =
      oldGroup && typeof oldGroup === "object" ? oldGroup : {};

    const members = Array.isArray(group.members)
      ? group.members.filter(m => m && typeof m === "object" && m.userId)
      : [];

    const normalized = {
      ...group,
      id: group.id || group.group_id || key,
      groupId: group.groupId || group.group_id || key,
      title: group.title || group.name || "گروه روبیکا",
      groupLink: group.groupLink || group.group_link || "",
      channelLink: group.channelLink || group.channel_link || "",
      channelId: group.channelId || group.channel_id || null,
      forceSubscription:
        group.forceSubscription ??
        group.force_subscription ??
        false,
      enabled: group.enabled !== false,
      members
    };

    if (JSON.stringify(group) !== JSON.stringify(normalized)) {
      changed = true;
    }

    return normalized;
  });

  if (!database.settings || typeof database.settings !== "object") {
    database.settings = emptyDatabase().settings;
    changed = true;
  }

  const defaults = emptyDatabase().settings;

  for (const [key, value] of Object.entries(defaults)) {
    if (typeof database.settings[key] !== typeof value) {
      database.settings[key] = value;
      changed = true;
    }
  }

  // Initial owner promotion using OWNER_USERNAME.
  const owner =
    !database.settings.ownerRecoveryCompleted && OWNER_USERNAME
      ? database.users.find(
          u => cleanUsername(u.username) === OWNER_USERNAME
        )
      : null;

  if (owner) {
    if (owner.role !== "owner") {
      owner.role = "owner";
      changed = true;
    }

    for (const group of database.groups) {
      if (!group.members.some(m => m.userId === owner.id)) {
        group.members.push({
          userId: owner.id,
          role: "manager",
          tokenHash: null
        });
        changed = true;
      }
    }
  }

  // Remove expired sessions.
  const oldSessionCount = database.sessions.length;

  database.sessions = database.sessions.filter(
    s => s && s.expiresAt > Date.now()
  );

  if (oldSessionCount !== database.sessions.length) {
    changed = true;
  }

  // Remove expired pairing codes.
  const oldPairingCount = database.pairings.length;

  database.pairings = database.pairings.filter(
    p => p && p.expiresAt > Date.now() && !p.used
  );

  if (oldPairingCount !== database.pairings.length) {
    changed = true;
  }

  if (changed) {
    await saveDatabase();
  }

  databaseReady = true;

  console.log(
    "Database loaded. Users:",
    database.users.length,
    "Groups:",
    database.groups.length
  );
}

function saveDatabase() {
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    if (!BIN_ID || !BIN_KEY) {
      throw new Error("تنظیمات JSONBin موجود نیست.");
    }

    const snapshot = JSON.stringify(database);

    const response = await fetch(
      `${JSONBIN_API}/${BIN_ID}`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-Access-Key": BIN_KEY
        },
        body: snapshot,
        signal: AbortSignal.timeout(20000)
      }
    );

    const text = await response.text();

    if (!response.ok) {
      throw new Error(
        `خطای ذخیره JSONBin (${response.status}): ${text.slice(0, 500)}`
      );
    }
  });

  return writeQueue;
}

// --------------------------------------------------
// PUBLIC HEALTH AND STATUS
// --------------------------------------------------

let lastUpdateAt = null;
let lastError = null;
let pollingEnabled = false;
let pollingRunning = false;
let pollingTask = null;

app.get("/", (req, res) => {
  res.json({
    ok: true,
    service: "VODKA BOT ROYAL EDITION",
    status: "running"
  });
});

app.get("/status", (req, res) => {
  res.json({
    ok: true,
    service: "ربات ودکا - نسخه سلطنتی",
    databaseReady,
    tokenConfigured: Boolean(TOKEN),
    botEnabled: database.settings.botEnabled,
    pollingEnabled,
    pollingRunning,
    lastUpdateAt,
    lastError,
    uptime: process.uptime()
  });
});

app.get("/test-jsonbin", async (req, res) => {
  try {
    if (!BIN_ID || !BIN_KEY) {
      return res.status(503).json({
        ok: false,
        message: "تنظیمات JSONBin موجود نیست."
      });
    }

    const response = await fetch(
      `${JSONBIN_API}/${BIN_ID}/latest`,
      {
        headers: { "X-Access-Key": BIN_KEY },
        signal: AbortSignal.timeout(15000)
      }
    );

    const body = await response.text();

    res.status(response.ok ? 200 : 502).json({
      ok: response.ok,
      status: response.status,
      databaseReady,
      message: response.ok
        ? "اتصال JSONBin برقرار است."
        : body.slice(0, 300)
    });
  } catch (error) {
    res.status(502).json({
      ok: false,
      message: error.message
    });
  }
});

// All remaining API routes require a loaded database.
function requireDatabase(req, res, next) {
  if (!databaseReady) {
    return res.status(503).json({
      ok: false,
      message: "پایگاه داده هنوز آماده نیست."
    });
  }

  next();
}

app.use(requireDatabase);

// --------------------------------------------------
// RATE LIMITING
// --------------------------------------------------

const attempts = new Map();

function rateLimit(key, max = 8, windowMs = 10 * 60 * 1000) {
  const now = Date.now();
  const old = attempts.get(key);

  if (!old || now - old.start > windowMs) {
    attempts.set(key, {
      start: now,
      count: 1
    });

    return true;
  }

  old.count++;

  return old.count <= max;
}

// Periodically clean expired rate-limit entries.
setInterval(() => {
  const now = Date.now();

  for (const [key, value] of attempts.entries()) {
    if (now - value.start > 60 * 60 * 1000) {
      attempts.delete(key);
    }
  }
}, 30 * 60 * 1000).unref();

// --------------------------------------------------
// PASSWORDS AND AUDIT
// --------------------------------------------------

function passwordHash(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(
      password,
      salt,
      210000,
      64,
      "sha512",
      (error, derived) => {
        if (error) return reject(error);
        resolve(derived.toString("hex"));
      }
    );
  });
}

function audit(action, userId, details = {}) {
  database.audit.unshift({
    id: randomToken(8),
    action,
    userId: userId || null,
    details,
    at: Date.now()
  });

  database.audit = database.audit.slice(0, 500);
}

// --------------------------------------------------
// AUTHENTICATION AND SESSIONS
// --------------------------------------------------

async function createSession(user) {
  const token = randomToken(32);

  database.sessions = database.sessions.filter(
    s => s.userId !== user.id || s.expiresAt > Date.now()
  );

  database.sessions.push({
    id: randomToken(12),
    userId: user.id,
    tokenHash: hash(token),
    createdAt: Date.now(),
    expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000
  });

  await saveDatabase();

  return {
    token,
    user: publicUser(user)
  };
}

function authenticate(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ")
    ? header.slice(7)
    : "";

  if (!token) {
    return res.status(401).json({
      ok: false,
      message: "ابتدا وارد حساب شوید."
    });
  }

  const session = database.sessions.find(s =>
    safeEqual(s.tokenHash, hash(token)) &&
    s.expiresAt > Date.now()
  );

  if (!session) {
    return res.status(401).json({
      ok: false,
      message: "نشست نامعتبر یا منقضی شده است."
    });
  }

  const user = database.users.find(
    u => u.id === session.userId && u.active
  );

  if (!user) {
    return res.status(403).json({
      ok: false,
      message: "این حساب فعال نیست."
    });
  }

  req.user = user;
  req.session = session;

  next();
}

function ownerOnly(req, res, next) {
  if (req.user.role !== "owner") {
    return res.status(403).json({
      ok: false,
      message: "دسترسی مالک لازم است."
    });
  }

  next();
}

// --------------------------------------------------
// OWNER RECOVERY
// --------------------------------------------------

app.post("/owner/recover", async (req, res) => {
  const recoveryKey = process.env.OWNER_RECOVERY_KEY || "";

  if (!rateLimit(
    "owner-recovery:" + (req.ip || "unknown"),
    3
  )) {
    return res.status(429).json({
      ok: false,
      message: "تعداد تلاش‌ها بیش از حد مجاز است."
    });
  }

  if (
    !recoveryKey ||
    !safeEqual(String(req.body.recoveryKey || ""), recoveryKey)
  ) {
    return res.status(403).json({
      ok: false,
      message: "کلید بازیابی معتبر نیست."
    });
  }

  if (database.settings.ownerRecoveryCompleted) {
    return res.status(409).json({
      ok: false,
      message: "بازیابی مالک قبلاً انجام شده است."
    });
  }

  try {
    const username = cleanUsername(req.body.username);
    const password = req.body.password;

    if (username.length < 3 || !validPassword(password)) {
      return res.status(400).json({
        ok: false,
        message: "نام کاربری حداقل ۳ حرف و رمز حداقل ۱۰ کاراکتر باشد."
      });
    }

    const previous = structuredClone(database);

    const salt = randomToken(16);
    const passHash = await passwordHash(password, salt);

    let user = database.users.find(
      u => u.username === username
    );

    if (!user) {
      user = {
        id: randomToken(12),
        username,
        salt,
        passwordHash: passHash,
        role: "user",
        active: true,
        createdAt: Date.now()
      };

      database.users.push(user);
    }

    const formerOwnerIds = new Set(
      database.users
        .filter(u => u.role === "owner")
        .map(u => u.id)
    );

    for (const old of database.users) {
      if (old.role === "owner") {
        old.role = "user";
      }
    }

    user.username = username;
    user.salt = salt;
    user.passwordHash = passHash;
    user.role = "owner";
    user.active = true;

    database.sessions = database.sessions.filter(
      s => s.userId !== user.id &&
        !formerOwnerIds.has(s.userId)
    );

    for (const group of database.groups) {
      if (!group.members.some(m => m.userId === user.id)) {
        group.members.push({
          userId: user.id,
          role: "manager",
          tokenHash: null
        });
      }
    }

    database.settings.ownerRecoveryCompleted = true;

    audit("owner_recovered", user.id);

    try {
      await saveDatabase();
    } catch (error) {
      database = previous;
      throw error;
    }

    res.json({
      ok: true,
      message: "مالک جدید با موفقیت تنظیم شد."
    });
  } catch (error) {
    console.error("Owner recovery:", error.message);

    res.status(500).json({
      ok: false,
      message: "بازیابی ذخیره نشد. سرور را بررسی کنید."
    });
  }
});

// --------------------------------------------------
// REGISTER
// --------------------------------------------------

app.post("/auth/register", async (req, res) => {
  try {
    const username = cleanUsername(req.body.username);
    const password = req.body.password;

    if (username.length < 3 || !validPassword(password)) {
      return res.status(400).json({
        ok: false,
        message: "نام کاربری حداقل ۳ حرف و رمز عبور حداقل ۱۰ کاراکتر باشد."
      });
    }

    if (!rateLimit("register:" + (req.ip || "unknown"), 5)) {
      return res.status(429).json({
        ok: false,
        message: "تعداد درخواست‌ها زیاد است."
      });
    }

    if (database.users.some(u => u.username === username)) {
      return res.status(409).json({
        ok: false,
        message: "این نام کاربری قبلاً ثبت شده است."
      });
    }

    const salt = randomToken(16);
    const passHash = await passwordHash(password, salt);

    const isOwner =
      !database.settings.ownerRecoveryCompleted &&
      OWNER_USERNAME &&
      username === OWNER_USERNAME;

    const user = {
      id: randomToken(12),
      username,
      salt,
      passwordHash: passHash,
      role: isOwner ? "owner" : "user",
      active: true,
      createdAt: Date.now()
    };

    database.users.push(user);
    audit("register", user.id);

    const result = await createSession(user);

    res.status(201).json({
      ok: true,
      ...result
    });
  } catch (error) {
    console.error("Register:", error.message);

    res.status(500).json({
      ok: false,
      message: "خطا در ثبت‌نام."
    });
  }
});

// --------------------------------------------------
// LOGIN
// --------------------------------------------------

app.post("/auth/login", async (req, res) => {
  try {
    const username = cleanUsername(req.body.username);
    const password = req.body.password || "";

    if (!rateLimit("login:" + (req.ip || "unknown"), 10)) {
      return res.status(429).json({
        ok: false,
        message: "تلاش‌های ورود بیش از حد مجاز است."
      });
    }

    const user = database.users.find(
      u => u.username === username
    );

    if (!user || !user.active) {
      return res.status(401).json({
        ok: false,
        message: "نام کاربری یا رمز عبور اشتباه است."
      });
    }

    const check = await passwordHash(password, user.salt);

    if (!safeEqual(check, user.passwordHash)) {
      return res.status(401).json({
        ok: false,
        message: "نام کاربری یا رمز عبور اشتباه است."
      });
    }

    const result = await createSession(user);

    audit("login", user.id);
    await saveDatabase();

    res.json({
      ok: true,
      ...result
    });
  } catch (error) {
    console.error("Login:", error.message);

    res.status(500).json({
      ok: false,
      message: "خطا در ورود."
    });
  }
});

// Current user.
app.get("/auth/me", authenticate, (req, res) => {
  res.json({
    ok: true,
    user: publicUser(req.user)
  });
});

// Logout.
app.post("/auth/logout", authenticate, async (req, res) => {
  try {
    database.sessions = database.sessions.filter(
      s => s.id !== req.session.id
    );

    await saveDatabase();

    res.json({
      ok: true,
      message: "از حساب خارج شدید."
    });
  } catch (error) {
    res.status(500).json({
      ok: false,
      message: "خطا در خروج از حساب."
    });
  }
});

// Change own password.
app.post("/auth/change-password", authenticate, async (req, res) => {
  try {
    const currentPassword = req.body.currentPassword || "";
    const newPassword = req.body.newPassword || "";

    if (!validPassword(newPassword)) {
      return res.status(400).json({
        ok: false,
        message: "رمز جدید باید حداقل ۱۰ و حداکثر ۱۲۸ کاراکتر باشد."
      });
    }

    const check = await passwordHash(
      currentPassword,
      req.user.salt
    );

    if (!safeEqual(check, req.user.passwordHash)) {
      return res.status(401).json({
        ok: false,
        message: "رمز فعلی اشتباه است."
      });
    }

    const previous = structuredClone(database);

    const salt = randomToken(16);

    req.user.salt = salt;
    req.user.passwordHash = await passwordHash(newPassword, salt);

    // Invalidate all other sessions.
    database.sessions = database.sessions.filter(
      s => s.userId !== req.user.id ||
        s.id === req.session.id
    );

    audit("password_changed", req.user.id);

    try {
      await saveDatabase();
    } catch (error) {
      database = previous;
      throw error;
    }

    res.json({
      ok: true,
      message: "رمز عبور تغییر کرد."
    });
  } catch (error) {
    console.error("Password change:", error.message);

    res.status(500).json({
      ok: false,
      message: "تغییر رمز ذخیره نشد."
    });
  }
});

// User sessions.
app.get("/account/sessions", authenticate, (req, res) => {
  const sessions = database.sessions
    .filter(s => s.userId === req.user.id)
    .map(s => ({
      id: s.id,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      current: s.id === req.session.id
    }));

  res.json({
    ok: true,
    sessions
  });
});

// Revoke other sessions.
app.post(
  "/account/sessions/revoke-others",
  authenticate,
  async (req, res) => {
    try {
      database.sessions = database.sessions.filter(
        s => s.userId !== req.user.id ||
          s.id === req.session.id
      );

      await saveDatabase();

      res.json({
        ok: true,
        message: "نشست‌های دیگر لغو شدند."
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: "خطا در لغو نشست‌ها."
      });
    }
  }
);

// --------------------------------------------------
// GROUP ACCESS
// --------------------------------------------------

function userGroups(userId) {
  return database.groups.filter(
    g => Array.isArray(g.members) &&
      g.members.some(m => m.userId === userId)
  );
}

function findGroupAccess(user, groupId, groupToken) {
  const group = database.groups.find(
    g => g.id === groupId ||
      String(g.groupId) === String(groupId)
  );

  if (!group) return null;

  if (user.role === "owner") return group;

  const member = group.members.find(
    m => m.userId === user.id
  );

  if (!member) return null;

  if (!member.tokenHash) return group;

  return groupToken &&
    safeEqual(member.tokenHash, hash(groupToken))
      ? group
      : null;
}

// User's groups.
app.get("/account/groups", authenticate, (req, res) => {
  const groups = userGroups(req.user.id).map(g => ({
    id: g.id,
    groupId: g.groupId,
    title: g.title,
    groupLink: g.groupLink,
    channelLink: g.channelLink,
    forceSubscription: g.forceSubscription,
    enabled: g.enabled
  }));

  res.json({
    ok: true,
    groups
  });
});

// Generate 8-digit pairing code.
app.post("/account/groups/pair", authenticate, async (req, res) => {
  try {
    const code = String(
      crypto.randomInt(10000000, 100000000)
    );

    database.pairings = database.pairings.filter(
      p => p.userId !== req.user.id
    );

    database.pairings.push({
      code,
      userId: req.user.id,
      expiresAt: Date.now() + 10 * 60 * 1000,
      used: false
    });

    await saveDatabase();

    res.json({
      ok: true,
      code,
      expiresIn: 600
    });
  } catch (error) {
    res.status(500).json({
      ok: false,
      message: "ساخت کد اتصال انجام نشد."
    });
  }
});

// Get group settings.
app.get("/panel/group/:id", authenticate, (req, res) => {
  const group = findGroupAccess(
    req.user,
    req.params.id,
    req.headers["x-group-token"]
  );

  if (!group) {
    return res.status(404).json({
      ok: false,
      message: "گروه پیدا نشد یا دسترسی ندارید."
    });
  }

  res.json({
    ok: true,
    group: {
      id: group.id,
      groupId: group.groupId,
      title: group.title,
      groupLink: group.groupLink,
      channelLink: group.channelLink,
      channelId: group.channelId,
      forceSubscription: group.forceSubscription,
      enabled: group.enabled
    }
  });
});

// Update group settings.
app.patch("/panel/group/:id", authenticate, async (req, res) => {
  try {
    const group = findGroupAccess(
      req.user,
      req.params.id,
      req.headers["x-group-token"]
    );

    if (!group) {
      return res.status(404).json({
        ok: false,
        message: "گروه پیدا نشد یا دسترسی ندارید."
      });
    }

    const member = group.members.find(
      m => m.userId === req.user.id
    );

    if (
      req.user.role !== "owner" &&
      (!member || member.role !== "manager")
    ) {
      return res.status(403).json({
        ok: false,
        message: "فقط مدیر گروه می‌تواند تنظیمات را تغییر دهد."
      });
    }

    if (typeof req.body.title === "string") {
      group.title = req.body.title.trim().slice(0, 100);
    }

    if (typeof req.body.groupLink === "string") {
      group.groupLink = req.body.groupLink.trim().slice(0, 500);
    }

    if (typeof req.body.channelLink === "string") {
      group.channelLink = req.body.channelLink.trim().slice(0, 500);
    }

    if (
      typeof req.body.channelId === "string" ||
      req.body.channelId === null
    ) {
      group.channelId = req.body.channelId;
    }

    if (typeof req.body.forceSubscription === "boolean") {
      group.forceSubscription = req.body.forceSubscription;
    }

    if (
      typeof req.body.enabled === "boolean" &&
      req.user.role === "owner"
    ) {
      group.enabled = req.body.enabled;
    }

    audit("group_settings_updated", req.user.id, {
      groupId: group.id
    });

    await saveDatabase();

    res.json({
      ok: true,
      message: "تنظیمات گروه ذخیره شد.",
      group
    });
  } catch (error) {
    res.status(500).json({
      ok: false,
      message: "ذخیره تنظیمات انجام نشد."
    });
  }
});

// --------------------------------------------------
// OWNER DASHBOARD
// --------------------------------------------------

app.get(
  "/owner/overview",
  authenticate,
  ownerOnly,
  (req, res) => {
    res.json({
      ok: true,

      overview: {
        users: database.users.length,
        activeUsers: database.users.filter(u => u.active).length,
        blockedUsers: database.users.filter(u => !u.active).length,
        groups: database.groups.length,
        activeGroups: database.groups.filter(g => g.enabled).length,
        sessions: database.sessions.length,
        botEnabled: database.settings.botEnabled,
        pollingEnabled: database.settings.pollingEnabled,
        autoReplyEnabled: database.settings.autoReplyEnabled,
        lastUpdateAt,
        lastError
      },

      users: database.users.map(publicUser),

      groups: database.groups.map(g => ({
        id: g.id,
        groupId: g.groupId,
        title: g.title,
        enabled: g.enabled,
        members: g.members.length
      })),

      recentAudit: database.audit.slice(0, 100)
    });
  }
);

// Owner: block or activate a user.
app.patch(
  "/owner/users/:id",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      const user = database.users.find(
        u => u.id === req.params.id
      );

      if (!user) {
        return res.status(404).json({
          ok: false,
          message: "کاربر پیدا نشد."
        });
      }

      if (user.role === "owner") {
        return res.status(400).json({
          ok: false,
          message: "وضعیت مالک از این بخش قابل تغییر نیست."
        });
      }

      if (typeof req.body.active !== "boolean") {
        return res.status(400).json({
          ok: false,
          message: "وضعیت فعال بودن مشخص نشده است."
        });
      }

      user.active = req.body.active;

      if (!user.active) {
        database.sessions = database.sessions.filter(
          s => s.userId !== user.id
        );
      }

      audit(
        user.active ? "user_activated" : "user_blocked",
        req.user.id,
        { targetUserId: user.id }
      );

      await saveDatabase();

      res.json({
        ok: true,
        message: user.active
          ? "کاربر فعال شد."
          : "کاربر مسدود شد."
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: "تغییر وضعیت کاربر انجام نشد."
      });
    }
  }
);

// Owner: reset another user's password.
app.post(
  "/owner/users/:id/reset-password",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      const user = database.users.find(
        u => u.id === req.params.id
      );

      if (!user) {
        return res.status(404).json({
          ok: false,
          message: "کاربر پیدا نشد."
        });
      }

      if (user.role === "owner") {
        return res.status(400).json({
          ok: false,
          message: "رمز مالک از این بخش قابل تغییر نیست."
        });
      }

      const newPassword = req.body.newPassword;

      if (!validPassword(newPassword)) {
        return res.status(400).json({
          ok: false,
          message: "رمز جدید باید حداقل ۱۰ کاراکتر باشد."
        });
      }

      const previous = structuredClone(database);
      const salt = randomToken(16);

      user.salt = salt;
      user.passwordHash = await passwordHash(newPassword, salt);

      // Invalidate every existing session for this user.
      database.sessions = database.sessions.filter(
        s => s.userId !== user.id
      );

      audit("user_password_reset", req.user.id, {
        targetUserId: user.id
      });

      try {
        await saveDatabase();
      } catch (error) {
        database = previous;
        throw error;
      }

      res.json({
        ok: true,
        message: "رمز کاربر تغییر کرد و نشست‌های قبلی لغو شدند."
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: "تغییر رمز کاربر انجام نشد."
      });
    }
  }
);

// Owner: add a user to a group.
app.post(
  "/owner/groups/:id/members",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      const group = database.groups.find(
        g => g.id === req.params.id ||
          String(g.groupId) === String(req.params.id)
      );

      const user = database.users.find(
        u => u.id === req.body.userId
      );

      if (!group || !user) {
        return res.status(404).json({
          ok: false,
          message: "گروه یا کاربر پیدا نشد."
        });
      }

      if (!user.active) {
        return res.status(400).json({
          ok: false,
          message: "کاربر مسدود است."
        });
      }

      const existing = group.members.find(
        m => m.userId === user.id
      );

      if (existing) {
        existing.role = "manager";
      } else {
        group.members.push({
          userId: user.id,
          role: "manager",
          tokenHash: null
        });
      }

      audit("group_member_added", req.user.id, {
        groupId: group.id,
        targetUserId: user.id
      });

      await saveDatabase();

      res.json({
        ok: true,
        message: "کاربر به گروه اضافه شد."
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: "افزودن کاربر انجام نشد."
      });
    }
  }
);

// Owner: remove a user from a group.
app.delete(
  "/owner/groups/:id/members/:userId",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      const group = database.groups.find(
        g => g.id === req.params.id ||
          String(g.groupId) === String(req.params.id)
      );

      if (!group) {
        return res.status(404).json({
          ok: false,
          message: "گروه پیدا نشد."
        });
      }

      group.members = group.members.filter(
        m => m.userId !== req.params.userId
      );

      audit("group_member_removed", req.user.id, {
        groupId: group.id,
        targetUserId: req.params.userId
      });

      await saveDatabase();

      res.json({
        ok: true,
        message: "دسترسی کاربر از گروه برداشته شد."
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: "حذف دسترسی انجام نشد."
      });
    }
  }
);

// Owner: delete a group.
app.delete(
  "/owner/groups/:id",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      const index = database.groups.findIndex(
        g => g.id === req.params.id ||
          String(g.groupId) === String(req.params.id)
      );

      if (index === -1) {
        return res.status(404).json({
          ok: false,
          message: "گروه پیدا نشد."
        });
      }

      const group = database.groups[index];

      database.groups.splice(index, 1);

      audit("group_deleted", req.user.id, {
        groupId: group.id
      });

      await saveDatabase();

      res.json({
        ok: true,
        message: "گروه حذف شد."
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: "حذف گروه انجام نشد."
      });
    }
  }
);

// --------------------------------------------------
// OWNER BOT CONTROLS
// --------------------------------------------------

app.post(
  "/owner/control",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      const action = req.body.action;

      if (!["start", "stop"].includes(action)) {
        return res.status(400).json({
          ok: false,
          message: "دستور نامعتبر است."
        });
      }

      if (action === "start" && !TOKEN) {
        return res.status(503).json({
          ok: false,
          message: "توکن ربات در تنظیمات سرور موجود نیست."
        });
      }

      const previous = structuredClone(database);
      const enabled = action === "start";

      database.settings.botEnabled = enabled;
      database.settings.pollingEnabled = enabled;

      audit(
        enabled ? "bot_started" : "bot_stopped",
        req.user.id
      );

      try {
        await saveDatabase();
      } catch (error) {
        database = previous;
        throw error;
      }

      pollingEnabled = enabled;

      if (enabled) {
        startPolling();
      }

      res.json({
        ok: true,
        botEnabled: enabled,
        pollingEnabled,
        message: enabled
          ? "درخواست روشن شدن ربات ثبت شد."
          : "درخواست توقف ربات ثبت شد."
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: "تغییر وضعیت ربات ذخیره نشد."
      });
    }
  }
);

// Auto reply settings.
app.patch(
  "/owner/auto-reply",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      const previous = structuredClone(database);

      if (typeof req.body.enabled === "boolean") {
        database.settings.autoReplyEnabled = req.body.enabled;
      }

      if (typeof req.body.text === "string") {
        const value = req.body.text.trim();

        if (!value || value.length > 1000) {
          return res.status(400).json({
            ok: false,
            message: "متن پاسخ باید بین ۱ تا ۱۰۰۰ نویسه باشد."
          });
        }

        database.settings.autoReplyText = value;
      }

      audit("auto_reply_updated", req.user.id, {
        enabled: database.settings.autoReplyEnabled
      });

      try {
        await saveDatabase();
      } catch (error) {
        database = previous;
        throw error;
      }

      res.json({
        ok: true,
        enabled: database.settings.autoReplyEnabled,
        text: database.settings.autoReplyText
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: "تنظیم پاسخ خودکار ذخیره نشد."
      });
    }
  }
);

// --------------------------------------------------
// RUBIKA API
// --------------------------------------------------

async function rubikaRequest(method, data = {}) {
  if (!TOKEN) {
    throw new Error("توکن روبیکا تنظیم نشده است.");
  }

  const response = await fetch(
    `${RUBIKA_API}/${TOKEN}/${method}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(25000)
    }
  );

  const text = await response.text();

  let result;

  try {
    result = JSON.parse(text);
  } catch {
    throw new Error("پاسخ روبیکا معتبر نیست.");
  }

  if (!response.ok) {
    throw new Error(
      result.description ||
      result.message ||
      `Rubika HTTP ${response.status}`
    );
  }

  // Rubika commonly returns status/data rather than Telegram's ok/result.
  if (
    result.status &&
    String(result.status).toUpperCase() !== "OK"
  ) {
    throw new Error(
      result.status_det ||
      result.description ||
      result.message ||
      "خطای API روبیکا"
    );
  }

  if (result.ok === false) {
    throw new Error(
      result.description ||
      result.message ||
      "خطای API روبیکا"
    );
  }

  return result;
}

async function sendMessage(chatId, text) {
  if (!chatId || !text) return null;

  return rubikaRequest("sendMessage", {
    chat_id: String(chatId),
    text: String(text).slice(0, 4000)
  });
}

// --------------------------------------------------
// RUBIKA UPDATE PARSING
// --------------------------------------------------

function extractMessage(update) {
  if (!update || typeof update !== "object") return {};

  return (
    update.new_message ||
    update.updated_message ||
    update.message ||
    update.edited_message ||
    update.channel_post ||
    update.edited_channel_post ||
    update.data?.new_message ||
    update.data?.message ||
    update.data ||
    update
  );
}

function extractChatId(update, message) {
  return (
    update?.chat_id ||
    message?.chat_id ||
    message?.chat?.id ||
    message?.object_guid ||
    message?.author_object_guid ||
    update?.chat?.id ||
    update?.object_guid ||
    update?.data?.chat_id ||
    null
  );
}

function extractText(message) {
  return String(
    message?.text ||
    message?.message ||
    message?.body ||
    message?.caption ||
    ""
  ).trim();
}

function extractUpdates(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.updates)) return result.updates;
  if (Array.isArray(result?.data?.updates)) return result.data.updates;
  if (Array.isArray(result?.result)) return result.result;

  return [];
}

function extractNextOffset(result) {
  return (
    result?.data?.next_offset_id ||
    result?.next_offset_id ||
    null
  );
}

// --------------------------------------------------
// UPDATE DEDUPLICATION
// --------------------------------------------------

const processedUpdateIds = new Set();

function rememberUpdate(update) {
  const message = extractMessage(update);

  const updateId =
    update?.update_id ||
    update?.updateId ||
    update?.id;

  const messageId =
    message?.message_id ||
    message?.messageId ||
    message?.id;

  let key = null;

  if (updateId !== undefined && updateId !== null) {
    key = "update:" + String(updateId);
  } else if (messageId !== undefined && messageId !== null) {
    key =
      "message:" +
      String(extractChatId(update, message) || "unknown") +
      ":" +
      String(messageId);
  }

  if (!key) return false;

  if (processedUpdateIds.has(key)) {
    return true;
  }

  processedUpdateIds.add(key);

  if (processedUpdateIds.size > 2000) {
    processedUpdateIds.delete(
      processedUpdateIds.values().next().value
    );
  }

  return false;
}

// --------------------------------------------------
// MESSAGE HANDLER
// --------------------------------------------------

async function handleMessage(update) {
  const message = extractMessage(update);
  const chatId = extractChatId(update, message);
  const text = extractText(message);

  if (!chatId || !text) return;

  if (rememberUpdate(update)) return;

  const parts = text.split(/\s+/);
  const command = (parts[0] || "")
    .split("@")[0]
    .toLowerCase();

  try {
    // /start
    if (command === "/start") {
      return await sendMessage(
        chatId,
        "👑 به ربات ودکا خوش آمدید.\n\n" +
        "فرمان‌های ربات:\n" +
        "/help - راهنما\n" +
        "/status - وضعیت ربات\n" +
        "/setup CODE - اتصال گروه\n" +
        "/confirmsettings - مشاهده تنظیمات گروه"
      );
    }

    // /help
    if (command === "/help") {
      return await sendMessage(
        chatId,
        "👑 راهنمای ربات ودکا\n\n" +
        "/start - شروع\n" +
        "/status - وضعیت ربات\n" +
        "/setup CODE - اتصال گروه با کد ۸ رقمی\n" +
        "/confirmsettings - مشاهده تنظیمات گروه\n\n" +
        "مدیریت کامل از پنل برنامه انجام می‌شود."
      );
    }

    // /status
    if (command === "/status") {
      return await sendMessage(
        chatId,
        "👑 وضعیت ربات ودکا\n\n" +
        "پایگاه داده: " +
        (databaseReady ? "متصل" : "غیرفعال") + "\n" +
        "ربات: " +
        (database.settings.botEnabled ? "روشن" : "خاموش") + "\n" +
        "دریافت پیام‌ها: " +
        (pollingEnabled ? "فعال" : "متوقف")
      );
    }

    // /setup CODE
    if (command === "/setup") {
      const code = String(parts[1] || "").trim();

      if (!/^\d{8}$/.test(code)) {
        return await sendMessage(
          chatId,
          "کد اتصال باید دقیقاً ۸ رقم باشد."
        );
      }

      const pairing = database.pairings.find(p =>
        p.code === code &&
        !p.used &&
        p.expiresAt > Date.now()
      );

      if (!pairing) {
        return await sendMessage(
          chatId,
          "کد اتصال نامعتبر یا منقضی شده است."
        );
      }

      const user = database.users.find(
        u => u.id === pairing.userId && u.active
      );

      if (!user) {
        return await sendMessage(
          chatId,
          "حساب کاربری سازنده کد فعال نیست."
        );
      }

      let group = database.groups.find(
        g => String(g.groupId) === String(chatId)
      );

      if (!group) {
        group = {
          id: randomToken(12),
          groupId: String(chatId),
          title:
            message?.chat?.title ||
            message?.chat_title ||
            "گروه روبیکا",
          groupLink: "",
          channelLink: "",
          channelId: null,
          forceSubscription: false,
          enabled: true,
          members: []
        };

        database.groups.push(group);
      }

      if (!group.members.some(m => m.userId === user.id)) {
        group.members.push({
          userId: user.id,
          role: "manager",
          tokenHash: null
        });
      }

      pairing.used = true;

      audit("group_paired", user.id, {
        groupId: group.id
      });

      await saveDatabase();

      return await sendMessage(
        chatId,
        "👑 اتصال گروه با موفقیت انجام شد.\n\n" +
        "مدیر اتصال: " + user.username + "\n" +
        "اکنون می‌توانید تنظیمات گروه را از پنل برنامه مدیریت کنید."
      );
    }

    // /confirmsettings
    if (command === "/confirmsettings") {
      const group = database.groups.find(
        g => String(g.groupId) === String(chatId)
      );

      if (!group) {
        return await sendMessage(
          chatId,
          "این گروه هنوز به ربات متصل نشده است."
        );
      }

      return await sendMessage(
        chatId,
        "👑 تنظیمات گروه\n\n" +
        "نام گروه: " + group.title + "\n" +
        "وضعیت: " + (group.enabled ? "فعال" : "غیرفعال") + "\n" +
        "عضویت اجباری: " +
        (group.forceSubscription ? "تنظیم شده" : "غیرفعال") + "\n" +
        "کانال: " + (group.channelLink || "تنظیم نشده")
      );
    }

    // Ignore unknown commands.
    if (command.startsWith("/")) return;

    // Auto reply.
    const group = database.groups.find(
      g => String(g.groupId) === String(chatId) &&
        g.enabled
    );

    if (
      database.settings.autoReplyEnabled &&
      database.settings.botEnabled &&
      group
    ) {
      await sendMessage(
        chatId,
        database.settings.autoReplyText
      );
    }
  } catch (error) {
    lastError = error.message;
    console.error("Message handler:", error.message);
  }
}

// --------------------------------------------------
// GET UPDATES
// --------------------------------------------------

async function getUpdates(offsetId = null) {
  const data = {
    limit: 50
  };

  if (offsetId !== null && offsetId !== undefined) {
    data.offset_id = String(offsetId);
  }

  return rubikaRequest("getUpdates", data);
}

// --------------------------------------------------
// POLLING
// --------------------------------------------------

async function pollingLoop() {
  if (pollingRunning || !TOKEN) return;

  pollingRunning = true;

  try {
    while (
      pollingEnabled &&
      database.settings.botEnabled &&
      database.settings.pollingEnabled
    ) {
      try {
        const result = await getUpdates(
          database.settings.rubikaOffsetId
        );

        const updates = extractUpdates(result);

        // Process every update before moving the offset forward.
        for (const update of updates) {
          if (
            !pollingEnabled ||
            !database.settings.botEnabled
          ) {
            break;
          }

          lastUpdateAt = Date.now();

          await handleMessage(update);
        }

        const nextOffset = extractNextOffset(result);

        if (
          nextOffset !== null &&
          nextOffset !== undefined &&
          String(nextOffset) !==
            String(database.settings.rubikaOffsetId || "")
        ) {
          database.settings.rubikaOffsetId = String(nextOffset);
          await saveDatabase();
        }

        lastError = null;
      } catch (error) {
        lastError = error.message;

        console.error(
          "Polling error:",
          error.message
        );

        await sleep(5000);
      }

      await sleep(1000);
    }
  } finally {
    pollingRunning = false;
  }
}

function startPolling() {
  pollingEnabled = true;

  if (pollingTask) return;

  pollingTask = pollingLoop()
    .catch(error => {
      lastError = error.message;
      console.error("Polling task:", error.message);
    })
    .finally(() => {
      pollingTask = null;

      // Restart only if the database still says polling is enabled.
      if (
        pollingEnabled &&
        databaseReady &&
        database.settings.botEnabled &&
        database.settings.pollingEnabled
      ) {
        setTimeout(startPolling, 1000);
      }
    });
}

// --------------------------------------------------
// SERVER STARTUP
// --------------------------------------------------

async function startServer() {
  try {
    await loadDatabase();

    pollingEnabled =
      database.settings.pollingEnabled !== false &&
      database.settings.botEnabled !== false &&
      Boolean(TOKEN);

    app.listen(PORT, () => {
      console.log(
        "VODKA BOT server started on port " + PORT
      );

      console.log("Panel: /panel/");
      console.log("Database ready.");
      console.log("Polling enabled:", pollingEnabled);
    });

    if (pollingEnabled) {
      startPolling();
    }
  } catch (error) {
    console.error(
      "Startup failed:",
      error.message
    );

    process.exit(1);
  }
}

startServer();
