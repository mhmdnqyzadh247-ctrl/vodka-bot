
"use strict";

const BASE_URL = "";
const TOKEN_KEY = "vodka_session_token";
const GROUP_TOKEN_PREFIX = "vodka_group_token_";

let token = localStorage.getItem(TOKEN_KEY) || "";
let currentGroup = null;
let statusTimer = null;

const $ = id => document.getElementById(id);

function showMessage(message, error = false) {
  const box = $("message");
  if (!box) return;

  box.textContent = message;
  box.classList.remove("hidden");
  box.style.borderColor = error ? "#b94b3f" : "#98712d";

  clearTimeout(showMessage.timer);
  showMessage.timer = setTimeout(() => {
    box.classList.add("hidden");
  }, 5000);
}

async function api(path, options = {}) {
  const headers = {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
    ...(options.headers || {})
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response;

  try {
    response = await fetch(BASE_URL + path, {
      ...options,
      headers
    });
  } catch {
    throw new Error("ارتباط با سرور برقرار نشد.");
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok || data.ok === false) {
    throw new Error(
      data.message || data.error || `خطای سرور: ${response.status}`
    );
  }

  return data;
}

function setVisible(id, visible) {
  const element = $(id);
  if (element) {
    element.classList.toggle("hidden", !visible);
  }
}

function showLogin() {
  setVisible("authPanel", true);
  setVisible("accountPanel", false);
  setVisible("pairPanel", false);
  setVisible("ownerPanel", false);
  setVisible("editPanel", false);
}

function showAccount(isOwner) {
  setVisible("authPanel", false);
  setVisible("accountPanel", true);
  setVisible("pairPanel", true);
  setVisible("ownerPanel", isOwner);
  setVisible("editPanel", false);
}

function groupToken(groupId) {
  return localStorage.getItem(GROUP_TOKEN_PREFIX + groupId) || "";
}

// -------------------------
// ورود و ثبت‌نام
// -------------------------

async function login(username, password) {
  const data = await api("/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password })
  });

  if (!data.token) {
    throw new Error("توکن ورود دریافت نشد.");
  }

  token = data.token;
  localStorage.setItem(TOKEN_KEY, token);

  await loadAccount();
  showMessage("با موفقیت وارد حساب شدید.");
}

async function register(username, password) {
  if (username.length < 3) {
    throw new Error("نام کاربری باید حداقل ۳ حرف باشد.");
  }

  if (password.length < 10) {
    throw new Error("رمز عبور باید حداقل ۱۰ کاراکتر باشد.");
  }

  const data = await api("/auth/register", {
    method: "POST",
    body: JSON.stringify({ username, password })
  });

  if (!data.token) {
    throw new Error("ثبت‌نام انجام شد اما توکن دریافت نشد.");
  }

  token = data.token;
  localStorage.setItem(TOKEN_KEY, token);

  await loadAccount();
  showMessage("ثبت‌نام با موفقیت انجام شد.");
}

async function logout() {
  try {
    await api("/auth/logout", { method: "POST" });
  } catch (_) {}

  token = "";
  localStorage.removeItem(TOKEN_KEY);

  if (statusTimer) {
    clearInterval(statusTimer);
    statusTimer = null;
  }

  showLogin();
  showMessage("از حساب خارج شدید.");
}

// -------------------------
// اطلاعات حساب
// -------------------------

async function loadAccount() {
  const data = await api("/auth/me");
  const user = data.user;

  if (!user) {
    throw new Error("اطلاعات حساب دریافت نشد.");
  }

  showAccount(user.role === "owner");

  await loadGroups();

  if (user.role === "owner") {
    await loadOwner();
    startStatusRefresh();
  }
}

// -------------------------
// مدیریت گروه‌ها
// -------------------------

async function loadGroups() {
  const data = await api("/account/groups");
  const groups = data.groups || [];

  const list = $("groupList");
  if (!list) return;

  list.replaceChildren();

  if (!groups.length) {
    const empty = document.createElement("p");
    empty.textContent = "هنوز گروهی ثبت نشده است.";
    list.appendChild(empty);
    return;
  }

  groups.forEach(group => {
    const row = document.createElement("div");
    row.className = "group-row";

    const title = document.createElement("strong");
    title.textContent = group.title || "گروه بدون نام";

    const details = document.createElement("p");
    details.textContent =
      group.enabled ? "وضعیت: فعال" : "وضعیت: غیرفعال";

    const button = document.createElement("button");
    button.textContent = "تنظیمات گروه";

    button.addEventListener("click", async () => {
      try {
        await openGroup(group);
      } catch (error) {
        showMessage(error.message, true);
      }
    });

    row.append(title, details, button);
    list.appendChild(row);
  });
}

async function claimGroup() {
  const code = $("pairCode").value.trim();

  if (!/^\d{8}$/.test(code)) {
    throw new Error("کد اتصال باید ۸ رقم باشد.");
  }

  const data = await api("/account/claim-group", {
    method: "POST",
    body: JSON.stringify({ code })
  });

  if (data.groupToken && data.group?.id) {
    localStorage.setItem(
      GROUP_TOKEN_PREFIX + data.group.id,
      data.groupToken
    );
  }

  $("pairCode").value = "";

  await loadGroups();
  showMessage("گروه با موفقیت به حساب اضافه شد.");
}

// -------------------------
// تنظیمات گروه
// -------------------------

async function openGroup(group) {
  const data = await api(
    "/panel/group?groupId=" + encodeURIComponent(group.id),
    {
      headers: {
        "X-Group-Token": groupToken(group.id)
      }
    }
  );

  currentGroup = data.group;

  $("editGroupTitle").value = currentGroup.title || "";
  $("editGroupLink").value = currentGroup.groupLink || "";
  $("editChannelLink").value = currentGroup.channelLink || "";
  $("editChannelId").value = currentGroup.channelId || "";

  $("forceSubscription").checked =
    Boolean(currentGroup.forceSubscription);

  $("groupEnabled").checked =
    currentGroup.enabled !== false;

  setVisible("accountPanel", false);
  setVisible("pairPanel", false);
  setVisible("editPanel", true);
}

async function saveGroup() {
  if (!currentGroup) {
    throw new Error("ابتدا یک گروه انتخاب کنید.");
  }

  const payload = {
    groupId: currentGroup.id,
    title: $("editGroupTitle").value.trim(),
    groupLink: $("editGroupLink").value.trim(),
    channelLink: $("editChannelLink").value.trim(),
    channelId: $("editChannelId").value.trim(),
    forceSubscription: $("forceSubscription").checked,
    enabled: $("groupEnabled").checked
  };

  await api("/panel/group", {
    method: "PATCH",
    headers: {
      "X-Group-Token": groupToken(currentGroup.id)
    },
    body: JSON.stringify(payload)
  });

  showMessage("تنظیمات گروه ذخیره شد.");
  await loadGroups();
}

// -------------------------
// پنل مالک
// -------------------------

async function loadOwner() {
  const data = await api("/owner/overview");
  const stats = data.stats || {};

  if ($("userCount")) {
    $("userCount").textContent = stats.users ?? 0;
  }

  if ($("groupCount")) {
    $("groupCount").textContent = stats.groups ?? 0;
  }

  if ($("sessionCount")) {
    $("sessionCount").textContent = stats.activeSessions ?? 0;
  }

  const list = $("userList");
  if (!list) return;

  list.replaceChildren();

  (data.users || []).forEach(user => {
    const row = document.createElement("div");
    row.className = "group-row";

    const name = document.createElement("strong");
    name.textContent = user.username || "کاربر";

    const state = document.createElement("p");
    state.textContent = user.active ? "وضعیت: فعال" : "وضعیت: مسدود";

    row.append(name, state);

    if (user.role !== "owner") {
      const button = document.createElement("button");

      button.textContent = user.active
        ? "مسدودسازی کاربر"
        : "فعال‌سازی کاربر";

      button.addEventListener("click", async () => {
        try {
          const action = user.active ? "disable" : "enable";

          await api(
            `/owner/users/${encodeURIComponent(user.id)}/${action}`,
            { method: "POST" }
          );

          await loadOwner();
          showMessage("وضعیت کاربر تغییر کرد.");
        } catch (error) {
          showMessage(error.message, true);
        }
      });

      row.appendChild(button);
    }

    list.appendChild(row);
  });
}

// -------------------------
// کنترل ربات
// -------------------------

async function ownerControl(action) {
  const endpoint = action === "start"
    ? "/owner/control/start"
    : "/owner/control/stop";

  await api(endpoint, { method: "POST" });

  await loadStatus();

  showMessage(
    action === "start"
      ? "درخواست روشن کردن ربات ارسال شد."
      : "درخواست خاموش کردن ربات ارسال شد."
  );
}

// -------------------------
// وضعیت سرور
// -------------------------

async function loadStatus() {
  const data = await api("/status");

  if ($("botStatus")) {
    $("botStatus").textContent = data.botEnabled
      ? "ربات روشن است"
      : "ربات خاموش است";
  }

  if ($("serverStatus")) {
    $("serverStatus").textContent = data.databaseReady
      ? "سرور و پایگاه داده آماده هستند"
      : "پایگاه داده آماده نیست";
  }

  if ($("pollingStatus")) {
    $("pollingStatus").textContent = data.pollingRunning
      ? "دریافت پیام‌ها فعال است"
      : "دریافت پیام‌ها متوقف است";
  }

  if ($("lastUpdate")) {
    $("lastUpdate").textContent = data.lastUpdateAt
      ? "آخرین پیام: " +
        new Date(data.lastUpdateAt).toLocaleString("fa-IR")
      : "آخرین پیام: هنوز ثبت نشده";
  }
}

function startStatusRefresh() {
  if (statusTimer) clearInterval(statusTimer);

  loadStatus().catch(error => {
    showMessage(error.message, true);
  });

  statusTimer = setInterval(() => {
    loadStatus().catch(() => {});
  }, 15000);
}

// -------------------------
// اتصال دکمه‌ها
// -------------------------

function bindEvents() {

  $("loginForm")?.addEventListener("submit", async event => {
    event.preventDefault();

    try {
      await login(
        $("loginUsername").value.trim(),
        $("loginPassword").value
      );
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  $("registerForm")?.addEventListener("submit", async event => {
    event.preventDefault();

    try {
      await register(
        $("registerUsername").value.trim(),
        $("registerPassword").value
      );
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  $("logoutBtn")?.addEventListener("click", logout);

  $("claimGroupBtn")?.addEventListener("click", async () => {
    try {
      await claimGroup();
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  $("saveGroupBtn")?.addEventListener("click", async () => {
    try {
      await saveGroup();
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  $("backGroupsBtn")?.addEventListener("click", () => {
    currentGroup = null;
    setVisible("editPanel", false);
    setVisible("accountPanel", true);
    setVisible("pairPanel", true);
  });

  $("refreshGroupsBtn")?.addEventListener("click", async () => {
    try {
      await loadGroups();
      showMessage("فهرست گروه‌ها بروزرسانی شد.");
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  $("refreshOwnerBtn")?.addEventListener("click", async () => {
    try {
      await loadOwner();
      await loadStatus();
      showMessage("اطلاعات مدیریت بروزرسانی شد.");
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  $("ownerStartBtn")?.addEventListener("click", async () => {
    try {
      await ownerControl("start");
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  $("ownerStopBtn")?.addEventListener("click", async () => {
    try {
      await ownerControl("stop");
    } catch (error) {
      showMessage(error.message, true);
    }
  });
}

// -------------------------
// شروع برنامه
// -------------------------

async function init() {
  bindEvents();

  if (!token) {
    showLogin();
    return;
  }

  try {
    await loadAccount();
  } catch (error) {
    token = "";
    localStorage.removeItem(TOKEN_KEY);

    showLogin();
    showMessage(error.message, true);
  }
}

document.addEventListener("DOMContentLoaded", init);
