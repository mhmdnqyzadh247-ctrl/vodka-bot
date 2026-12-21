
"use strict";

const express = require("express");
const crypto = require("crypto");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

const TOKEN = process.env.RUBIKA_TOKEN;
const CONTROL_SECRET = process.env.CONTROL_SECRET;
const BIN_ID = process.env.JSONBIN_BIN_ID;
const BIN_KEY = process.env.JSONBIN_ACCESS_KEY;

function cleanUsername(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, "")
    .slice(0, 30);
}

const OWNER_USERNAME = cleanUsername(
  process.env.OWNER_USERNAME || ""
);

const RUBIKA_API = "https://botapi.rubika.ir/v3";
const JSONBIN_API = "https://api.jsonbin.io/v3/b";

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));

// -------------------------
// ابزارهای عمومی
// -------------------------

const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("hex");
}

function hash(value) {
  return crypto
    .createHash("sha256")
    .update(String(value))
    .digest("hex");
}

function safeEqual(a, b) {
  if (
    typeof a !== "string" ||
    typeof b !== "string" ||
    !a ||
    !b
  ) {
    return false;
  }

  const x = Buffer.from(a);
  const y = Buffer.from(b);

  return (
    x.length === y.length &&
    crypto.timingSafeEqual(x, y)
  );
}

function validPassword(value) {
  return (
    typeof value === "string" &&
    value.length >= 10 &&
    value.length <= 128
  );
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
      pollingEnabled: true
    }
  };
}

// -------------------------
// CORS
// -------------------------

app.use((req, res, next) => {
  const origin = req.headers.origin;

  const allowed = [
    "https://appassets.androidplatform.net",
    "null"
  ];

  if (!origin || allowed.includes(origin)) {
    if (origin) {
      res.setHeader(
        "Access-Control-Allow-Origin",
        origin
      );
    }

    res.setHeader("Vary", "Origin");

    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Group-Token, X-Control-Secret"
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

app.use(
  "/panel",
  express.static(path.join(__dirname, "panel"))
);

// -------------------------
// پایگاه داده JSONBin
// -------------------------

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
      headers: {
        "X-Access-Key": BIN_KEY
      },
      signal: AbortSignal.timeout(20000)
    }
  );

  const responseText = await response.text();

  if (!response.ok) {
    console.error(
      "JSONBin READ HTTP:",
      response.status,
      responseText.slice(0, 1000)
    );

    throw new Error(
      `خطا در خواندن JSONBin (${response.status}): ${responseText.slice(0, 300)}`
    );
  }

  let result;

  try {
    result = JSON.parse(responseText);
  } catch {
    throw new Error("پاسخ JSONBin معتبر نیست.");
  }

  const record = result.record || {};

  database = {
    ...emptyDatabase(),
    ...record
  };

  let changed = false;

  // آرایه‌های اصلی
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

  // تبدیل groups قدیمی به آرایه
  const oldGroups = database.groups;
  let entries = [];

  if (Array.isArray(oldGroups)) {
    entries = oldGroups.map((group, index) => [
      String(index),
      group
    ]);
  } else if (
    oldGroups &&
    typeof oldGroups === "object"
  ) {
    entries = Object.entries(oldGroups);
    changed = true;
  } else {
    changed = true;
  }

  database.groups = entries.map(([key, oldGroup]) => {
    const group =
      oldGroup && typeof oldGroup === "object"
        ? oldGroup
        : {};

    const members = Array.isArray(group.members)
      ? group.members.filter(
          member =>
            member &&
            typeof member === "object" &&
            member.userId
        )
      : [];

    const normalized = {
      ...group,

      id: group.id || group.group_id || key,

      groupId:
        group.groupId ||
        group.group_id ||
        key,

      title:
        group.title ||
        group.name ||
        "گروه روبیکا",

      groupLink:
        group.groupLink ||
        group.group_link ||
        "",

      channelLink:
        group.channelLink ||
        group.channel_link ||
        "",

      channelId:
        group.channelId ||
        group.channel_id ||
        null,

      forceSubscription:
        group.forceSubscription ??
        group.force_subscription ??
        false,

      enabled: group.enabled !== false,

      members
    };

    if (
      JSON.stringify(group) !==
      JSON.stringify(normalized)
    ) {
      changed = true;
    }

    return normalized;
  });

  // تنظیمات
  if (
    !database.settings ||
    typeof database.settings !== "object"
  ) {
    database.settings = {
      botEnabled: true,
      pollingEnabled: true
    };

    changed = true;
  } else {
    if (
      typeof database.settings.botEnabled !== "boolean"
    ) {
      database.settings.botEnabled = true;
      changed = true;
    }

    if (
      typeof database.settings.pollingEnabled !== "boolean"
    ) {
      database.settings.pollingEnabled = true;
      changed = true;
    }
  }

  // اتصال حساب مالک
  const owner = OWNER_USERNAME
    ? database.users.find(
        user =>
          cleanUsername(user.username) ===
          OWNER_USERNAME
      )
    : null;

  if (owner) {
    if (owner.role !== "owner") {
      owner.role = "owner";
      changed = true;
    }

    for (const group of database.groups) {
      if (
        !group.members.some(
          member => member.userId === owner.id
        )
      ) {
        group.members.push({
          userId: owner.id,
          role: "manager",
          tokenHash: null
        });

        changed = true;
      }
    }

    console.log(
      "Owner account connected to existing groups."
    );
  } else {
    console.warn(
      "OWNER_USERNAME با هیچ حسابی تطبیق ندارد. گروه‌ها حفظ شدند."
    );
  }

  // پاک‌سازی نشست‌های منقضی
  const beforeSessions = database.sessions.length;

  database.sessions = database.sessions.filter(
    session =>
      session &&
      session.expiresAt > Date.now()
  );

  if (
    beforeSessions !== database.sessions.length
  ) {
    changed = true;
  }

  // پاک‌سازی کدهای اتصال منقضی
  const beforePairings = database.pairings.length;

  database.pairings = database.pairings.filter(
    pairing =>
      pairing &&
      pairing.expiresAt > Date.now() &&
      !pairing.used
  );

  if (
    beforePairings !== database.pairings.length
  ) {
    changed = true;
  }

  if (changed) {
    await saveDatabase();
    console.log("Database migration completed.");
  }

  databaseReady = true;

  console.log(
    "Database loaded. Groups:",
    database.groups.length
  );
}

// اصلاح صف ذخیره‌سازی JSONBin
function saveDatabase() {
  writeQueue = writeQueue
    .catch(() => {
      // اجازه می‌دهد پس از خطای قبلی، ذخیره بعدی اجرا شود.
    })
    .then(async () => {
      if (!BIN_ID || !BIN_KEY) {
        throw new Error(
          "تنظیمات JSONBin موجود نیست."
        );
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

      const responseText = await response.text();

      if (!response.ok) {
        console.error(
          "JSONBin WRITE HTTP:",
          response.status,
          responseText.slice(0, 1000)
        );

        throw new Error(
          `خطا در ذخیره JSONBin (${response.status}): ${responseText.slice(0, 500)}`
        );
      }

      console.log("JSONBin save successful.");
    });

  return writeQueue;
}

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

// -------------------------
// محدودیت درخواست
// -------------------------

const attempts = new Map();

function rateLimit(
  key,
  max = 8,
  windowMs = 10 * 60 * 1000
) {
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

// -------------------------
// رمز عبور
// -------------------------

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

// -------------------------
// گزارش فعالیت
// -------------------------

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

// -------------------------
// نشست‌های کاربری
// -------------------------

async function createSession(user) {
  const token = randomToken(32);

  database.sessions = database.sessions.filter(
    session =>
      session.userId !== user.id ||
      session.expiresAt > Date.now()
  );

  database.sessions.push({
    id: randomToken(12),
    userId: user.id,
    tokenHash: hash(token),
    createdAt: Date.now(),
    expiresAt:
      Date.now() + 30 * 24 * 60 * 60 * 1000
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

  const session = database.sessions.find(
    item =>
      safeEqual(item.tokenHash, hash(token)) &&
      item.expiresAt > Date.now()
  );

  if (!session) {
    return res.status(401).json({
      ok: false,
      message: "نشست نامعتبر یا منقضی شده است."
    });
  }

  const user = database.users.find(
    item =>
      item.id === session.userId &&
      item.active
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

// -------------------------
// ثبت‌نام
// -------------------------

app.post("/auth/register", async (req, res) => {
  try {
    const username = cleanUsername(req.body.username);
    const password = req.body.password;

    if (
      username.length < 3 ||
      !validPassword(password)
    ) {
      return res.status(400).json({
        ok: false,
        message:
          "نام کاربری حداقل ۳ حرف و رمز عبور حداقل ۱۰ کاراکتر باشد."
      });
    }

    if (
      !rateLimit(
        "register:" + (req.ip || "unknown"),
        5
      )
    ) {
      return res.status(429).json({
        ok: false,
        message: "تعداد درخواست‌ها زیاد است."
      });
    }

    if (
      database.users.some(
        user => user.username === username
      )
    ) {
      return res.status(409).json({
        ok: false,
        message: "این نام کاربری قبلاً ثبت شده است."
      });
    }

    const salt = randomToken(16);

    const passHash = await passwordHash(
      password,
      salt
    );

    const isOwner =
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

// -------------------------
// ورود
// -------------------------

app.post("/auth/login", async (req, res) => {
  try {
    const username = cleanUsername(req.body.username);
    const password = req.body.password || "";

    const key = "login:" + (req.ip || "unknown");

    if (!rateLimit(key, 10)) {
      return res.status(429).json({
        ok: false,
        message: "تلاش‌های ورود بیش از حد مجاز است."
      });
    }

    const user = database.users.find(
      item => item.username === username
    );

    if (!user || !user.active) {
      return res.status(401).json({
        ok: false,
        message: "نام کاربری یا رمز عبور اشتباه است."
      });
    }

    const check = await passwordHash(
      password,
      user.salt
    );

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

// -------------------------
// اطلاعات حساب
// -------------------------

app.get("/auth/me", authenticate, (req, res) => {
  res.json({
    ok: true,
    user: publicUser(req.user)
  });
});

app.post(
  "/auth/logout",
  authenticate,
  async (req, res) => {
    try {
      database.sessions = database.sessions.filter(
        session => session.id !== req.session.id
      );

      await saveDatabase();

      res.json({
        ok: true,
        message: "از حساب خارج شدید."
      });
    } catch (error) {
      console.error("Logout:", error.message);

      res.status(500).json({
        ok: false,
        message: "خطا در خروج از حساب."
      });
    }
  }
);

// -------------------------
// مدیریت نشست‌ها
// -------------------------

app.get(
  "/account/sessions",
  authenticate,
  (req, res) => {
    const sessions = database.sessions
      .filter(
        session => session.userId === req.user.id
      )
      .map(session => ({
        id: session.id,
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
        current: session.id === req.session.id
      }));

    res.json({
      ok: true,
      sessions
    });
  }
);

app.post(
  "/account/sessions/revoke-others",
  authenticate,
  async (req, res) => {
    try {
      database.sessions = database.sessions.filter(
        session =>
          session.userId !== req.user.id ||
          session.id === req.session.id
      );

      await saveDatabase();

      res.json({
        ok: true,
        message: "نشست‌های دیگر لغو شدند."
      });
    } catch (error) {
      console.error("Revoke sessions:", error.message);

      res.status(500).json({
        ok: false,
        message: "خطا در لغو نشست‌ها."
      });
    }
  }
);

// -------------------------
// گروه‌ها
// -------------------------

function userGroups(userId) {
  return database.groups.filter(
    group =>
      Array.isArray(group.members) &&
      group.members.some(
        member => member.userId === userId
      )
  );
}

function findGroupAccess(user, groupId, groupToken) {
  const group = database.groups.find(
    item =>
      item.id === groupId ||
      item.groupId === groupId
  );

  if (!group) return null;

  if (user.role === "owner") {
    return group;
  }

  const member = group.members.find(
    item => item.userId === user.id
  );

  if (!member) return null;

  if (!member.tokenHash) {
    return group;
  }

  if (!groupToken) return null;

  if (
    safeEqual(
      member.tokenHash,
      hash(groupToken)
    )
  ) {
    return group;
  }

  return null;
}

app.get(
  "/account/groups",
  authenticate,
  (req, res) => {
    const groups = userGroups(req.user.id).map(
      group => ({
        id: group.id,
        title: group.title,
        groupId: group.groupId,
        groupLink: group.groupLink || "",
        channelLink: group.channelLink || "",
        forceSubscription: !!group.forceSubscription,
        enabled: group.enabled !== false,

        role:
          group.members.find(
            member => member.userId === req.user.id
          )?.role || "member"
      })
    );

    res.json({
      ok: true,
      groups
    });
  }
);

// -------------------------
// اتصال گروه با کد
// -------------------------

app.post(
  "/account/claim-group",
  authenticate,
  async (req, res) => {
    try {
      const code = String(
        req.body.code || ""
      ).trim();

      if (!/^\d{8}$/.test(code)) {
        return res.status(400).json({
          ok: false,
          message: "کد اتصال باید ۸ رقم باشد."
        });
      }

      const pairing = database.pairings.find(
        item =>
          safeEqual(item.codeHash, hash(code)) &&
          item.expiresAt > Date.now() &&
          !item.used
      );

      if (!pairing) {
        return res.status(400).json({
          ok: false,
          message: "کد نامعتبر یا منقضی شده است."
        });
      }

      let group = database.groups.find(
        item => item.groupId === pairing.groupId
      );

      if (!group) {
        group = {
          id: randomToken(12),
          groupId: pairing.groupId,
          title: pairing.title || "گروه جدید",
          groupLink: "",
          channelLink: "",
          channelId: null,
          forceSubscription: false,
          enabled: true,
          members: [],
          createdAt: Date.now()
        };

        database.groups.push(group);
      }

      if (
        group.members.some(
          member => member.userId === req.user.id
        )
      ) {
        return res.status(409).json({
          ok: false,
          message: "این گروه قبلاً به حساب شما اضافه شده است."
        });
      }

      const groupToken = randomToken(24);

      group.members.push({
        userId: req.user.id,
        role: "manager",
        tokenHash: hash(groupToken)
      });

      pairing.used = true;
      pairing.claimedBy = req.user.id;

      audit("claim_group", req.user.id, {
        groupId: group.id
      });

      await saveDatabase();

      res.json({
        ok: true,

        group: {
          id: group.id,
          title: group.title,
          groupId: group.groupId
        },

        groupToken
      });
    } catch (error) {
      console.error("Claim group:", error.message);

      res.status(500).json({
        ok: false,
        message: "خطا در اتصال گروه."
      });
    }
  }
);

// -------------------------
// تنظیمات گروه
// -------------------------

app.get(
  "/panel/group",
  authenticate,
  (req, res) => {
    const groupId = String(
      req.query.groupId || ""
    );

    const groupToken =
      req.headers["x-group-token"];

    const group = findGroupAccess(
      req.user,
      groupId,
      groupToken
    );

    if (!group) {
      return res.status(403).json({
        ok: false,
        message: "دسترسی به این گروه ندارید."
      });
    }

    res.json({
      ok: true,

      group: {
        id: group.id,
        title: group.title,
        groupId: group.groupId,
        groupLink: group.groupLink || "",
        channelLink: group.channelLink || "",
        channelId: group.channelId || "",
        forceSubscription: !!group.forceSubscription,
        enabled: group.enabled !== false
      }
    });
  }
);

app.patch(
  "/panel/group",
  authenticate,
  async (req, res) => {
    try {
      const groupId = String(
        req.body.groupId || req.query.groupId || ""
      );

      const groupToken =
        req.headers["x-group-token"];

      const group = findGroupAccess(
        req.user,
        groupId,
        groupToken
      );

      if (!group) {
        return res.status(403).json({
          ok: false,
          message: "دسترسی به این گروه ندارید."
        });
      }

      const allowedFields = [
        "title",
        "groupLink",
        "channelLink",
        "channelId",
        "forceSubscription",
        "enabled"
      ];

      for (const field of allowedFields) {
        if (
          !Object.prototype.hasOwnProperty.call(
            req.body,
            field
          )
        ) {
          continue;
        }

        if (
          field === "forceSubscription" ||
          field === "enabled"
        ) {
          group[field] = Boolean(req.body[field]);
        } else {
          group[field] = String(
            req.body[field]
          ).slice(0, 500);
        }
      }

      audit("update_group", req.user.id, {
        groupId: group.id
      });

      await saveDatabase();

      res.json({
        ok: true,
        message: "تنظیمات ذخیره شد."
      });
    } catch (error) {
      console.error("Update group:", error.message);

      res.status(500).json({
        ok: false,
        message: "خطا در ذخیره تنظیمات گروه."
      });
    }
  }
);

// -------------------------
// پنل مالک
// -------------------------

app.get(
  "/owner/overview",
  authenticate,
  ownerOnly,
  (req, res) => {
    res.json({
      ok: true,

      stats: {
        users: database.users.length,
        groups: database.groups.length,

        activeSessions: database.sessions.filter(
          session => session.expiresAt > Date.now()
        ).length,

        botEnabled: database.settings.botEnabled,
        pollingEnabled
      },

      users: database.users.map(publicUser),

      groups: database.groups.map(group => ({
        id: group.id,
        title: group.title,
        groupId: group.groupId,
        members: group.members.length,
        enabled: group.enabled !== false
      })),

      audit: database.audit.slice(0, 50)
    });
  }
);

app.post(
  "/owner/grant-group",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      const username = cleanUsername(
        req.body.username
      );

      const groupId = String(
        req.body.groupId || ""
      );

      const user = database.users.find(
        item => item.username === username
      );

      const group = database.groups.find(
        item =>
          item.id === groupId ||
          item.groupId === groupId
      );

      if (!user || !group) {
        return res.status(404).json({
          ok: false,
          message: "کاربر یا گروه پیدا نشد."
        });
      }

      if (
        !group.members.some(
          member => member.userId === user.id
        )
      ) {
        group.members.push({
          userId: user.id,
          role: "manager",
          tokenHash: null
        });
      }

      audit("owner_grant_group", req.user.id, {
        username,
        groupId: group.id
      });

      await saveDatabase();

      res.json({ ok: true });
    } catch (error) {
      console.error("Grant group:", error.message);

      res.status(500).json({
        ok: false,
        message: "خطا در اعطای دسترسی."
      });
    }
  }
);

app.post(
  "/owner/revoke-group",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      const username = cleanUsername(
        req.body.username
      );

      const groupId = String(
        req.body.groupId || ""
      );

      const user = database.users.find(
        item => item.username === username
      );

      const group = database.groups.find(
        item =>
          item.id === groupId ||
          item.groupId === groupId
      );

      if (!user || !group) {
        return res.status(404).json({
          ok: false,
          message: "کاربر یا گروه پیدا نشد."
        });
      }

      group.members = group.members.filter(
        member => member.userId !== user.id
      );

      audit("owner_revoke_group", req.user.id, {
        username,
        groupId: group.id
      });

      await saveDatabase();

      res.json({ ok: true });
    } catch (error) {
      console.error("Revoke group:", error.message);

      res.status(500).json({
        ok: false,
        message: "خطا در لغو دسترسی."
      });
    }
  }
);

// -------------------------
// فعال و غیرفعال کردن کاربران
// -------------------------

app.post(
  "/owner/users/:id/disable",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      const user = database.users.find(
        item => item.id === req.params.id
      );

      if (!user || user.role === "owner") {
        return res.status(404).json({
          ok: false
        });
      }

      user.active = false;

      database.sessions = database.sessions.filter(
        session => session.userId !== user.id
      );

      audit("disable_user", req.user.id, {
        target: user.id
      });

      await saveDatabase();

      res.json({ ok: true });
    } catch (error) {
      console.error("Disable user:", error.message);

      res.status(500).json({
        ok: false,
        message: "خطا در غیرفعال کردن کاربر."
      });
    }
  }
);

app.post(
  "/owner/users/:id/enable",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      const user = database.users.find(
        item => item.id === req.params.id
      );

      if (!user) {
        return res.status(404).json({
          ok: false
        });
      }

      user.active = true;

      audit("enable_user", req.user.id, {
        target: user.id
      });

      await saveDatabase();

      res.json({ ok: true });
    } catch (error) {
      console.error("Enable user:", error.message);

      res.status(500).json({
        ok: false,
        message: "خطا در فعال کردن کاربر."
      });
    }
  }
);

// -------------------------
// کنترل ربات
// -------------------------

let pollingRunning = false;
let pollingLoopStarted = false;
let pollingEnabled = true;

let lastUpdateAt = null;
let lastError = null;
let updateOffset = 0;

app.post(
  "/owner/control/start",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      database.settings.botEnabled = true;
      database.settings.pollingEnabled = true;

      pollingEnabled = true;

      await saveDatabase();

      res.json({
        ok: true,
        message: "دریافت پیام‌ها فعال شد."
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: error.message
      });
    }
  }
);

app.post(
  "/owner/control/stop",
  authenticate,
  ownerOnly,
  async (req, res) => {
    try {
      database.settings.botEnabled = false;
      database.settings.pollingEnabled = false;

      pollingEnabled = false;

      await saveDatabase();

      res.json({
        ok: true,
        message: "دریافت پیام‌ها متوقف شد."
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: error.message
      });
    }
  }
);

function controlSecret(req, res, next) {
  if (
    !CONTROL_SECRET ||
    !safeEqual(
      req.headers["x-control-secret"],
      CONTROL_SECRET
    )
  ) {
    return res.status(403).json({
      ok: false,
      message: "دسترسی غیرمجاز."
    });
  }

  next();
}

app.post(
  "/control/start",
  controlSecret,
  async (req, res) => {
    try {
      pollingEnabled = true;

      database.settings.botEnabled = true;
      database.settings.pollingEnabled = true;

      await saveDatabase();

      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: error.message
      });
    }
  }
);

app.post(
  "/control/stop",
  controlSecret,
  async (req, res) => {
    try {
      pollingEnabled = false;

      database.settings.botEnabled = false;
      database.settings.pollingEnabled = false;

      await saveDatabase();

      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: error.message
      });
    }
  }
);

// -------------------------
// ارتباط با روبیکا
// -------------------------

async function rubika(method, body = {}) {
  if (!TOKEN) {
    throw new Error(
      "RUBIKA_TOKEN تنظیم نشده است."
    );
  }

  const response = await fetch(
    `${RUBIKA_API}/${TOKEN}/${method}`,
    {
      method: "POST",

      headers: {
        "Content-Type": "application/json"
      },

      body: JSON.stringify(body),

      signal: AbortSignal.timeout(15000)
    }
  );

  const responseText = await response.text();

  let data;

  try {
    data = JSON.parse(responseText);
  } catch {
    throw new Error(
      "پاسخ روبیکا JSON معتبر نیست."
    );
  }

  if (!response.ok) {
    throw new Error(
      data.message ||
      data.error ||
      "Rubika HTTP error: " + response.status
    );
  }

  if (
    data.status === "ERROR" ||
    data.ok === false
  ) {
    throw new Error(
      data.message ||
      data.error ||
      "Rubika API error"
    );
  }

  return data.data || data;
}

async function sendMessage(chatId, text) {
  return rubika("sendMessage", {
    chat_id: chatId,
    text
  });
}

// -------------------------
// استخراج اطلاعات پیام
// -------------------------

function extractMessage(update) {
  if (!update || typeof update !== "object") {
    return null;
  }

  return (
    update.new_message ||
    update.message ||
    update
  );
}

function extractText(update, message) {
  return String(
    message?.text ||
    message?.message?.text ||
    update?.text ||
    ""
  ).trim();
}

function extractChatId(update, message) {
  return (
    message?.chat_id ||
    update?.chat_id ||
    message?.chat?.chat_id ||
    update?.chat?.chat_id ||
    null
  );
}

function extractSenderId(update, message) {
  return (
    message?.sender_id ||
    update?.sender_id ||
    message?.from_id ||
    update?.from_id ||
    message?.sender?.user_id ||
    update?.sender?.user_id ||
    null
  );
}

// -------------------------
// جلوگیری از پردازش Update تکراری
// -------------------------

const processedUpdateIds = new Set();

function isDuplicateUpdate(update) {
  if (!update || typeof update !== "object") {
    return false;
  }

  const message = extractMessage(update);

  const updateId =
    update.update_id ??
    update.updateId ??
    update.id;

  const messageId =
    message?.message_id ??
    message?.messageId ??
    message?.id;

  let uniqueKey = null;

  if (
    updateId !== undefined &&
    updateId !== null
  ) {
    uniqueKey = "update:" + String(updateId);
  } else if (
    messageId !== undefined &&
    messageId !== null
  ) {
    const chatId =
      extractChatId(update, message) || "unknown";

    uniqueKey =
      "message:" +
      String(chatId) +
      ":" +
      String(messageId);
  }

  // اگر شناسه‌ای وجود نداشته باشد،
  // از حذف پیام بر اساس متن خودداری می‌کنیم.
  if (!uniqueKey) {
    return false;
  }

  if (processedUpdateIds.has(uniqueKey)) {
    console.log(
      "Duplicate update ignored:",
      uniqueKey
    );

    return true;
  }

  processedUpdateIds.add(uniqueKey);

  if (processedUpdateIds.size > 2000) {
    const oldest =
      processedUpdateIds.values().next().value;

    processedUpdateIds.delete(oldest);
  }

  return false;
}

// -------------------------
// پردازش پیام‌های ربات
// -------------------------

async function handleMessage(update) {
  if (!update) return;

  const message = extractMessage(update);

  if (!message) return;

  const text = extractText(update, message);

  const chatId = extractChatId(
    update,
    message
  );

  const senderId = extractSenderId(
    update,
    message
  );

  if (!chatId || !text) {
    console.log(
      "Message ignored: missing chatId or text"
    );

    return;
  }

  console.log(
    "Rubika message received:",
    text.slice(0, 40)
  );

  const command = text
    .split(/\s+/)[0]
    .split("@")[0]
    .toLowerCase();

  if (command === "/start") {
    await sendMessage(
      chatId,
      "به VODKA BOT خوش آمدید! 👑\n\nبرای مشاهده راهنما دستور /help را ارسال کنید.\nبرای اتصال گروه دستور /setup را بفرستید."
    );

    return;
  }

  if (command === "/help") {
    await sendMessage(
      chatId,
      "👑 راهنمای VODKA BOT\n\n/start - شروع ربات\n/help - راهنما\n/setup - اتصال گروه\n/permissions - راهنمای دسترسی‌ها\n/confirmsettings - راهنمای تنظیمات\n\nبرای مدیریت گروه از پنل VODKA BOT استفاده کنید."
    );

    return;
  }

  if (command === "/setup") {
    if (!senderId) {
      await sendMessage(
        chatId,
        "شناسه فرستنده پیام دریافت نشد."
      );

      return;
    }

    const code = String(
      crypto.randomInt(10000000, 100000000)
    );

    database.pairings = database.pairings.filter(
      pairing =>
        pairing.expiresAt > Date.now() &&
        !pairing.used
    );

    database.pairings.push({
      codeHash: hash(code),
      groupId: chatId,
      title:
        message.chat?.title ||
        update.chat?.title ||
        "گروه روبیکا",
      setupBy: senderId,
      createdAt: Date.now(),
      expiresAt:
        Date.now() + 10 * 60 * 1000,
      used: false
    });

    await saveDatabase();

    await sendMessage(
      chatId,
      "کد اتصال گروه:\n" +
      code +
      "\n\nاین کد ۱۰ دقیقه اعتبار دارد.\nآن را در پنل VODKA BOT وارد کنید."
    );

    return;
  }

  if (command === "/permissions") {
    await sendMessage(
      chatId,
      "👑 راهنمای دسترسی‌ها\n\nبرای اتصال گروه از دستور /setup استفاده کنید.\nمدیریت دسترسی‌ها از پنل VODKA BOT انجام می‌شود."
    );

    return;
  }

  if (command === "/confirmsettings") {
    await sendMessage(
      chatId,
      "برای ثبت و مدیریت تنظیمات گروه، از پنل VODKA BOT استفاده کنید."
    );

    return;
  }
}

// -------------------------
// حلقه دریافت پیام‌ها
// -------------------------

async function pollingLoop() {
  if (pollingLoopStarted) return;

  pollingLoopStarted = true;

  while (true) {
    if (!pollingEnabled || !TOKEN) {
      pollingRunning = false;

      await sleep(3000);

      continue;
    }

    pollingRunning = true;

    try {
      const result = await rubika(
        "getUpdates",
        {
          offset: updateOffset,
          limit: 50
        }
      );

      const updates = Array.isArray(result.updates)
        ? result.updates
        : Array.isArray(result)
          ? result
          : [];

      for (const update of updates) {
        // ابتدا Update تکراری بررسی می‌شود.
        if (isDuplicateUpdate(update)) {
          continue;
        }

        const rawId =
          update?.update_id ??
          update?.updateId ??
          update?.id;

        if (
          rawId !== undefined &&
          rawId !== null
        ) {
          const numericId = Number(rawId);

          if (Number.isFinite(numericId)) {
            updateOffset = Math.max(
              updateOffset,
              numericId + 1
            );
          }
        }

        try {
          await handleMessage(update);

          lastUpdateAt = Date.now();
        } catch (error) {
          console.error(
            "Message error:",
            error.message
          );

          lastError = error.message;
        }
      }

      if (!updates.length) {
        await sleep(1200);
      } else {
        await sleep(300);
      }
    } catch (error) {
      lastError = error.message;

      console.error(
        "Polling error:",
        error.message
      );

      await sleep(5000);
    }
  }
}

// -------------------------
// وضعیت سرور
// -------------------------

app.get("/status", (req, res) => {
  res.json({
    ok: true,
    service: "VODKA BOT - ROYAL EDITION",

    databaseReady,

    botEnabled:
      database.settings.botEnabled,

    pollingEnabled,
    pollingRunning,

    lastUpdateAt,
    lastError,

    uptime: process.uptime()
  });
});

// -------------------------
// آزمایش ارتباط روبیکا
// -------------------------

app.get(
  "/test-rubika",
  controlSecret,
  async (req, res) => {
    try {
      const result = await rubika(
        "getMe",
        {}
      );

      res.json({
        ok: true,
        message: "ارتباط با روبیکا برقرار است.",
        result
      });
    } catch (error) {
      res.status(500).json({
        ok: false,
        message: error.message
      });
    }
  }
);

// -------------------------
// آزمایش JSONBin
// -------------------------

app.get(
  "/test-jsonbin",
  controlSecret,
  async (req, res) => {
    try {
      await saveDatabase();

      res.json({
        ok: true,
        message: "JSONBin آماده است."
      });
    } catch (error) {
      console.error(
        "JSONBin test failed:",
        error.message
      );

      res.status(500).json({
        ok: false,
        message: error.message
      });
    }
  }
);

// -------------------------
// صفحات
// -------------------------

app.get("/", (req, res) => {
  res.redirect("/panel/");
});

app.get("/health", (req, res) => {
  res.json({
    ok: true
  });
});

// -------------------------
// خطاهای عمومی
// -------------------------

app.use((error, req, res, next) => {
  console.error(
    "Server error:",
    error.message
  );

  if (res.headersSent) {
    return next(error);
  }

  res.status(500).json({
    ok: false,
    message: "خطای داخلی سرور."
  });
});

// -------------------------
// راه‌اندازی سرور
// -------------------------

async function startServer() {
  try {
    await loadDatabase();

    pollingEnabled =
      database.settings.pollingEnabled !== false &&
      database.settings.botEnabled !== false;

    app.listen(PORT, () => {
      console.log(
        "VODKA BOT server started on port " +
        PORT
      );

      console.log("Panel: /panel/");
      console.log("Database ready.");
      console.log("Polling enabled:", pollingEnabled);
    });

    pollingLoop();
  } catch (error) {
    console.error(
      "Startup failed:",
      error.message
    );

    process.exit(1);
  }
}

startServer();
