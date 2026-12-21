
"use strict";

const BASE_URL = "";
const TOKEN_KEY = "vodka_session_token";

let token = localStorage.getItem(TOKEN_KEY) || "";
let currentGroup = null;
let statusTimer = null;

const $ = (id) => document.getElementById(id);

function showMessage(message, error = false) {
  const box = $("message");
  if (!box) return;

  box.textContent = message;
  box.classList.remove("hidden");
  box.style.borderColor = error ? "#b94b3f" : "#98712d";

  setTimeout(() => box.classList.add("hidden"), 5000);
}

async function api(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };

  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(BASE_URL + path, {
    ...options,
    headers
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok || data.ok === false) {
    throw new Error(data.message || data.error || "خطا در ارتباط با سرور");
  }

  return data;
}

function setVisible(id, visible) {
  const element = $(id);
  if (element) element.classList.toggle("hidden", !visible);
}

function showAccount(isOwner = false) {
  setVisible("authPanel", false);
  setVisible("accountPanel", true);
  setVisible("pairPanel", true);
  setVisible("ownerPanel", isOwner);
  setVisible("editPanel", false);
}

function showLogin() {
  setVisible("authPanel", true);
  setVisible("accountPanel", false);
  setVisible("pairPanel", false);
  setVisible("ownerPanel", false);
  setVisible("editPanel", false);
}

async function login(username, password) {
  const data = await api("/account/login", {
    method: "POST",
    body: JSON.stringify({ username, password })
  });

  token = data.token || data.sessionToken || "";

  if (!token) throw new Error("توکن ورود از سرور دریافت نشد");

  localStorage.setItem(TOKEN_KEY, token);
  await loadAccount();
  showMessage("ورود موفقیت‌آمیز بود");
}

async function register(username, password) {
  const data = await api("/account/register", {
    method: "POST",
    body: JSON.stringify({ username, password })
  });

  token = data.token || data.sessionToken || "";

  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
    await loadAccount();
  } else {
    showMessage("ثبت‌نام انجام شد؛ اکنون وارد حساب شوید");
  }
}

async function loadAccount() {
  const data = await api("/account/me");
  const user = data.user || data;

  const isOwner = user.role === "owner";
  showAccount(isOwner);

  await loadGroups();

  if (isOwner) {
    await loadOwner();
    startStatusRefresh();
  }
}

async function logout() {
  try {
    await api("/account/logout", { method: "POST" });
  } catch (_) {}

  token = "";
  localStorage.removeItem(TOKEN_KEY);

  if (statusTimer) clearInterval(statusTimer);

  showLogin();
  showMessage("از حساب خارج شدید");
}

async function loadGroups() {
  const data = await api("/account/groups");
  const groups = data.groups || [];

  const list = $("groupList");
  if (!list) return;

  list.replaceChildren();

  if (!groups.length) {
    list.textContent = "هنوز گروهی ثبت نشده است.";
    return;
  }

  groups.forEach(group => {
    const row = document.createElement("div");
    row.className = "group-row";

    const title = document.createElement("strong");
    title.textContent = group.title || group.name || group.chatId || "گروه بدون نام";

    const button = document.createElement("button");
    button.textContent = "تنظیمات گروه";
    button.addEventListener("click", () => openGroup(group));

    row.append(title, button);
    list.appendChild(row);
  });
}

async function claimGroup() {
  const code = $("pairCode").value.trim();

  if (!/^\d{8}$/.test(code)) {
    throw new Error("کد اتصال باید ۸ رقم باشد");
  }

  await api("/account/claim-group", {
    method: "POST",
    body: JSON.stringify({ code })
  });

  $("pairCode").value = "";
  await loadGroups();
  showMessage("درخواست اتصال ثبت شد");
}

function openGroup(group) {
  currentGroup = group;

  $("editGroupTitle").value = group.title || "";
  $("editGroupLink").value = group.groupLink || "";
  $("editChannelLink").value = group.channelLink || "";
  $("editChannelId").value = group.channelId || "";

  $("forceSubscription").checked = Boolean(group.forceSubscription);
  $("groupEnabled").checked = group.enabled !== false;

  setVisible("accountPanel", false);
  setVisible("pairPanel", false);
  setVisible("editPanel", true);
}

async function saveGroup() {
  if (!currentGroup) throw new Error("گروهی انتخاب نشده است");

  const payload = {
    title: $("editGroupTitle").value.trim(),
    groupLink: $("editGroupLink").value.trim(),
    channelLink: $("editChannelLink").value.trim(),
    channelId: $("editChannelId").value.trim(),
    forceSubscription: $("forceSubscription").checked,
    enabled: $("groupEnabled").checked
  };

  const id = currentGroup.id || currentGroup.chatId;

  await api("/panel/group", {
    method: "PUT",
    headers: {
      "X-Group-ID": String(id || "")
    },
    body: JSON.stringify(payload)
  });

  showMessage("تنظیمات ارسال شد");
  await loadGroups();
}

async function loadOwner() {
  const data = await api("/owner/overview");

  if ($("userCount")) $("userCount").textContent = data.userCount ?? 0;
  if ($("groupCount")) $("groupCount").textContent = data.groupCount ?? 0;
  if ($("sessionCount")) $("sessionCount").textContent = data.sessionCount ?? 0;

  const users = data.users || [];
  const list = $("userList");

  if (!list) return;

  list.replaceChildren();

  users.forEach(user => {
    const row = document.createElement("div");
    row.className = "group-row";

    const name = document.createElement("strong");
    name.textContent = user.username || user.id || "کاربر";

    const state = document.createElement("span");
    state.textContent = user.disabled ? " مسدود" : " فعال";

    row.append(name, state);

    const button = document.createElement("button");
    button.textContent = user.disabled ? "فعال‌سازی" : "مسدودسازی";

    button.addEventListener("click", async () => {
      const action = user.disabled ? "enable" : "disable";

      await api(`/owner/users/${encodeURIComponent(user.id)}/${action}`, {
        method: "POST"
      });

      await loadOwner();
      showMessage("وضعیت کاربر تغییر کرد");
    });

    row.appendChild(button);
    list.appendChild(row);
  });
}

async function ownerControl(action) {
  await api("/owner/control", {
    method: "POST",
    body: JSON.stringify({ action })
  });

  await loadStatus();
  showMessage("درخواست کنترل ارسال شد");
}

async function loadStatus() {
  const data = await api("/status");

  if ($("botStatus")) {
    $("botStatus").textContent = data.botEnabled ? "ربات روشن است" : "ربات خاموش است";
  }

  if ($("serverStatus")) {
    $("serverStatus").textContent = data.ok ? "سرور فعال است" : "سرور غیرفعال است";
  }

  if ($("pollingStatus")) {
    $("pollingStatus").textContent = data.pollingRunning
      ? "دریافت پیام‌ها فعال است"
      : "دریافت پیام‌ها متوقف است";
  }

  if ($("lastUpdate")) {
    $("lastUpdate").textContent = data.lastUpdateAt
      ? "آخرین پیام: " + new Date(data.lastUpdateAt).toLocaleString("fa-IR")
      : "آخرین پیام: هنوز ثبت نشده";
  }
}

function startStatusRefresh() {
  if (statusTimer) clearInterval(statusTimer);

  loadStatus().catch(() => {});

  statusTimer = setInterval(() => {
    loadStatus().catch(() => {});
  }, 15000);
}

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
      showMessage("فهرست گروه‌ها بروزرسانی شد");
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  $("refreshOwnerBtn")?.addEventListener("click", async () => {
    try {
      await loadOwner();
      await loadStatus();
      showMessage("اطلاعات مدیریت بروزرسانی شد");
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
    showMessage("نشست معتبر نیست؛ دوباره وارد شوید", true);
  }
}

document.addEventListener("DOMContentLoaded", init);
