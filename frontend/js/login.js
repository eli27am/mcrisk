// Sign-in page. Every control here does something real: the form posts to /api/auth/login,
// the eye toggles password visibility, the switch sets the session length, the theme button
// switches and remembers the theme, and errors come straight from the server.
import { api, esc, ICONS, alertBox } from "./util.js";

const $ = (id) => document.getElementById(id);
const form = $("auth-form"), msg = $("auth-msg"), submit = $("submit"), user = $("u"), pw = $("p");

$("brand-mark").innerHTML = ICONS.logoMark;

// ------------------------------------------------------------- theme
function syncTheme() {
  const dark = (document.documentElement.dataset.theme || "dark") === "dark";
  $("theme-btn").innerHTML = dark ? ICONS.sun : ICONS.moon;
  $("theme-btn").setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
}
$("theme-btn").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("mcrisk.theme", next);
  syncTheme();
});
syncTheme();

// ------------------------------------------------- password visibility
const eye = $("pw-eye");
function syncEye() {
  const shown = pw.type === "text";
  eye.innerHTML = shown ? ICONS.eyeOff : ICONS.eye;
  eye.setAttribute("aria-pressed", String(shown));
  eye.setAttribute("aria-label", shown ? "Hide password" : "Show password");
  eye.title = shown ? "Hide password" : "Show password";
}
eye.addEventListener("click", () => {
  pw.type = pw.type === "password" ? "text" : "password";
  syncEye();
  pw.focus();
});
syncEye();

// ------------------------------------------------------ caps lock hint
const caps = $("caps");
const capsCheck = (e) => { if (e.getModifierState) caps.hidden = !e.getModifierState("CapsLock"); };
pw.addEventListener("keydown", capsCheck);
pw.addEventListener("keyup", capsCheck);
pw.addEventListener("blur", () => { caps.hidden = true; });

// -------------------------------------------------------------- errors
function showError(text) {
  msg.innerHTML = alertBox("err", esc(text));
  const card = $("auth-card");
  card.classList.remove("hold-nudge");
  void card.offsetWidth;                       // restart the nudge animation
  card.classList.add("hold-nudge");
}
[user, pw].forEach((el) => el.addEventListener("input", () => { el.removeAttribute("aria-invalid"); }));

// Only same-site paths are followed after sign-in (no open redirects).
function nextUrl() {
  const n = new URLSearchParams(location.search).get("next") || "/";
  return n.startsWith("/") && !n.startsWith("//") && !n.includes("\\") ? n : "/";
}

function busy(on) {
  submit.disabled = on;
  user.disabled = pw.disabled = $("remember").disabled = on;
  submit.innerHTML = on ? `<span class="spinner" aria-hidden="true"></span><span class="lbl">Signing in…</span>` : `<span class="lbl">Sign in</span>`;
  submit.setAttribute("aria-busy", String(on));
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  msg.innerHTML = "";
  [user, pw].forEach((el) => el.removeAttribute("aria-invalid"));
  const username = user.value.trim(), password = pw.value;
  if (!username || !password) {
    (!username ? user : pw).setAttribute("aria-invalid", "true");
    (!username ? user : pw).focus();
    showError(!username ? "Enter your username." : "Enter your password.");
    return;
  }
  busy(true);
  try {
    await api("/api/auth/login", { body: { username, password, remember: $("remember").checked } });
    submit.innerHTML = `${ICONS.check}<span class="lbl">Signed in</span>`;
    location.replace(nextUrl());
  } catch (err) {
    busy(false);
    pw.value = "";
    pw.setAttribute("aria-invalid", "true");
    showError(err.message);
    pw.focus();
  }
});

// The button starts disabled in the HTML so the browser can never submit the form on its own
// (which would put the password in a request) before this script is ready.
submit.disabled = false;

// ---------------------------------------------- not configured / already in
(async () => {
  try {
    const st = await api("/api/auth/status");
    if (st.mode === "off" || st.user) { location.replace(nextUrl()); return; }
    if (st.mode === "locked") {
      form.hidden = true;
      document.querySelector(".auth-sub").textContent = "Sign-in hasn't been set up for this site yet, so it is locked.";
      msg.innerHTML = alertBox("info", `The site owner needs to add <b>MCRISK_USERNAME</b> and <b>MCRISK_PASSWORD</b> in
        Vercel → Settings → Environment Variables, then redeploy. Until then nobody can open it.`);
    }
  } catch (err) {
    showError(err.message);
  }
})();
