// GSM radio-planning interface.
// No radio computation happens here: every change is sent to back_end.compute
// (POST /api/compute) and the UI only displays the result.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const nf = {};
const fmt = (x, d = 2) => {
  if (x == null || !Number.isFinite(x)) return "—";
  nf[d] ??= new Intl.NumberFormat("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  return nf[d].format(x).replace(/^[-\u2212](0(?:\.0+)?)$/, "$1");
};
const fmtInt = (x) => fmt(Math.round(x), 0);
const fmtSmart = (x) => fmt(x, Number.isInteger(x) ? 0 : Math.abs(x) < 10 ? 2 : 1);
const sign = (x, d = 2) => (x > 0 ? "+" : x < 0 ? "−" : "") + fmt(Math.abs(x), d);
const displayNum = (v) => (v == null ? "" : String(v));

const ICONS = {
  check: '<path d="M20 6L9 17l-5-5"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
  chev: '<path d="M6 9l6 6 6-6"/>',
  hex: '<path d="M12 2l8.7 5v10L12 22l-8.7-5V7z"/>',
  bolt: '<path d="M13 2L4 14h8l-1 8 9-12h-8z"/>',
  wave: '<path d="M2 12h3l3-8 4 16 3-8h7"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  signal: '<path d="M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01"/>',
  map: '<path d="M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3z"/><path d="M9 3v15M15 6v15"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  pointer: '<path d="M4 4l7 17 2.5-7.5L21 11z"/>',
};
const icon = (name, cls = "") => `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
const hexSwatch = (color, size = 16) =>
  `<svg class="hexsw" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path d="M12 1.5l9.1 5.25v10.5L12 22.5l-9.1-5.25V6.75z" fill="${color}" fill-opacity=".75" stroke="${color}" stroke-width="1.5"/></svg>`;

const state = {
  schema: null,
  params: {},
  saved: null,
  result: null,
  errors: {},
  selected: null,
  focusGroup: null,
  labelMode: localStorage.getItem("labelMode") || "group",
  showMotif: true,
  showReuse: true,
  reportOnly: false,
};
const spec = (key) => state.schema.params.find((s) => s.key === key);

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
async function api(method, url, params) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: params === undefined ? undefined : JSON.stringify({ params }),
  });
  if (res.headers.get("Content-Type")?.startsWith("image/")) return { res, ok: res.ok };
  const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  return { res, ok: res.ok, body };
}

function parseNum(v) {
  if (typeof v === "number") return v;
  let s = String(v ?? "").trim().replace(/[\s\u202f]/g, "");
  if (!s.includes(".") && (s.match(/,/g) || []).length === 1) s = s.replace(",", ".");
  if (s === "") return "";
  const n = Number(s);
  return Number.isFinite(n) ? n : String(v);
}

function collectParams() {
  const out = {};
  for (const s of state.schema.params) {
    const v = state.params[s.key];
    if (s.choices) out[s.key] = v;
    else if (s.nullable && (v === null || v === "")) out[s.key] = null;
    else out[s.key] = parseNum(v);
  }
  return out;
}

const canonical = (p) => JSON.stringify(Object.keys(p).sort().map((k) => [k, p[k]]));

// ---------------------------------------------------------------------------
// Computation (debounced, stale responses ignored)
// ---------------------------------------------------------------------------
let computeTimer = null;
let computeSeq = 0;
function scheduleCompute(delay = 140) {
  clearTimeout(computeTimer);
  computeTimer = setTimeout(recompute, delay);
  updateSaveState();
}

async function recompute() {
  const seq = ++computeSeq;
  let r;
  try {
    r = await api("POST", "/api/compute", collectParams());
  } catch {
    if (seq === computeSeq) toast("ko", "Server unreachable", "Restart python front_end.py");
    return;
  }
  if (seq !== computeSeq) return;
  if (!r.ok) {
    state.errors = r.body.fields || {};
    if (!r.body.fields) toast("ko", "Computation error", r.body.error);
    renderErrors();
    updateSaveState();
    return;
  }
  state.errors = {};
  state.result = r.body;
  renderErrors();
  render();
}

// ---------------------------------------------------------------------------
// Form
// ---------------------------------------------------------------------------
function fieldHTML(key, opts = {}) {
  const s = spec(key);
  const id = `f-${key}`;
  const unit = opts.unit ?? s.unit ?? "";
  const tip = `<button type="button" class="info" data-tip="${esc(s.help)}" aria-label="Help: ${esc(s.help)}">i</button>`;
  const input = `<input id="${id}" data-key="${key}" inputmode="decimal" spellcheck="false" ${opts.placeholder ? `placeholder="${esc(opts.placeholder)}"` : ""}>`;
  const wrap = opts.stepper
    ? `<div class="input-wrap"><button type="button" class="step" data-step="-1" data-key="${key}" aria-label="Decrease">−</button>${input}<button type="button" class="step" data-step="1" data-key="${key}" aria-label="Increase">+</button></div>`
    : `<div class="input-wrap">${input}${unit ? `<span class="unit">${unit}</span>` : ""}</div>`;
  const slider = opts.slider
    ? `<input type="range" data-range="${key}" min="${s.min}" max="${opts.sliderMax ?? s.max}" step="${s.step}" aria-label="${esc(s.label)}">`
    : "";
  return `<div class="field ${opts.stepper ? "stepper" : ""}" data-field="${key}" ${opts.hidden ? "hidden" : ""}>
    <label for="${id}">${esc(opts.label ?? s.label)} ${tip}</label>${wrap}${slider}
    <div class="field-error"></div>${opts.note ? `<div class="field-note" id="note-${key}"></div>` : ""}
  </div>`;
}

function sectionHTML(id, title, iconName, body, meta = "") {
  const open = localStorage.getItem(`sec-${id}`) !== "closed";
  return `<details class="section" data-sec="${id}" ${open ? "open" : ""}>
    <summary><span class="sec-icon">${icon(iconName)}</span>${title}<span class="sec-meta" id="meta-${id}">${meta}</span>${icon("chev", "chev")}</summary>
    ${body}
  </details>`;
}

function buildForm() {
  const sc = state.schema;
  const chips = sc.valid_N.map((n) => `<button type="button" class="chip" data-n="${n}" aria-pressed="false">${n}<span class="mark"></span></button>`).join("");
  const envs = Object.entries(sc.environments)
    .map(([k, e]) => `<button type="button" data-env="${k}" data-n="${e.n}" aria-pressed="false">${e.label}<small>n = ${displayNum(e.n)}</small></button>`)
    .join("");
  const allocs = Object.entries(sc.allocations)
    .map(([k, label]) => `<button type="button" data-alloc="${k}" aria-pressed="false">${label.replace(" (round-robin)", "")}</button>`)
    .join("");

  $("#params-form").innerHTML = [
    sectionHTML("motif", "Cluster & interference", "hex", `
      <div class="field"><div class="field-label">Cluster size N
        <button type="button" class="info" data-tip="${esc(spec("N").help)} Green dot: SIR ≥ threshold with the current exponent n.">i</button></div>
        <div class="chips" id="n-chips" role="group" aria-label="Cluster size">${chips}</div>
        <div class="chips-legend"><span><i style="background:var(--ok)"></i>SIR compliant</span><span><i style="background:var(--ko-strong)"></i>SIR too low</span></div>
        <div class="field-error" data-err="N"></div>
      </div>
      <div class="motif-meta" id="motif-meta"></div>
      ${fieldHTML("SIR_min_dB", { slider: true })}`),
    sectionHTML("prop", "Propagation", "signal", `
      <div class="field"><div class="field-label">Environment
        <button type="button" class="info" data-tip="Preset for the path-loss exponent n of the log-distance model.">i</button></div>
        <div class="seg block" id="env-seg">${envs}<button type="button" data-env="custom" aria-pressed="false" tabindex="-1">Custom<small>free n</small></button></div>
      </div>
      ${fieldHTML("Pathloss_exp", { slider: true })}
      ${fieldHTML("d0_km")}
      <div class="field"><div class="field-label">Reference path loss PL(d₀)
        <button type="button" class="info" data-tip="${esc(spec("PL_d0_dB").help)}">i</button></div>
        <div class="seg block" id="pld0-seg"><button type="button" data-mode="free" aria-pressed="true">Free space (Friis)</button><button type="button" data-mode="fixed" aria-pressed="false">Fixed value</button></div>
        <div class="field-note" id="note-pld0"></div>
      </div>
      ${fieldHTML("PL_d0_dB", { label: "Fixed PL(d₀)", hidden: true })}`),
    sectionHTML("power", "Power budget", "bolt", `
      <div class="grid-2">${fieldHTML("P_BTS_dBm")}${fieldHTML("P_MS_dBm")}</div>
      ${fieldHTML("P_sens_dBm")}
      <div class="field-note" id="note-power"></div>`),
    sectionHTML("spectrum", "Spectrum", "wave", `<div class="grid-2">${fieldHTML("N_f")}${fieldHTML("f_port_MHz")}</div>`),
    sectionHTML("traffic", "Traffic", "users", `
      <div class="grid-2">${fieldHTML("Dst_ab")}${fieldHTML("zone_km2")}</div>
      ${fieldHTML("T_act", { slider: true, unit: "", note: true })}`),
    sectionHTML("map", "Map & allocation", "map", `
      <div class="field"><div class="field-label">Frequency allocation
        <button type="button" class="info" data-tip="${esc(spec("allocation").help)}">i</button></div>
        <div class="seg block" id="alloc-seg">${allocs}</div>
      </div>
      <div class="grid-2">${fieldHTML("grid_rows", { stepper: true })}${fieldHTML("grid_cols", { stepper: true })}</div>`),
  ].join("");

  $("#alloc-switch").innerHTML = allocs;
  syncForm();
}

/** Copy state.params into every control (except the field being edited). */
function syncForm() {
  const p = state.params;
  for (const input of $$("#params-form input[data-key]")) {
    if (document.activeElement !== input) input.value = displayNum(p[input.dataset.key]);
  }
  for (const range of $$("#params-form input[data-range]")) {
    const v = parseNum(p[range.dataset.range]);
    if (typeof v === "number") range.value = v;
    paintRange(range);
  }
  syncPressedOnly();
  $$("#alloc-seg button, #alloc-switch button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.alloc === p.allocation)));
  const fixed = p.PL_d0_dB !== null && p.PL_d0_dB !== undefined;
  $$("#pld0-seg button").forEach((b) => b.setAttribute("aria-pressed", String((b.dataset.mode === "fixed") === fixed)));
  $('[data-field="PL_d0_dB"]').hidden = !fixed;
}

function paintRange(range) {
  const pct = ((range.value - range.min) / (range.max - range.min)) * 100;
  range.style.setProperty("--pct", `${pct}%`);
}

function setParam(key, value, { sync = true } = {}) {
  state.params[key] = value;
  if (sync) syncForm();
  scheduleCompute();
}

function bindForm() {
  const form = $("#params-form");
  form.addEventListener("submit", (e) => e.preventDefault());
  form.addEventListener("input", (e) => {
    const t = e.target;
    if (t.dataset.key) {
      state.params[t.dataset.key] = t.value;
      const range = $(`input[data-range="${t.dataset.key}"]`);
      const v = parseNum(t.value);
      if (range && typeof v === "number") { range.value = v; paintRange(range); }
      if (t.dataset.key === "Pathloss_exp" || t.dataset.key === "N") syncPressedOnly();
      scheduleCompute(220);
    } else if (t.dataset.range) {
      state.params[t.dataset.range] = Number(t.value);
      paintRange(t);
      $(`#f-${t.dataset.range}`).value = displayNum(Number(t.value));
      syncPressedOnly();
      scheduleCompute(60);
    }
  });
  form.addEventListener("focusout", (e) => {
    const t = e.target;
    if (t.dataset?.key) {
      const v = parseNum(t.value);
      if (typeof v === "number") t.value = displayNum(v);
    }
  });
  form.addEventListener("keydown", (e) => {
    const t = e.target;
    if (!t.dataset?.key || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    const s = spec(t.dataset.key);
    const v = parseNum(t.value);
    if (typeof v !== "number") return;
    e.preventDefault();
    const step = s.step * (e.shiftKey ? 10 : 1) * (e.key === "ArrowUp" ? 1 : -1);
    const next = Math.min(s.max, Math.max(s.min, +(v + step).toFixed(6)));
    t.value = displayNum(next);
    setParam(t.dataset.key, next, { sync: false });
    syncForm();
  });
  form.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.classList.contains("info")) return;
    if (b.matches("#n-chips .chip")) setParam("N", Number(b.dataset.n));
    else if (b.dataset.env && b.dataset.env !== "custom") setParam("Pathloss_exp", Number(b.dataset.n));
    else if (b.dataset.alloc) setParam("allocation", b.dataset.alloc);
    else if (b.dataset.mode) {
      const fixed = b.dataset.mode === "fixed";
      const current = state.result?.link.PL_d0;
      setParam("PL_d0_dB", fixed ? (state.params.PL_d0_dB ?? (current != null ? Math.round(current * 10) / 10 : 90)) : null);
    } else if (b.dataset.step) {
      const key = b.dataset.key;
      const s = spec(key);
      const v = parseNum(state.params[key]);
      const base = typeof v === "number" ? v : s.default;
      setParam(key, Math.min(s.max, Math.max(s.min, base + Number(b.dataset.step) * s.step)));
    }
  });
  form.addEventListener("toggle", (e) => {
    const d = e.target;
    if (d.matches?.("details.section")) localStorage.setItem(`sec-${d.dataset.sec}`, d.open ? "open" : "closed");
  }, true);
  $("#alloc-switch").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-alloc]");
    if (b) setParam("allocation", b.dataset.alloc);
  });
}

/** Update only the pressed states (without rewriting the field being edited). */
function syncPressedOnly() {
  const p = state.params;
  $$("#n-chips .chip").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.n) === parseNum(p.N))));
  let envMatch = false;
  $$("#env-seg button").forEach((b) => {
    const on = b.dataset.env === "custom" ? !envMatch : Number(b.dataset.n) === parseNum(p.Pathloss_exp);
    envMatch ||= on;
    b.setAttribute("aria-pressed", String(on));
  });
}

function renderErrors() {
  for (const field of $$("#params-form .field[data-field]")) {
    const msg = state.errors[field.dataset.field];
    field.classList.toggle("invalid", Boolean(msg));
    $(".field-error", field).textContent = msg || "";
  }
  const nErr = $('[data-err="N"]');
  nErr.textContent = state.errors.N || "";
  nErr.style.display = state.errors.N ? "block" : "";
  const invalid = Object.keys(state.errors).length > 0;
  $("#stale-note").hidden = !invalid;
  $(".main").classList.toggle("stale", invalid);
  $("#btn-export").disabled = invalid;
  $("#btn-save").disabled = invalid;
}

// ---------------------------------------------------------------------------
// Save / reload / export
// ---------------------------------------------------------------------------
function isDirty() {
  if (!state.result || !state.saved) return false;
  return canonical(state.result.params) !== state.saved || canonical(collectParams()) !== canonical(state.result.params);
}

function updateSaveState() {
  const el = $("#save-state");
  const invalid = Object.keys(state.errors).length > 0;
  const dirty = invalid || isDirty();
  el.dataset.state = invalid ? "invalid" : dirty ? "dirty" : "clean";
  $(".txt", el).textContent = invalid ? "Invalid parameters" : dirty ? "Unsaved changes" : "params.json up to date";
  $("#btn-save").classList.toggle("primary-soft", dirty);
  $("#btn-revert").disabled = !dirty;
}

async function save() {
  if (Object.keys(state.errors).length) return toast("ko", "Cannot save", "Fix the fields in red first.");
  const btn = $("#btn-save");
  btn.classList.add("busy");
  const r = await api("PUT", "/api/params", collectParams()).finally(() => btn.classList.remove("busy"));
  if (!r.ok) {
    state.errors = r.body.fields || {};
    renderErrors();
    return toast("ko", "Save rejected", r.body.error);
  }
  state.saved = canonical(r.body.params);
  updateSaveState();
  toast("ok", "Parameters saved", r.body.path);
}

async function loadSaved({ notify = false } = {}) {
  const r = await api("GET", "/api/params");
  state.params = { ...r.body.params };
  state.saved = canonical(r.body.params);
  if (state.schema) { syncForm(); await recompute(); }
  if (r.body.warning) toast("ko", "params.json", r.body.warning);
  else if (notify) toast("ok", "Parameters reloaded", "params.json values restored.");
}

async function exportPng() {
  if (Object.keys(state.errors).length) return;
  const btn = $("#btn-export");
  btn.classList.add("busy");
  $("span", btn).textContent = "Exporting…";
  try {
    const { res, ok } = await api("POST", "/api/export", collectParams());
    if (!ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1] || "plan.png";
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast("ok", "Cell plan exported as PNG", res.headers.get("X-Export-Path") || name);
  } catch (err) {
    toast("ko", "Export failed", String(err.message || err));
  } finally {
    btn.classList.remove("busy");
    $("span", btn).textContent = "Export PNG";
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function render() {
  const res = state.result;
  if (!res) return;
  if (state.selected && !res.map.cells.some((c) => c.id === state.selected)) state.selected = null;
  if (state.focusGroup && state.focusGroup > res.params.N) state.focusGroup = null;
  renderSidebarNotes(res);
  renderVerdict(res);
  renderKpis(res);
  renderMap(res);
  renderLegend(res);
  renderInspector(res);
  renderFreq(res);
  renderCompare(res);
  renderCalc(res);
  updateSaveState();
}

function renderSidebarNotes(res) {
  const { link, core, cluster, params: p } = res;
  for (const chip of $$("#n-chips .chip")) {
    const sir = cluster.SIR_by_N[chip.dataset.n];
    const mark = $(".mark", chip);
    mark.className = `mark ${sir >= p.SIR_min_dB - 1e-9 ? "ok" : "ko"}`;
    chip.title = `N = ${chip.dataset.n}: SIR = ${fmt(sir)} dB`;
  }
  $("#motif-meta").innerHTML = `<span>i = <b>${cluster.i}</b>, j = <b>${cluster.j}</b> · D/R = √${3 * p.N} = <b>${fmt(core.q)}</b></span>` +
    `<span>${cluster.N_min_for_SIR ? `Smallest compliant N: <b>${cluster.N_min_for_SIR}</b>` : "no compliant N ≤ 100"}</span>`;
  $("#note-pld0").innerHTML = link.PL_d0_mode === "free space"
    ? `PL(d₀) = <b>${fmt(link.PL_d0)} dB</b> at ${fmtSmart(p.f_port_MHz)} MHz, d₀ = ${fmtSmart(p.d0_km)} km`
    : `Fixed value: PL(d₀) = <b>${fmt(link.PL_d0)} dB</b>`;
  $("#note-power").innerHTML = `P<sub>TX</sub> = min(BTS, MS) = <b>${fmtSmart(link.P_TX)} dBm</b> (${link.limiting_link} link) · G<sub>ant</sub> = ${fmtSmart(link.G_ant)} dB lump sum`;
  $("#note-T_act").innerHTML = `${fmt(p.T_act * 100, 0)}% of subscribers active simultaneously`;
  $("#meta-motif").textContent = `N = ${p.N}`;
  $("#meta-prop").textContent = `n = ${displayNum(p.Pathloss_exp)}`;
  $("#meta-power").textContent = `MAPL ${fmt(link.MAPL, 1)} dB`;
  $("#meta-spectrum").textContent = `${p.N_f} channels`;
  $("#meta-traffic").textContent = `${fmtSmart(p.Dst_ab)} subs/km²`;
  $("#meta-map").textContent = `${p.grid_rows} × ${p.grid_cols}`;
}

function renderVerdict(res) {
  const { core, cluster, params: p, map } = res;
  const capMsg = core.max_radius_capacity_km != null
    ? `reduce R to ${fmt(core.max_radius_capacity_km)} km (micro-cells, sectorisation) or increase N_f`
    : "increase N_f";
  let cls, title, sub, action = "";
  if (!core.SIR_ok) {
    cls = "ko";
    title = `Cluster N = ${p.N} non-compliant`;
    sub = `SIR = ${fmt(core.SIR_dB)} dB < ${fmtSmart(p.SIR_min_dB)} dB required (margin ${sign(core.SIR_margin_dB)} dB).`;
    if (cluster.N_min_for_SIR && cluster.N_min_for_SIR !== p.N) {
      sub += ` The smallest compliant cluster with n = ${displayNum(p.Pathloss_exp)} is N = ${cluster.N_min_for_SIR}.`;
      action = `<button class="btn small primary" data-apply-n="${cluster.N_min_for_SIR}">Apply N = ${cluster.N_min_for_SIR}</button>`;
    }
  } else if (!core.capacity_ok) {
    cls = "warn";
    title = "Interference under control, insufficient capacity";
    sub = `${fmtInt(core.active)} active users per cell for ${core.channels_min} channels: ${capMsg}.`;
  } else {
    cls = "ok";
    title = `Compliant plan — cluster N = ${p.N}`;
    sub = `SIR ${fmt(core.SIR_dB)} dB (margin ${sign(core.SIR_margin_dB)} dB), ${fmt(core.load * 100, 0)}% channel load.`;
  }
  const check = (ok, label) => `<span class="check ${ok ? "ok" : "ko"}">${icon(ok ? "check" : "x")}${label}</span>`;
  const el = $("#verdict");
  el.className = `verdict ${cls}`;
  el.innerHTML = `
    <div class="v-title"><span class="v-badge">${icon(cls === "ok" ? "check" : "alert")}</span>
      <span>${title}<span class="v-sub">${sub}</span></span></div>
    <div class="checks">
      ${check(core.SIR_ok, `SIR ≥ ${fmtSmart(p.SIR_min_dB)} dB`)}
      ${check(map.cochannel_ok, "Co-channel ≥ D")}
      ${check(core.capacity_ok, "Capacity")}
    </div>${action}`;
}

const kpiPrev = {};
function kpi(id, { label, sym, value, unit, sub, cls = "", bar = "" }) {
  const changed = kpiPrev[id] !== undefined && kpiPrev[id] !== value;
  kpiPrev[id] = value;
  return `<div class="kpi ${cls} ${changed ? "flash" : ""}" data-kpi="${id}">
    <div class="k-label"><span title="${esc(label)}">${label}</span><span class="k-sym">${sym}</span></div>
    <div class="k-value">${value}<small>${unit}</small></div>
    <div class="k-sub" title="${esc(sub.replace(/<[^>]+>/g, ""))}">${sub}</div>${bar}</div>`;
}

function renderKpis(res) {
  const { core, link, params: p } = res;
  const sirMax = Math.max(core.SIR_dB, p.SIR_min_dB) * 1.3 || 1;
  const sirBar = `<div class="bar"><div class="fill" style="width:${Math.max(0, Math.min(100, (core.SIR_dB / sirMax) * 100))}%;background:${core.SIR_ok ? "var(--ok)" : "var(--ko-strong)"}"></div><div class="tick" style="left:${(p.SIR_min_dB / sirMax) * 100}%" title="Threshold ${fmtSmart(p.SIR_min_dB)} dB"></div></div>`;
  const loadPct = Math.min(100, core.load * 100);
  const loadBar = `<div class="bar"><div class="fill" style="width:${loadPct}%;background:${core.capacity_ok ? "var(--ok)" : "var(--ko-strong)"}"></div></div>`;
  const groupsTxt = core.channels_min === core.channels_max
    ? `${core.channels_min} channels per group` : `groups of ${core.channels_max} or ${core.channels_min} channels`;
  $("#kpis").innerHTML = [
    kpi("R", { label: "Cell radius", sym: "R", value: fmt(core.R_km), unit: "km", sub: `MAPL ${fmt(link.MAPL, 1)} dB · PL(d₀) ${fmt(link.PL_d0, 1)} dB` }),
    kpi("D", { label: "Reuse distance", sym: "D", value: fmt(core.D_km), unit: "km", sub: `co-channel distance · D/R = √(3·${p.N}) = ${fmt(core.q)}` }),
    kpi("SIR", { label: "S/I ratio", sym: "SIR", value: fmt(core.SIR_dB), unit: "dB", cls: core.SIR_ok ? "ok" : "ko", sub: `threshold ${fmtSmart(p.SIR_min_dB)} dB · margin ${sign(core.SIR_margin_dB)} dB`, bar: sirBar }),
    kpi("CH", { label: "Channels per cell", sym: "N<sub>f</sub>/N", value: fmt(core.channels_exact), unit: "", sub: groupsTxt }),
    kpi("AB", { label: "Subscribers per cell", sym: "S·Dst", value: fmtInt(core.subscribers), unit: "subs", sub: `area ${fmt(core.area_km2, 1)} km² · ${fmtSmart(p.Dst_ab)} subs/km²` }),
    kpi("ACT", { label: "Active users", sym: "×T<sub>act</sub>", value: fmtInt(core.active), unit: `/ ${core.channels_min} ch.`, cls: core.capacity_ok ? "ok" : "ko", sub: core.capacity_ok ? `load ${fmt(core.load * 100, 0)}%` : `overload ×${fmt(core.load, 1)} · max density ${fmt(core.max_density, 2)} subs/km²`, bar: loadBar }),
  ].join("");
}

// --- Map --------------------------------------------------------------------
const hexPath = (x, y, r) => {
  let d = "";
  for (let k = 0; k < 6; k++) {
    const a = (Math.PI / 180) * (60 * k - 90);
    d += `${k ? "L" : "M"}${(x + r * Math.cos(a)).toFixed(4)} ${(y + r * Math.sin(a)).toFixed(4)}`;
  }
  return `${d}Z`;
};
const hexVerts = (x, y, r) => Array.from({ length: 6 }, (_, k) => {
  const a = (Math.PI / 180) * (60 * k - 90);
  return [x + r * Math.cos(a), y + r * Math.sin(a)];
});
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function niceLength(target) {
  const p = 10 ** Math.floor(Math.log10(target));
  return [1, 2, 5, 10].map((m) => m * p).reduce((best, v) => (Math.abs(v - target) < Math.abs(best - target) ? v : best));
}
function niceCeil(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((x) => x >= v - 1e-12);
}

function renderMap(res) {
  const svg = $("#map");
  const { cells, radius_km: R } = res.map;
  const D = res.core.D_km;
  const colors = Object.fromEntries(res.groups.map((g) => [g.group, g.color]));
  const xs = cells.map((c) => c.x), ys = cells.map((c) => c.y);
  const minX = Math.min(...xs) - R * 1.1, maxX = Math.max(...xs) + R * 1.1;
  const minY = Math.min(...ys) - R * 1.25, maxY = Math.max(...ys) + R * 2.0;
  svg.setAttribute("viewBox", `${minX} ${minY} ${maxX - minX} ${maxY - minY}`);

  const sel = cells.find((c) => c.id === state.selected);
  const focusGroup = sel ? sel.group : state.focusGroup;
  svg.classList.toggle("has-focus", Boolean(focusGroup));

  const fs = R * 0.36;
  const parts = [];
  for (const c of cells) {
    let label = "";
    if (state.labelMode === "group") label = `<text class="lbl" x="${c.x}" y="${c.y - R * 0.1}" font-size="${fs}">G${c.group}</text><text class="sub" x="${c.x}" y="${c.y + R * 0.3}" font-size="${fs * 0.55}">${c.channels.length} ch.</text>`;
    else if (state.labelMode === "count") label = `<text class="lbl" x="${c.x}" y="${c.y - R * 0.08}" font-size="${fs * 1.05}">${c.channels.length}</text><text class="sub" x="${c.x}" y="${c.y + R * 0.32}" font-size="${fs * 0.5}">channels</text>`;
    const cls = ["cell", c.id === state.selected ? "sel" : "", focusGroup && c.group === focusGroup ? "peer" : ""].join(" ");
    parts.push(`<g class="${cls}" data-id="${c.id}"><path d="${hexPath(c.x, c.y, R)}" fill="${colors[c.group]}"/>${label}</g>`);
  }

  if (state.showMotif) {
    const edges = new Map();
    for (const c of cells.filter((c) => c.ref)) {
      const v = hexVerts(c.x, c.y, R);
      v.forEach((a, k) => {
        const b = v[(k + 1) % 6];
        const key = [a, b].map((p) => p.map((n) => n.toFixed(3)).join(",")).sort().join("|");
        const e = edges.get(key);
        edges.set(key, e ? { ...e, n: e.n + 1 } : { a, b, n: 1 });
      });
    }
    const d = [...edges.values()].filter((e) => e.n === 1).map((e) => `M${e.a[0]} ${e.a[1]}L${e.b[0]} ${e.b[1]}`).join("");
    parts.push(`<path class="motif" d="${d}"/>`);
  }

  const tag = (x, y, text) => {
    const tfs = R * 0.26;
    const w = text.length * tfs * 0.56 + tfs;
    return `<g class="reuse-tag"><rect x="${x - w / 2}" y="${y - tfs * 0.8}" width="${w}" height="${tfs * 1.6}" rx="${tfs * 0.4}"/><text x="${x}" y="${y}" font-size="${tfs}">${text}</text></g>`;
  };
  if (state.showReuse) {
    const origin = sel || cells.find((c) => c.q === 0 && c.r === 0);
    const twins = cells.filter((c) => c.group === origin.group && c !== origin);
    const near = twins.filter((c) => dist(c, origin) <= D * (1 + 1e-6));
    if (sel) {
      parts.push(`<circle class="reuse-circle" cx="${sel.x}" cy="${sel.y}" r="${D}"/>`);
      for (const t of near) parts.push(`<line class="reuse-line" x1="${sel.x}" y1="${sel.y}" x2="${t.x}" y2="${t.y}"/>`);
    } else if (near.length) {
      const t = near.reduce((a, b) => (Math.atan2(a.y - origin.y, a.x - origin.x) < Math.atan2(b.y - origin.y, b.x - origin.x) ? a : b));
      parts.push(`<line class="reuse-line" x1="${origin.x}" y1="${origin.y}" x2="${t.x}" y2="${t.y}" marker-start="url(#arr)" marker-end="url(#arr)"/>`);
    }
    if (near.length) {
      const t = sel ? near[0] : near.reduce((a, b) => (Math.atan2(a.y - origin.y, a.x - origin.x) < Math.atan2(b.y - origin.y, b.x - origin.x) ? a : b));
      parts.push(tag((origin.x + t.x) / 2, (origin.y + t.y) / 2, `D = ${fmt(D)} km`));
    }
  }

  // Scale bar.
  const L = niceLength(R * 2);
  const sx = minX + R * 0.5, sy = maxY - R * 0.45;
  parts.push(`<g class="scale"><line x1="${sx}" y1="${sy}" x2="${sx + L}" y2="${sy}"/><line x1="${sx}" y1="${sy - R * 0.12}" x2="${sx}" y2="${sy + R * 0.12}"/><line x1="${sx + L}" y1="${sy - R * 0.12}" x2="${sx + L}" y2="${sy + R * 0.12}"/><text x="${sx + L / 2}" y="${sy - R * 0.28}" font-size="${R * 0.24}" text-anchor="middle">${fmtSmart(L)} km</text></g>`);

  const mk = R * 0.22;
  svg.innerHTML = `<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="${mk}" markerHeight="${mk}" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" style="fill:var(--ko-strong)"/></marker></defs>${parts.join("")}`;
}

function renderLegend(res) {
  const counts = {};
  for (const c of res.map.cells) counts[c.group] = (counts[c.group] || 0) + 1;
  $("#legend").innerHTML = res.groups.map((g) => `<button type="button" data-group="${g.group}" aria-pressed="${state.focusGroup === g.group}" title="Highlight the ${counts[g.group] || 0} cells of group G${g.group}">
      ${hexSwatch(g.color)}G${g.group}<span class="cnt">${g.count} ch.</span></button>`).join("");
}

function renderInspector(res) {
  const el = $("#inspector");
  const { map, core, params: p, cluster } = res;
  const sel = map.cells.find((c) => c.id === state.selected);
  if (!sel) {
    el.innerHTML = `
      <div class="eyebrow">Map</div>
      <h4>Grid ${map.rows} × ${map.cols}</h4>
      <dl>
        <dt>Cells</dt><dd>${map.cells.length}</dd>
        <dt>Cluster</dt><dd>N = ${p.N} (i = ${cluster.i}, j = ${cluster.j})</dd>
        <dt>Radius R</dt><dd>${fmt(core.R_km)} km</dd>
        <dt>Distance D</dt><dd>${fmt(core.D_km)} km</dd>
        <dt>Min. co-channel</dt><dd class="${map.cochannel_ok ? "ok-text" : "ko-text"}">${map.min_cochannel_km == null ? "—" : `${fmt(map.min_cochannel_km)} km`} ${map.cochannel_ok ? "✓" : "✗"}</dd>
        <dt>Groups</dt><dd>${res.groups.length} × ${core.channels_min === core.channels_max ? core.channels_min : `${core.channels_max}/${core.channels_min}`} ch.</dd>
      </dl>
      <hr class="sep">
      <div class="empty">
        <div class="empty-ill">${icon("pointer")}</div>
        Click a cell to show its group, its exact channel list and its co-channel cells. Hover for a preview, <kbd>Esc</kbd> to deselect.
      </div>`;
    return;
  }
  const group = res.groups.find((g) => g.group === sel.group);
  const twins = map.cells.filter((c) => c.group === sel.group && c !== sel);
  const nearest = twins.length ? Math.min(...twins.map((c) => dist(c, sel))) : null;
  const okNear = nearest == null || nearest >= core.D_km * (1 - 1e-6);
  el.innerHTML = `
    <div class="eyebrow">Cell row ${sel.row + 1} · column ${sel.col + 1}</div>
    <h4>${hexSwatch(group.color, 22)}Group G${sel.group}</h4>
    <dl>
      <dt>Assigned channels</dt><dd>${group.count}</dd>
      <dt>Centre (x, y)</dt><dd>${fmt(sel.x, 1)}, ${fmt(-sel.y, 1)} km</dd>
      <dt>Co-channel cells</dt><dd>${twins.length} on the map</dd>
      <dt>Nearest co-channel</dt><dd class="${okNear ? "ok-text" : "ko-text"}">${nearest == null ? "—" : `${fmt(nearest)} km ${okNear ? "≥ D ✓" : "< D ✗"}`}</dd>
    </dl>
    <div class="eyebrow" style="display:flex;justify-content:space-between;align-items:center">Channels
      <button class="btn small ghost" data-copy-channels="${sel.group}" title="Copy the list">${icon("copy")}Copy</button></div>
    <div class="ch-list">${group.channels.map((c) => `<span class="ch">${c}</span>`).join("")}</div>
    <hr class="sep">
    <button class="btn small" data-deselect style="width:100%;justify-content:center">Deselect</button>`;
}

function bindMap() {
  const svg = $("#map");
  const tip = $("#map-tip");
  const wrap = $(".map-wrap");
  svg.addEventListener("mousemove", (e) => {
    const g = e.target.closest(".cell");
    if (!g || !state.result) { tip.hidden = true; return; }
    const c = state.result.map.cells.find((x) => x.id === g.dataset.id);
    const group = state.result.groups[c.group - 1];
    tip.innerHTML = `<b><span class="sw" style="background:${group.color}"></span>Group G${c.group}</b> <span class="dim">· R${c.row + 1} C${c.col + 1}</span><br>${group.count} channels: ${esc(group.label.length > 80 ? `${group.label.slice(0, 80)}…` : group.label)}`;
    tip.hidden = false;
    placeTip(tip, wrap, e);
  });
  svg.addEventListener("mouseleave", () => { tip.hidden = true; });
  svg.addEventListener("click", (e) => {
    const g = e.target.closest(".cell");
    state.selected = g && g.dataset.id !== state.selected ? g.dataset.id : null;
    state.focusGroup = null;
    rerenderPlan();
  });
  $("#legend").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-group]");
    if (!b) return;
    const g = Number(b.dataset.group);
    state.focusGroup = state.focusGroup === g ? null : g;
    state.selected = null;
    rerenderPlan();
  });
  $("#inspector").addEventListener("click", (e) => {
    if (e.target.closest("[data-deselect]")) { state.selected = null; rerenderPlan(); }
    const cp = e.target.closest("[data-copy-channels]");
    if (cp) copyText(state.result.groups[cp.dataset.copyChannels - 1].channels.join(", "), "Channel list copied");
  });
  $("#label-mode").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (!b) return;
    state.labelMode = b.dataset.v;
    localStorage.setItem("labelMode", state.labelMode);
    $$("#label-mode button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    rerenderPlan();
  });
  $$("#label-mode button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.v === state.labelMode)));
  $("#opt-motif").addEventListener("change", (e) => { state.showMotif = e.target.checked; rerenderPlan(); });
  $("#opt-reuse").addEventListener("change", (e) => { state.showReuse = e.target.checked; rerenderPlan(); });
}

function rerenderPlan() {
  if (!state.result) return;
  renderMap(state.result);
  renderLegend(state.result);
  renderInspector(state.result);
}

function placeTip(tip, wrap, e) {
  const r = wrap.getBoundingClientRect();
  let x = e.clientX - r.left + 14;
  let y = e.clientY - r.top + 14;
  if (x + tip.offsetWidth > r.width - 8) x = e.clientX - r.left - tip.offsetWidth - 14;
  if (y + tip.offsetHeight > r.height - 8) y = e.clientY - r.top - tip.offsetHeight - 14;
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

// --- Frequencies ---------------------------------------------------------
function renderFreq(res) {
  const { params: p, groups } = res;
  $("#freq-nf").textContent = p.N_f;
  $("#freq-n").textContent = p.N;
  const rem = p.N_f % p.N;
  const remTxt = rem
    ? `${p.N_f} = ${p.N} × ${Math.floor(p.N_f / p.N)} + ${rem}: the ${rem} remaining channel${rem > 1 ? "s go to groups G1 to G" + rem : " goes to group G1"}.`
    : `${p.N_f} is a multiple of ${p.N}: every group has ${p.N_f / p.N} channels.`;
  $("#freq-desc").textContent = p.allocation === "contiguous"
    ? `Contiguous allocation: each group gets a block of consecutive channels — simple, but adjacent channels share the same cell. ${remTxt}`
    : `Interleaved allocation: channel c → group ((c − 1) mod ${p.N}) + 1, so two channels in the same cell are at least ${p.N} channels apart. ${remTxt}`;

  // Spectrum
  const svg = $("#spectrum");
  const W = Math.max(400, svg.clientWidth || 1000);
  const H = 92, top = 4, barH = 52;
  const bw = W / p.N_f;
  const owner = new Array(p.N_f + 1);
  groups.forEach((g) => g.channels.forEach((c) => { owner[c] = g; }));
  let bars = "";
  for (let c = 1; c <= p.N_f; c++) {
    const g = owner[c];
    bars += `<rect class="ch-bar" data-ch="${c}" data-g="${g.group}" x="${(c - 1) * bw}" y="${top}" width="${Math.max(bw - (bw > 4 ? 1 : 0), 0.5)}" height="${barH}" rx="${bw > 6 ? 1.5 : 0}" fill="${g.color}"/>`;
  }
  const tickStep = niceLength(p.N_f / 10);
  let ticks = "";
  for (let c = tickStep; c <= p.N_f; c += tickStep) {
    const x = (c - 0.5) * bw;
    ticks += `<line x1="${x}" x2="${x}" y1="${top + barH + 2}" y2="${top + barH + 7}"/><text x="${x}" y="${top + barH + 20}" text-anchor="middle">${c}</text>`;
  }
  ticks += `<text x="${bw / 2}" y="${top + barH + 20}" text-anchor="start">1</text><text x="${W}" y="${H - 2}" text-anchor="end">channel no.</text>`;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = bars + ticks;

  // Group table
  const counts = {};
  for (const c of res.map.cells) counts[c.group] = (counts[c.group] || 0) + 1;
  const minGap = (ch) => (ch.length < 2 ? null : Math.min(...ch.slice(1).map((c, i) => c - ch[i])));
  $("#groups-table").innerHTML = `<table class="data"><thead><tr>
      <th>Group</th><th class="r">Channels</th><th class="r" title="Smallest spacing between two channels of the same group">Min. spacing</th><th class="r">Cells (map)</th><th>Channel list</th></tr></thead><tbody>
      ${groups.map((g) => `<tr><td><span class="grp-cell">${hexSwatch(g.color, 18)}G${g.group}</span></td>
        <td class="r">${g.count}</td><td class="r">${minGap(g.channels) ?? "—"}</td><td class="r">${counts[g.group] || 0}</td>
        <td><div class="ch-list">${g.channels.map((c) => `<span class="ch">${c}</span>`).join("")}</div></td></tr>`).join("")}
    </tbody></table>`;
}

function bindSpectrum() {
  const svg = $("#spectrum");
  const tip = $("#spec-tip");
  const wrap = $(".spectrum-wrap");
  svg.addEventListener("mousemove", (e) => {
    const r = e.target.closest("rect.ch-bar");
    if (!r) { tip.hidden = true; svg.classList.remove("has-focus"); return; }
    const g = state.result.groups[r.dataset.g - 1];
    $$("rect.ch-bar", svg).forEach((x) => x.classList.toggle("on", x.dataset.g === r.dataset.g));
    svg.classList.add("has-focus");
    tip.innerHTML = `<b>Channel ${r.dataset.ch}</b> → <span class="sw" style="background:${g.color}"></span><b>G${g.group}</b><br><span class="dim">${g.count} channels in this group</span>`;
    tip.hidden = false;
    placeTip(tip, wrap, e);
  });
  svg.addEventListener("mouseleave", () => { tip.hidden = true; svg.classList.remove("has-focus"); });
  new ResizeObserver(() => state.result && renderFreq(state.result)).observe(svg);
}

// --- Comparison -------------------------------------------------------
function motifRows(res) {
  const rows = res.comparison.motifs;
  return state.reportOnly ? rows.filter((r) => [3, 7, 9].includes(r.N)) : rows;
}

function renderCompare(res) {
  const p = res.params;
  const ok = (b, yes = "Compliant", no = "Non-compliant") => `<span class="pill ${b ? "ok" : "ko"}">${b ? "✓" : "✗"} ${b ? yes : no}</span>`;
  $("#motifs-table").innerHTML = `<table class="data"><thead><tr>
      <th>Cluster N</th><th class="r">(i, j)</th><th class="r">R (km)</th><th class="r">D (km)</th><th class="r">SIR (dB)</th><th>SIR ≥ ${fmtSmart(p.SIR_min_dB)} dB</th>
      <th class="r">Channels / cell</th><th class="r">Subscribers / cell</th><th class="r">Active</th></tr></thead><tbody>
      ${motifRows(res).map((r) => `<tr class="clickable ${r.N === p.N ? "current" : ""}" data-apply-n="${r.N}">
        <td><b>${r.N}</b></td><td class="r">(${r.i}, ${r.j})</td><td class="r">${fmt(r.R_km)}</td><td class="r">${fmt(r.D_km)}</td>
        <td class="r"><b>${fmt(r.SIR_dB)}</b></td><td>${ok(r.SIR_ok)}</td>
        <td class="r">${fmt(r.channels_exact)}</td><td class="r">${fmtInt(r.subscribers)}</td><td class="r">${fmtInt(r.active)}</td></tr>`).join("")}
    </tbody></table>`;

  const envCurrent = (e) => Math.abs(e.n - p.Pathloss_exp) < 1e-9;
  $("#env-table").innerHTML = `<table class="data"><thead><tr>
      <th>Environment</th><th class="r">n</th><th class="r">R (km)</th><th class="r">Area (km²)</th>
      <th class="r" title="Sites needed to cover ${fmtSmart(p.zone_km2)} km²">Coverage sites</th><th class="r" title="Sites needed to carry the zone's traffic">Capacity sites</th><th class="r">SIR N = ${p.N}</th></tr></thead><tbody>
      ${res.comparison.environments.map((e) => `<tr class="clickable ${envCurrent(e) ? "current" : ""}" data-apply-exp="${e.n}">
        <td><b>${e.label}</b></td><td class="r">${displayNum(e.n)}</td><td class="r">${fmt(e.R_km)}</td><td class="r">${fmt(e.area_km2, 1)}</td>
        <td class="r">${fmtInt(e.sites_coverage)}</td><td class="r">${fmtInt(e.sites_capacity)}</td>
        <td class="r"><span class="pill ${e.SIR_ok ? "ok" : "ko"}">${fmt(e.SIR_dB)}</span></td></tr>`).join("")}
    </tbody></table>`;

  renderSirChart(res);
  renderDensityChart(res);
}

function renderSirChart(res) {
  const p = res.params;
  const rows = motifRows(res);
  const W = 560, H = 280, m = { l: 44, r: 16, t: 22, b: 40 };
  const yMax = Math.ceil((Math.max(p.SIR_min_dB, ...rows.map((r) => r.SIR_dB)) + 4) / 5) * 5;
  const y = (v) => m.t + (H - m.t - m.b) * (1 - Math.max(0, v) / yMax);
  const slot = (W - m.l - m.r) / rows.length;
  const bw = Math.min(56, slot * 0.6);
  let out = "";
  for (let v = 0; v <= yMax; v += 5) out += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/><text x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  rows.forEach((r, i) => {
    const x = m.l + slot * i + (slot - bw) / 2;
    out += `<g class="clickable" data-apply-n="${r.N}" style="cursor:pointer"><title>N = ${r.N}: ${fmt(r.SIR_dB)} dB</title>
      <rect class="${r.SIR_ok ? "bar-ok" : "bar-ko"} ${r.N === p.N ? "bar-cur" : ""}" x="${x}" y="${y(r.SIR_dB)}" width="${bw}" height="${y(0) - y(r.SIR_dB)}" rx="5"/>
      <text class="val" x="${x + bw / 2}" y="${y(r.SIR_dB) - 6}" text-anchor="middle">${fmt(r.SIR_dB, 1)}</text>
      <text class="xlab" x="${x + bw / 2}" y="${H - m.b + 18}" text-anchor="middle">N = ${r.N}</text></g>`;
  });
  out += `<line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${y(0)}" y2="${y(0)}"/>`;
  out += `<line class="thr" x1="${m.l}" x2="${W - m.r}" y1="${y(p.SIR_min_dB)}" y2="${y(p.SIR_min_dB)}"/><text class="thr-label halo" x="${m.l + 6}" y="${y(p.SIR_min_dB) - 6}">Min. SIR ${fmtSmart(p.SIR_min_dB)} dB</text>`;
  out += `<text x="12" y="${m.t - 8}">dB</text>`;
  const svg = $("#sir-chart");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = out;
}

function renderDensityChart(res) {
  const { core, params: p } = res;
  const svg = $("#density-chart");
  const W = 560, H = 280, m = { l: 52, r: 18, t: 18, b: 42 };
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const perDensity = core.area_km2 * p.T_act; // active users per cell for 1 sub/km²
  if (perDensity <= 0) {
    svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">Zero activity rate: no traffic demand.</text>`;
    return;
  }
  const caps = res.comparison.motifs.filter((r) => [3, 7, 9, p.N].includes(r.N));
  const maxCapDensity = Math.max(...caps.map((c) => c.channels_min)) / perDensity;
  const xTop = niceCeil(Math.max(p.Dst_ab * 1.25, maxCapDensity * 1.4));
  const yMin = 1;
  const yMax = 10 ** Math.ceil(Math.log10(Math.max(perDensity * xTop, ...caps.map((c) => c.channels_min)) * 1.2));
  const x = (v) => m.l + (W - m.l - m.r) * (v / xTop);
  const y = (v) => m.t + (H - m.t - m.b) * (1 - (Math.log10(Math.max(v, yMin)) - Math.log10(yMin)) / (Math.log10(yMax) - Math.log10(yMin)));
  let out = "";
  for (let e = 0; 10 ** e <= yMax; e++) out += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(10 ** e)}" y2="${y(10 ** e)}"/><text x="${m.l - 8}" y="${y(10 ** e) + 4}" text-anchor="end">${fmtInt(10 ** e)}</text>`;
  const step = niceLength(xTop / 5);
  for (let v = 0; v <= xTop + 1e-9; v += step) out += `<text x="${x(v)}" y="${H - m.b + 16}" text-anchor="middle">${fmtSmart(+v.toFixed(3))}</text>`;
  out += `<text x="${(m.l + W - m.r) / 2}" y="${H - 6}" text-anchor="middle">Subscriber density (subs/km²) — logarithmic vertical scale</text>`;
  out += `<line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${H - m.b}" y2="${H - m.b}"/>`;

  const pts = [];
  for (let i = 1; i <= 120; i++) { const d = (xTop * i) / 120; if (perDensity * d >= yMin) pts.push(`${x(d).toFixed(1)},${y(perDensity * d).toFixed(1)}`); }
  if (pts.length) {
    const firstX = pts[0].split(",")[0];
    out += `<path class="area-demand" d="M${firstX},${H - m.b}L${pts.join("L")}L${x(xTop)},${H - m.b}Z"/><polyline class="line-demand" points="${pts.join(" ")}"/>`;
  }
  const palette = { 3: "#F28E2B", 7: "#9467F0", 9: "#17A9C4" };
  let lastY = -Infinity;
  [...caps].sort((a, b) => b.channels_min - a.channels_min).forEach((c) => {
    const color = palette[c.N] || "var(--accent)";
    const ly = y(c.channels_min);
    const ty = ly - 5 - lastY < 13 ? ly + 14 : ly - 5;
    lastY = ty;
    out += `<line class="line-cap" x1="${m.l}" x2="${W - m.r}" y1="${ly}" y2="${ly}" style="stroke:${color}"/>
      <text class="halo" x="${W - m.r - 4}" y="${ty}" text-anchor="end" style="fill:${color};font-weight:650">N = ${c.N}: ${c.channels_min} channels${c.N === p.N ? " (current)" : ""}</text>`;
  });
  const cur = caps.find((c) => c.N === p.N);
  if (cur && cur.max_density != null && cur.max_density <= xTop) {
    out += `<line x1="${x(cur.max_density)}" x2="${x(cur.max_density)}" y1="${m.t}" y2="${H - m.b}" style="stroke:var(--ink-2);stroke-dasharray:2 3"/>
      <text class="lbl-strong halo" x="${x(cur.max_density) + 6}" y="${H - m.b - 8}">max. density ${fmt(cur.max_density)} subs/km² (N = ${p.N})</text>`;
  }
  out += `<circle class="dot-cur" cx="${x(p.Dst_ab)}" cy="${y(core.active)}" r="6"/><text class="lbl-strong halo" x="${x(p.Dst_ab) - 10}" y="${y(core.active) - 10}" text-anchor="end">${fmtInt(core.active)} active / cell</text>`;
  svg.innerHTML = out;
}

function tableToTsv(headers, rows) {
  return [headers, ...rows].map((r) => r.join("\t")).join("\n");
}

function bindCompare() {
  const pane = $('[data-pane="compare"]');
  pane.addEventListener("click", (e) => {
    const n = e.target.closest("[data-apply-n]");
    if (n) { setParam("N", Number(n.dataset.applyN)); toast("ok", `Cluster N = ${n.dataset.applyN} applied`); return; }
    const ex = e.target.closest("[data-apply-exp]");
    if (ex) { setParam("Pathloss_exp", Number(ex.dataset.applyExp)); toast("ok", `Exponent n = ${displayNum(Number(ex.dataset.applyExp))} applied`); }
  });
  $("#opt-report").addEventListener("change", (e) => { state.reportOnly = e.target.checked; renderCompare(state.result); });
  $("#btn-copy-motifs").addEventListener("click", () => {
    const rows = motifRows(state.result).map((r) => [r.N, fmt(r.R_km), fmt(r.D_km), fmt(r.SIR_dB), fmt(r.channels_exact), fmtInt(r.subscribers)]);
    copyText(tableToTsv(["Cluster (N)", "R (km)", "D (km)", "SIR (dB)", "Channels / cell", "Subscribers / cell"], rows), "Comparison table copied", "Paste it into Excel, Word or PowerPoint.");
  });
  $("#btn-copy-env").addEventListener("click", () => {
    const rows = state.result.comparison.environments.map((e) => [e.label, displayNum(e.n), fmt(e.R_km), fmt(e.area_km2, 1), e.sites_coverage, e.sites_capacity, fmt(e.SIR_dB)]);
    copyText(tableToTsv(["Environment", "n", "R (km)", "Area (km²)", "Coverage sites", "Capacity sites", `SIR N=${state.result.params.N} (dB)`], rows), "Environment table copied");
  });
}

// --- Calculation details ---------------------------------------------------
function renderCalc(res) {
  const { link: lb, core: c, params: p, cluster } = res;
  const v = (x) => `<span class="v">${x}</span>`;
  const r = (x) => `<span class="res">${x}</span>`;
  const pld0 = lb.PL_d0_mode === "free space"
    ? `<i>PL</i>(<i>d</i>₀) = 20 log₁₀(${v(fmtSmart(p.d0_km))}) + 20 log₁₀(${v(fmtSmart(p.f_port_MHz))}) + 32.45 = ${r(`${fmt(lb.PL_d0)} dB`)}`
    : `<i>PL</i>(<i>d</i>₀) fixed = ${r(`${fmt(lb.PL_d0)} dB`)}`;
  const rem = p.N_f % p.N, base = Math.floor(p.N_f / p.N);
  const steps = [
    ["Selected transmit power", "§4.1",
      `<i>P</i><sub>TX</sub> = min(<i>P</i><sub>BTS</sub>, <i>P</i><sub>MS</sub>) = min(${v(fmtSmart(p.P_BTS_dBm))}, ${v(fmtSmart(p.P_MS_dBm))}) = ${r(`${fmtSmart(lb.P_TX)} dBm`)}`,
      `Most constraining direction: ${lb.limiting_link}.`],
    ["Maximum allowable path loss", "§4.1",
      `<i>MAPL</i> = <i>P</i><sub>TX</sub> − <i>P</i><sub>sens</sub> + <i>G</i><sub>ant</sub> = ${v(fmtSmart(lb.P_TX))} − (${v(fmtSmart(p.P_sens_dBm))}) + ${v(fmtSmart(lb.G_ant))} = ${r(`${fmt(lb.MAPL)} dB`)}`,
      "G_ant = 2 dB: lump-sum transmit + receive antenna gain."],
    ["Reference path loss", "§4.1", pld0,
      lb.PL_d0_mode === "free space" ? "Free space (Friis) at distance d₀, d in km and f in MHz." : "Value set by the user."],
    ["Cell radius", "§4.1",
      `<i>E</i> = (<i>MAPL</i> − <i>PL</i>(<i>d</i>₀)) / (10 <i>n</i>) = (${v(fmt(lb.MAPL))} − ${v(fmt(lb.PL_d0))}) / (10 × ${v(displayNum(p.Pathloss_exp))}) = ${v(fmt(Math.log10(c.R_km / p.d0_km), 4))}<br><i>R</i> = <i>d</i>₀ · 10<sup><i>E</i></sup> = ${v(fmtSmart(p.d0_km))} × 10<sup>${fmt(Math.log10(c.R_km / p.d0_km), 4)}</sup> = ${r(`${fmt(c.R_km, 3)} km`)}`,
      "Solution of PL(R) = MAPL with the log-distance model."],
    ["Reuse distance", "§4.2",
      `<i>N</i> = <i>i</i>² + <i>i·j</i> + <i>j</i>² = ${cluster.i}² + ${cluster.i}·${cluster.j} + ${cluster.j}² = ${v(p.N)}<br><i>D</i> = <i>R</i> √(3<i>N</i>) = ${v(fmt(c.R_km, 3))} × √${3 * p.N} = ${r(`${fmt(c.D_km)} km`)}`,
      `Reuse ratio D/R = ${fmt(c.q, 3)}.`],
    ["Signal-to-interference ratio", "§4.3",
      `<i>S/I</i> = ⅙ (<i>D/R</i>)<sup><i>n</i></sup> = ⅙ × ${v(fmt(c.q, 3))}<sup>${displayNum(p.Pathloss_exp)}</sup> = ${v(fmt(c.SIR_lin))}<br><i>S/I</i><sub>dB</sub> = 10 log₁₀(${fmt(c.SIR_lin)}) = ${r(`${fmt(c.SIR_dB)} dB`)}`,
      `${c.SIR_ok ? "≥" : "<"} min. SIR ${fmtSmart(p.SIR_min_dB)} dB → <b class="${c.SIR_ok ? "ok-text" : "ko-text"}">${c.SIR_ok ? "compliant cluster" : "non-compliant cluster"}</b> (6 first-tier interferers).`],
    ["Channels per cell", "§4.4 · §4.5",
      `<i>N</i><sub>f</sub> / <i>N</i> = ${v(p.N_f)} / ${v(p.N)} = ${r(fmt(c.channels_exact))}`,
      rem ? `${p.N_f} = ${p.N} × ${base} + ${rem} → ${rem} group(s) of ${base + 1} channels and ${p.N - rem} of ${base}.` : `Even split: ${base} channels per group.`],
    ["Cell area", "§4.4",
      `<i>S</i> = (3√3 / 2) · <i>R</i>² = 2.598 × ${v(fmt(c.R_km, 3))}² = ${r(`${fmt(c.area_km2)} km²`)}`, "Regular hexagon of radius R."],
    ["Subscribers and active users", "§4.4",
      `Subscribers = <i>S</i> · <i>Dst</i><sub>ab</sub> = ${v(fmt(c.area_km2))} × ${v(fmtSmart(p.Dst_ab))} = ${r(fmtInt(c.subscribers))}<br>Active = Subscribers · <i>T</i><sub>act</sub> = ${v(fmtInt(c.subscribers))} × ${v(displayNum(p.T_act))} = ${r(fmt(c.active, 1))}`,
      c.capacity_ok ? `≤ ${c.channels_min} channels: sufficient capacity (load ${fmt(c.load * 100, 0)}%).`
        : `> ${c.channels_min} channels: <b class="ko-text">insufficient capacity (×${fmt(c.load, 1)})</b> — max. R for capacity: ${fmt(c.max_radius_capacity_km)} km.`],
    ["Number of sites for the zone", "analysis",
      `Coverage: ⌈${v(fmtSmart(p.zone_km2))} / ${fmt(c.area_km2)}⌉ = ${v(c.sites_coverage)}<br>Capacity: ⌈${fmtSmart(p.zone_km2)} × ${fmtSmart(p.Dst_ab)} × ${displayNum(p.T_act)} / ${c.channels_min}⌉ = ${v(c.sites_capacity)}<br>Sites required = ${r(fmtInt(c.sites_required))}`,
      c.sites_capacity > c.sites_coverage ? "Capacity-limited network: subscriber density requires more cells than coverage does." : "Coverage-limited network (radio range)."],
  ];
  $("#calc-steps").innerHTML = steps.map(([t, ref, m, note]) => `<li><h4>${t}<span class="ref">${ref}</span></h4><div class="math">${m}</div><p>${note}</p></li>`).join("");
}

// ---------------------------------------------------------------------------
// Misc: tabs, theme, toasts, tooltips, shortcuts
// ---------------------------------------------------------------------------
function toast(kind, title, detail = "") {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.innerHTML = `${icon(kind === "ok" ? "check" : "alert")}<div><b>${esc(title)}</b>${detail ? `<small>${esc(detail)}</small>` : ""}</div>`;
  $("#toasts").append(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 250); }, kind === "ok" ? 2800 : 5000);
}

async function copyText(text, title, detail) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = Object.assign(document.createElement("textarea"), { value: text });
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  toast("ok", title, detail);
}

function bindChrome() {
  $(".tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-tab]");
    if (!b) return;
    $$(".tabs button[data-tab]").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    $$(".tab-body").forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.tab; });
    localStorage.setItem("tab", b.dataset.tab);
    if (b.dataset.tab === "freq" && state.result) renderFreq(state.result);
  });
  const savedTab = localStorage.getItem("tab");
  if (savedTab) $(`.tabs button[data-tab="${savedTab}"]`)?.click();

  $("#btn-theme").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("theme", next);
  });
  $("#btn-save").addEventListener("click", save);
  $("#btn-export").addEventListener("click", exportPng);
  $("#btn-revert").addEventListener("click", () => loadSaved({ notify: true }));
  $("#btn-defaults").addEventListener("click", () => {
    state.params = { ...state.schema.defaults };
    syncForm();
    scheduleCompute(0);
    toast("ok", "Default values loaded", "Click Save to write them to params.json.");
  });
  $("#verdict").addEventListener("click", (e) => {
    const b = e.target.closest("[data-apply-n]");
    if (b) setParam("N", Number(b.dataset.applyN));
  });

  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); save(); }
    else if (mod && e.key.toLowerCase() === "e") { e.preventDefault(); exportPng(); }
    else if (e.key === "Escape" && (state.selected || state.focusGroup)) { state.selected = null; state.focusGroup = null; rerenderPlan(); }
  });
  window.addEventListener("beforeunload", (e) => { if (isDirty()) e.preventDefault(); });

  // Tooltips: a single floating element, never clipped by the sidebar.
  const tip = Object.assign(document.createElement("div"), { className: "ui-tip", role: "tooltip" });
  document.body.append(tip);
  const show = (e) => {
    const t = e.target.closest?.("[data-tip]");
    if (!t) return;
    tip.textContent = t.dataset.tip;
    tip.classList.add("on");
    const r = t.getBoundingClientRect();
    const w = tip.offsetWidth, h = tip.offsetHeight;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(8, Math.min(left, innerWidth - w - 8));
    const top = r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  };
  const hide = (e) => { if (e.target.closest?.("[data-tip]")) tip.classList.remove("on"); };
  document.addEventListener("mouseover", show);
  document.addEventListener("focusin", show);
  document.addEventListener("mouseout", hide);
  document.addEventListener("focusout", hide);
}

function renderSkeleton() {
  $("#kpis").innerHTML = Array.from({ length: 6 }, () => `<div class="kpi"><div class="skeleton" style="height:12px;width:60%"></div><div class="skeleton" style="height:28px;width:70%;margin-top:10px"></div><div class="skeleton" style="height:10px;width:85%;margin-top:10px"></div></div>`).join("");
  $("#verdict").innerHTML = `<div class="skeleton" style="height:30px;width:100%"></div>`;
}

async function init() {
  renderSkeleton();
  bindChrome();
  try {
    const [schema] = await Promise.all([api("GET", "/api/schema"), loadSaved()]);
    state.schema = schema.body;
  } catch {
    toast("ko", "Server unreachable", "Run: python front_end.py");
    return;
  }
  buildForm();
  bindForm();
  bindMap();
  bindSpectrum();
  bindCompare();
  await recompute();
}

init();
