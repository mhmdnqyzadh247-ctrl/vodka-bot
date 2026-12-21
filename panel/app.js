
const BASE_URL = "https://vodka-bot-1sgi.onrender.com";

const $ = id => document.getElementById(id);

let authMode = "login";
let sessionToken = localStorage.getItem("vodka_session") || "";
let selectedGroupId = "";

const tokenKey = id => `vodka_group_${id}`;

function msg(id, text, type = "") {
  const el = $(id);
  el.textContent = text;
  el.className = "message " + type;
}

async function api(path, options = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };

  if (sessionToken) {
    headers.Authorization = `Bearer ${sessionToken}`;
  }

  const response = await fetch(BASE_URL + path, {
    ...options,
    headers
  });

  const raw = await response.text();
  let data = {};

  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error("پاسخ سرور قابل خواندن نیست.");
  }

  if (!response.ok) {
    throw new Error(data.message || `خطای ${response.status}`);
  }

  return data;
}

function showAuth() {
  $("authPanel").classList.remove("hidden");
  $("accountPanel").classList.add("hidden");
  $("pairPanel").classList.add("hidden");
  $("editPanel").classList.add("hidden");
}

function showAccount() {
  $("authPanel").classList.add("hidden");
  $("accountPanel").classList.remove("hidden");
  $("pairPanel").classList.remove("hidden");
}

function setMode(mode) {
  authMode = mode;

  $("authSubmit").textContent =
    mode === "login" ? "ورود به حساب" : "ساخت حساب عمومی";

  $("password").autocomplete =
    mode === "login" ? "current-password" : "new-password";

  msg("authMessage", "");
}

async function submitAuth() {
  const username = $("username").value.trim();
  const password = $("password").value;

  try {
    const data = await api(
      authMode === "login" ? "/auth/login" : "/auth/register",
      {
        method: "POST",
        body: JSON.stringify({ username, password })
      }
    );

    sessionToken = data.token;
    localStorage.setItem("vodka_session", sessionToken);

    await loadAccount();
    msg("authMessage", data.message, "success");

  } catch (e) {
    msg("authMessage", e.message, "error");
  }
}

async function loadAccount() {
  try {
    const data = await api("/auth/me");

    $("welcome").textContent =
      `خوش آمدید، ${data.user.username}`;

    showAccount();

    await loadGroups();
    await loadOwner();

  } catch (e) {
    sessionToken = "";
    localStorage.removeItem("vodka_session");
    showAuth();
  }
}

async function loadGroups() {
  try {
    const data = await api("/account/groups");
    const list = $("groupsList");

    list.innerHTML = "";

    if (!data.groups.length) {
      list.textContent = "هنوز گروهی به حساب اضافه نشده است.";
      return;
    }

    data.groups.forEach(g => {
      const row = document.createElement("button");

      row.className = "group-row";
      row.textContent =
        `${g.group_link || g.group_id} — عضویت اجباری: ${g.force_subscription ? "فعال" : "غیرفعال"}`;

      row.onclick = () => selectGroup(g);
      list.appendChild(row);
    });

  } catch (e) {
    $("groupsList").textContent = e.message;
  }
}

async function claimGroup() {
  try {
    const groupToken = $("groupToken").value.trim();

    const data = await api("/account/claim-group", {
      method: "POST",
      body: JSON.stringify({ group_token: groupToken })
    });

    localStorage.setItem(
      tokenKey(data.group.group_id),
      groupToken
    );

    $("groupToken").value = "";

    msg("claimMessage", data.message, "success");
    await loadGroups();

  } catch (e) {
    msg("claimMessage", e.message, "error");
  }
}

async function pairGroup() {
  const code = $("pairCode").value.trim();
  const group_link = $("groupLink").value.trim();
  const channel_link = $("channelLink").value.trim();

  if (!/^\d{8}$/.test(code)) {
    msg("pairMessage", "کد اتصال باید دقیقاً ۸ رقم باشد.", "error");
    return;
  }

  try {
    const data = await api("/group-settings", {
      method: "POST",
      headers: {},
      body: JSON.stringify({
        code,
        group_link,
        channel_link
      })
    });

    $("groupToken").value = data.panel_token || "";

    msg(
      "pairMessage",
      data.message +
      " توکن در کادر افزودن گروه قرار گرفت؛ پس از تأیید مدیر در گروه، آن را به حساب اضافه کنید.",
      "success"
    );

  } catch (e) {
    msg("pairMessage", e.message, "error");
  }
}

async function selectGroup(group) {
  selectedGroupId = group.group_id;

  const token = localStorage.getItem(tokenKey(selectedGroupId));

  if (!token) {
    msg(
      "claimMessage",
      "توکن این گروه روی این دستگاه ذخیره نشده است؛ دوباره آن را وارد کنید.",
      "error"
    );
    return;
  }

  try {
    const response = await fetch(BASE_URL + "/panel/group", {
      headers: {
        "X-Group-Token": token,
        "Authorization": `Bearer ${sessionToken}`
      }
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || "دریافت تنظیمات ناموفق بود.");
    }

    const g = data.group;

    $("selectedGroup").textContent =
      `شناسه گروه: ${g.group_id}`;

    $("editGroupLink").value = g.group_link;
    $("editChannelLink").value = g.channel_link;
    $("channelId").value = g.channel_id || "";
    $("forceSubscription").checked = g.force_subscription;

    $("editPanel").classList.remove("hidden");

    msg("editMessage", "تنظیمات گروه بارگذاری شد.", "success");

  } catch (e) {
    msg("editMessage", e.message, "error");
  }
}

async function saveGroup() {
  const token = localStorage.getItem(tokenKey(selectedGroupId));

  try {
    const response = await fetch(BASE_URL + "/panel/group", {
      method: "PATCH",

      headers: {
        "Content-Type": "application/json",
        "X-Group-Token": token,
        "Authorization": `Bearer ${sessionToken}`
      },

      body: JSON.stringify({
        group_link: $("editGroupLink").value.trim(),
        channel_link: $("editChannelLink").value.trim(),
        channel_id: $("channelId").value.trim(),
        force_subscription: $("forceSubscription").checked
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || "ذخیره ناموفق بود.");
    }

    msg("editMessage", data.message, "success");
    await loadGroups();

  } catch (e) {
    msg("editMessage", e.message, "error");
  }
}

async function loadOwner() {
  try {
    const d = await api("/owner/overview");

    $("ownerPanel").classList.remove("hidden");

    $("ownerStats").textContent =
      `مالک: ${d.owner} | کاربران: ${d.users_count} | گروه‌ها: ${d.groups_count}`;

  } catch {
    $("ownerPanel").classList.add("hidden");
  }
}

async function ownerAction(path, body = {}) {
  try {
    const d = await api(path, {
      method: "POST",
      body: JSON.stringify(body)
    });

    msg("ownerMessage", d.message || "انجام شد.", "success");
    await loadOwner();

  } catch (e) {
    msg("ownerMessage", e.message, "error");
  }
}

async function refreshStatus() {
  try {
    const d = await api("/status");
    const online = d.server === "online";

    $("serverState").textContent =
      online ? "آنلاین" : "نامشخص";

    $("botState").textContent =
      d.botEnabled ? "روشن" : "خاموش";

    $("pollingState").textContent =
      d.polling === "running" ? "در حال دریافت" : "متوقف";

    $("lastUpdate").textContent =
      d.lastUpdateAt
        ? `آخرین پیام: ${d.lastUpdateAt}`
        : "هنوز پیامی دریافت نشده";

    $("serverBadge").textContent =
      online ? "SERVER ONLINE" : "SERVER UNKNOWN";

    $("serverBadge").className =
      "badge " + (online ? "good" : "bad");

  } catch (e) {
    $("serverBadge").textContent = "اتصال ناموفق";
    $("serverBadge").className = "badge bad";
  }
}

async function logout() {
  try {
    await api("/auth/logout", {
      method: "POST",
      body: "{}"
    });
  } catch {}

  sessionToken = "";
  localStorage.removeItem("vodka_session");
  showAuth();
}

$("showLogin").onclick = () => setMode("login");
$("showRegister").onclick = () => setMode("register");
$("authSubmit").onclick = submitAuth;
$("claimGroup").onclick = claimGroup;
$("pairBtn").onclick = pairGroup;
$("reloadGroups").onclick = loadGroups;
$("refreshBtn").onclick = refreshStatus;
$("saveGroup").onclick = saveGroup;
$("logoutBtn").onclick = logout;

$("ownerStart").onclick =
  () => ownerAction("/owner/control/start");

$("ownerStop").onclick =
  () => ownerAction("/owner/control/stop");

$("grantBtn").onclick = () =>
  ownerAction("/owner/grant-group", {
    username: $("grantUsername").value.trim(),
    group_id: $("grantGroupId").value.trim()
  });

$("revokeBtn").onclick = () =>
  ownerAction("/owner/revoke-group", {
    username: $("grantUsername").value.trim(),
    group_id: $("grantGroupId").value.trim()
  });

setMode("login");
refreshStatus();

setInterval(refreshStatus, 20000);

if (sessionToken) {
  loadAccount();
} else {
  showAuth();
}
