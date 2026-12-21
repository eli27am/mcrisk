// Sign-in / create-account page. Every control does something real: the tabs switch between signing
// in and registering, the form posts to /api/auth/login or /api/auth/register, the eye toggles password
// visibility, the checklist reflects the actual password rules the server enforces, the switch sets
// the session length, and the theme button switches and remembers the theme.
import { api, esc, ICONS, alertBox } from "./util.js";
import { enhance } from "./motion.js";

const $ = (id) => document.getElementById(id);
const form = $("auth-form"), msg = $("auth-msg"), submit = $("submit");
const user = $("u"), pw = $("p"), pw2 = $("p2");
const MIN_PW = 8;
let mode = "signin";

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

// ------------------------------------------------ sign in / create account
const COPY = {
  signin: { title: "Sign in", sub: "Sign in to see your portfolios.", btn: "Sign in", busy: "Signing in…", done: "Signed in", doc: "Sign in · MC Risk" },
  register: { title: "Create your account", sub: "Your portfolios are private to your account.", btn: "Create account", busy: "Creating account…", done: "Account created", doc: "Create account · MC Risk" },
};

function setMode(m, { focus = true } = {}) {
  mode = m;
  const reg = m === "register";
  document.querySelectorAll("#auth-mode button").forEach((b) => {
    const on = b.dataset.mode === m;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  });
  $("auth-title").textContent = COPY[m].title;
  $("auth-sub").textContent = COPY[m].sub;
  document.title = COPY[m].doc;
  submit.querySelector(".lbl").textContent = COPY[m].btn;
  $("p2-row").hidden = $("pw-rules").hidden = $("reg-note").hidden = $("u-hint").hidden = !reg;
  pw.autocomplete = reg ? "new-password" : "current-password";
  pw2.required = reg;
  msg.innerHTML = "";
  [user, pw, pw2].forEach((el) => el.removeAttribute("aria-invalid"));
  pw2.value = "";
  syncRules();
  history.replaceState(null, "", location.pathname + location.search + (reg ? "#register" : ""));
  if (focus) (user.value ? pw : user).focus();
}
$("auth-mode").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-mode]");
  if (b && b.dataset.mode !== mode) setMode(b.dataset.mode);
});

// --------------------------------------------------- live password rules
function syncRules() {
  const rules = { len: pw.value.length >= MIN_PW, match: !!pw.value && pw.value === pw2.value };
  document.querySelectorAll("#pw-rules li").forEach((li) => li.classList.toggle("ok", rules[li.dataset.rule]));
  return rules;
}
[pw, pw2].forEach((el) => el.addEventListener("input", syncRules));

// ------------------------------------------------- password visibility
const eye = $("pw-eye");
function syncEye() {
  const shown = pw.type === "text";
  eye.innerHTML = shown ? ICONS.eyeOff : ICONS.eye;
  eye.setAttribute("aria-pressed", String(shown));
  eye.setAttribute("aria-label", shown ? "Hide passwords" : "Show passwords");
  eye.title = shown ? "Hide password" : "Show password";
}
eye.addEventListener("click", () => {
  const t = pw.type === "password" ? "text" : "password";
  pw.type = pw2.type = t;
  syncEye();
  pw.focus();
});
syncEye();

// ------------------------------------------------------ caps lock hint
const caps = $("caps");
const capsCheck = (e) => { if (e.getModifierState) caps.hidden = !e.getModifierState("CapsLock"); };
[pw, pw2].forEach((el) => {
  el.addEventListener("keydown", capsCheck);
  el.addEventListener("keyup", capsCheck);
  el.addEventListener("blur", () => { caps.hidden = true; });
});

// -------------------------------------------------------------- errors
function showError(text, field) {
  msg.innerHTML = alertBox("err", esc(text));
  if (field) { field.setAttribute("aria-invalid", "true"); field.focus(); }
  const card = $("auth-card");
  card.classList.remove("hold-nudge");
  void card.offsetWidth;                       // restart the nudge animation
  card.classList.add("hold-nudge");
}
[user, pw, pw2].forEach((el) => el.addEventListener("input", () => { el.removeAttribute("aria-invalid"); }));

// Only same-site paths are followed after sign-in (no open redirects).
function nextUrl() {
  const n = new URLSearchParams(location.search).get("next") || "/";
  return n.startsWith("/") && !n.startsWith("//") && !n.includes("\\") ? n : "/";
}

function busy(on) {
  submit.disabled = on;
  [user, pw, pw2, $("remember")].forEach((el) => { el.disabled = on; });
  document.querySelectorAll("#auth-mode button").forEach((b) => { b.disabled = on; });
  submit.innerHTML = on ? `<span class="spinner" aria-hidden="true"></span><span class="lbl">${COPY[mode].busy}</span>` : `<span class="lbl">${COPY[mode].btn}</span>`;
  submit.setAttribute("aria-busy", String(on));
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  msg.innerHTML = "";
  [user, pw, pw2].forEach((el) => el.removeAttribute("aria-invalid"));
  const username = user.value.trim(), password = pw.value;
  if (!username) return showError("Enter a username.", user);
  if (!password) return showError("Enter a password.", pw);
  if (mode === "register") {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/.test(username))
      return showError("Usernames are 3–32 characters: letters, numbers, dots, dashes or underscores, starting with a letter or number.", user);
    const r = syncRules();
    if (!r.len) return showError(`Use at least ${MIN_PW} characters for your password.`, pw);
    if (!r.match) return showError("The two passwords don't match.", pw2);
  }
  busy(true);
  try {
    await api(mode === "register" ? "/api/auth/register" : "/api/auth/login",
      { body: { username, password, remember: $("remember").checked } });
    submit.innerHTML = `${ICONS.check}<span class="lbl">${COPY[mode].done}</span>`;
    location.replace(nextUrl());
  } catch (err) {
    busy(false);
    const taken = err.status === 409, badName = mode === "register" && err.status === 422 && /username/i.test(err.message);
    if (!taken && !badName) { pw.value = ""; pw2.value = ""; syncRules(); }
    showError(err.message, taken || badName ? user : pw);
  }
});

// The button starts disabled in the HTML so the browser can never submit the form on its own
// (which would put the password in a request) before this script is ready.
submit.disabled = false;

// ------------------------------------- already signed in / sign-up closed
(async () => {
  try {
    const st = await api("/api/auth/status");
    if (st.mode === "off" || st.user) { location.replace(nextUrl()); return; }
    if (st.signup) {
      $("auth-mode").hidden = false;
      enhance(document);                          // tab pill glide on the Sign in / Create account switch
      if (location.hash === "#register") setMode("register", { focus: false });
      addEventListener("hashchange", () => {
        const m = location.hash === "#register" ? "register" : "signin";
        if (m !== mode) setMode(m);
      });
    } else if (location.hash === "#register") {
      history.replaceState(null, "", location.pathname + location.search);
    }
  } catch (err) {
    showError(err.message);
  }
})();
