/**
 * Growtopia monitor → EDIT satu pesan Discord (by messageId) dengan tampilan:
 *
 * Growtopia Status
 * 🟢 Online count: 72,234
 *
 * ◎ Moderator/Guardian Currently Online
 * caitriona (🟢 Online 💤 🥷) — 18 menit (21:42–22:00)
 * jackbowe  (🟢 Online) — 18 menit (21:42–22:00)
 *
 * 📅 Mods Seen Today (29 October 2025)
 * caitriona
 * jackbowe
 * misthios
 *
 * 🔧 Server Monitor
 * • Ban Rate: 5.00%
 * • Nuke World: 0
 * • Banned Player: 0
 * • Maintenance: OFF
 *
 * Footer: Last Update: 22:00:38 • Source: Yesterday at 23:00
 *
 * Node.js ≥ 18
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { setTimeout as wait } from "timers/promises";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONFIG_PATH = path.join(__dirname, "config.json");
const STATE_PATH = path.join(__dirname, "state.json");

if (!fs.existsSync(CONFIG_PATH)) {
  console.error(
    "config.json tidak ditemukan. Buat dari config.example.json lalu isi webhookId/webhookToken/messageId."
  );
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));

// ====== CONFIG ======
const SOURCE_URL = cfg.source_url;
const POLL_MS = Math.max(5, Number(cfg.poll_interval_seconds || 15)) * 1000;
const TZ = cfg.timezone || "Asia/Makassar";
const LOG = cfg.log_to_console !== false;

const WEBHOOK_ID = String(cfg.webhookId || "");
const WEBHOOK_TOK = String(cfg.webhookToken || "");
const MESSAGE_ID = String(cfg.messageId || "");

const USE_EMBED = cfg.use_embed !== false; // true → pakai embed
const POST_EVERY_TICK = cfg.post_every_tick === true;

const MIN_PLAYER_NOTIFY = Number(cfg.min_player_change_notify ?? 1);
const BANRATE_DELTA_NOTIFY = Number(cfg.banrate_delta_notify ?? 0.001);

// ====== HELPERS ======
function log(...a) {
  if (LOG) console.log(new Date().toISOString(), ...a);
}
function nowTs() {
  return Math.floor(Date.now() / 1000);
}
function fmtHMSLocalNow() {
  const d = new Date();
  return d.toLocaleTimeString("en-GB", { timeZone: TZ, hour12: false });
}
function fmtHM(ts) {
  const d = new Date(ts * 1000);
  return d.toLocaleTimeString("en-GB", {
    timeZone: TZ,
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
}
function humanDurMin(sec) {
  const m = Math.max(0, Math.ceil(sec / 60));
  return `${m} menit`;
}
function humanDurFull(sec) {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400);
  sec %= 86400;
  const h = Math.floor(sec / 3600);
  sec %= 3600;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (h) parts.push(`${h}h`);
  if (m) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.join(" ");
}
function prettyDayHeader(tsMs) {
  return new Date(tsMs).toLocaleDateString("en-GB", {
    timeZone: TZ,
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
}
function relHumanFromISO(iso) {
  if (!iso) return "-";
  const src = new Date(iso);
  const now = new Date();
  const daySrc = src.toLocaleDateString("en-GB", { timeZone: TZ });
  const dayNow = now.toLocaleDateString("en-GB", { timeZone: TZ });
  const hm = src.toLocaleTimeString("en-GB", {
    timeZone: TZ,
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
  if (daySrc === dayNow) return `Today at ${hm}`;
  // cek Yesterday
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const dayY = y.toLocaleDateString("en-GB", { timeZone: TZ });
  if (daySrc === dayY) return `Yesterday at ${hm}`;
  return ` ${hm}`;
}
function localDateKey(tsMs = Date.now()) {
  // "YYYY-MM-DD" in TZ (en-GB returns dd/mm/yyyy)
  const s = new Date(tsMs).toLocaleDateString("en-GB", { timeZone: TZ });
  const [dd, mm, yyyy] = s.split("/");
  return `${yyyy}-${mm}-${dd}`;
}

// ====== STATE ======
let state = {
  players_last: null,
  banrate_last: null,
  server_maint_last: null,
  nuke_world_last: null,
  ban_player_last: null,

  // mods: name -> rec
  // rec: { currently_online, _session_start, first_seen_ts, last_seen_ts, last_session_seconds, last_idle, last_undercover }
  mods: {},

  // "Mods Seen Today"
  seen_today_date: null, // "YYYY-MM-DD" local
  seen_today: [], // unique names
};

if (fs.existsSync(STATE_PATH)) {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
    if (s && typeof s === "object") {
      state = {
        ...state,
        ...s,
        mods: s.mods || {},
        seen_today: Array.isArray(s.seen_today) ? s.seen_today : [],
      };
    }
  } catch (e) {
    log("Gagal load state.json (pakai default):", e.message);
  }
}

function saveState() {
  try {
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  } catch (e) {
    log("Gagal simpan state:", e.message);
  }
}

// ====== IO ======
async function fetchSource() {
  const r = await fetch(SOURCE_URL, { cache: "no-store" });
  if (!r.ok) throw new Error(`Fetch source ${r.status}`);
  return r.json();
}

function discordEditUrl() {
  if (!WEBHOOK_ID || !WEBHOOK_TOK || !MESSAGE_ID) {
    throw new Error(
      "Harap isi webhookId/webhookToken/messageId pada config.json"
    );
  }
  return `https://discord.com/api/v10/webhooks/${WEBHOOK_ID}/${WEBHOOK_TOK}/messages/${MESSAGE_ID}`;
}

async function discordEditMessage(payload) {
  const url = discordEditUrl();
  const res = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (res.status === 429) {
    const data = await res.json().catch(() => ({}));
    const retry = Math.ceil((data.retry_after ?? 1) * 1000);
    log("Rate limited. Retry after", retry, "ms");
    await wait(retry);
    return discordEditMessage(payload);
  }
  if (!res.ok) {
    const t = await res.text();
    log("PATCH failed:", res.status, t);
  } else {
    log("Discord message edited.");
  }
}

// ====== CORE ======
function computeEventsAndState(src) {
  const now = nowTs();
  const evs = [];

  // reset seen_today saat ganti tanggal lokal
  const todayKey = localDateKey();
  if (state.seen_today_date !== todayKey) {
    state.seen_today_date = todayKey;
    state.seen_today = [];
  }

  // players
  const players = Number(src.count_player || 0);
  if (state.players_last === null) state.players_last = players;
  else if (Math.abs(players - state.players_last) >= MIN_PLAYER_NOTIFY) {
    evs.push({
      type: "players_changed",
      before: state.players_last,
      after: players,
    });
    state.players_last = players;
  }

  // banrate
  const br = Number(src.ban_rate ?? 0);
  if (state.banrate_last === null) state.banrate_last = br;
  else if (Math.abs(br - state.banrate_last) >= BANRATE_DELTA_NOTIFY) {
    evs.push({
      type: "banrate_changed",
      before: state.banrate_last,
      after: br,
    });
    state.banrate_last = br;
  }

  // maintenance
  const sm = !!src.server_maintance;
  if (state.server_maint_last === null) state.server_maint_last = sm;
  else if (sm !== state.server_maint_last) {
    evs.push({
      type: "maintenance_changed",
      before: state.server_maint_last,
      after: sm,
    });
    state.server_maint_last = sm;
  }

  // nuke & ban player
  const nw = Number(src.nuke_world || 0);
  if (state.nuke_world_last === null) state.nuke_world_last = nw;
  else if (nw !== state.nuke_world_last) {
    evs.push({
      type: "nuke_world_changed",
      before: state.nuke_world_last,
      after: nw,
    });
    state.nuke_world_last = nw;
  }

  const bp = Number(src.ban_player || 0);
  if (state.ban_player_last === null) state.ban_player_last = bp;
  else if (bp !== state.ban_player_last) {
    evs.push({
      type: "ban_player_changed",
      before: state.ban_player_last,
      after: bp,
    });
    state.ban_player_last = bp;
  }

  // mods present
  const arr = Array.isArray(src.mods) ? src.mods : [];
  const present = new Set(arr.map((m) => m.name));

  for (const m of arr) {
    const name = m.name;
    const rec = state.mods[name] || {
      currently_online: false,
      _session_start: null,
      first_seen_ts: null,
      last_seen_ts: null,
      last_session_seconds: 0,
      last_idle: false,
      last_undercover: false,
    };

    if (!rec.currently_online) {
      rec.currently_online = true;
      rec._session_start = now;
      rec.first_seen_ts = rec.first_seen_ts || now;
      evs.push({
        type: "mod_online",
        name,
        at: now,
        idle: !!m.idle,
        undercover: !!m.undercover,
      });
    }

    // seen today
    if (!state.seen_today.includes(name)) state.seen_today.push(name);

    // update flags & last seen from source
    rec.last_seen_ts = m.updated ? Number(m.updated) : now;
    rec.last_idle = !!m.idle;
    rec.last_undercover = !!m.undercover;

    state.mods[name] = rec;
  }

  // went offline
  for (const name of Object.keys(state.mods)) {
    if (!present.has(name)) {
      const rec = state.mods[name];
      if (rec.currently_online) {
        const start = rec._session_start || now;
        const dur = Math.max(0, now - start);
        rec.currently_online = false;
        rec._session_start = null;
        rec.last_seen_ts = now;
        rec.last_session_seconds = dur; // simpan sesi terakhir
        evs.push({ type: "mod_offline", name, at: now, dur });
      }
      state.mods[name] = rec;
    }
  }

  return evs;
}

// ====== RENDER ======
function buildServerMonitorBlock(src) {
  const br = state.banrate_last ?? Number(src.ban_rate ?? 0);
  const brPct = (br * 100).toFixed(2) + "%";
  const nw = Number(src.nuke_world || 0);
  const bp = Number(src.ban_player || 0);
  const maint = src.server_maintance ? "true" : "false";
  return [
    "🔧 **Server Monitor**",
    `<a:ban:1426380504613126226>  Ban Rate: ${brPct}`,
    `<:gm_nuke:1276619444772405319> Nuke World: ${nw}`,
    `<:BAN:1388470399167369258> Banned Player: ${bp}`,
    `:tools:  Maintenance: ${maint}`,
  ].join("\n");
}

function buildOnlineModsBlock() {
  const rows = [];
  const now = nowTs();
  // stabil: urutkan alfabetis
  const names = Object.keys(state.mods).sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const rec = state.mods[name];
    if (!rec.currently_online) continue;
    const start = rec._session_start || now;
    const durText = humanDurMin(now - start);
    const startHM = fmtHM(start);
    const endHM = fmtHM(now);
    const idleIcon = rec.last_idle ? " " : "";
    const ucIcon = rec.last_undercover ? " 🥷" : "";
    rows.push(
      `${name} (<a:ONLINE:1196722325463248937> Online${idleIcon}${ucIcon}) — ${durText} (${startHM}–${endHM})`
    );
  }
  return rows.length ? rows.join("\n") : "_No moderators online_";
}

function buildSeenTodayBlock() {
  const dayHeader = prettyDayHeader(Date.now());
  const list = state.seen_today.length ? state.seen_today.join("\n") : "_None_";
  return { title: `📅 **Mods Seen Today (${dayHeader})**`, list };
}

function buildEmbed(src) {
  const players = state.players_last ?? Number(src.count_player || 0);

  const onlineBlock = buildOnlineModsBlock();
  const seen = buildSeenTodayBlock();
  const serverBlock = buildServerMonitorBlock(src);

  const description = [
    `<a:ONLINE:1196722325463248937> **Online count:** ${players.toLocaleString(
      "en-US"
    )}`,
    ``,
    `<:Ubisoft:1299677503102914634> **Moderator/Guardian Currently Online**`,
    onlineBlock,
    ``,
    `${seen.title}`,
    seen.list,
    ``,
    serverBlock,
  ].join("\n");

  const footerText = `Last Update: ${fmtHMSLocalNow()} `;

  return {
    title: "Growtopia Status",
    description,
    color: 0x57f287, // green-ish
    timestamp: new Date().toISOString(),
    footer: { text: footerText },
  };
}

function buildPlainText(src) {
  const players = state.players_last ?? Number(src.count_player || 0);
  const onlineBlock = buildOnlineModsBlock();
  const seen = buildSeenTodayBlock();
  const serverBlock = buildServerMonitorBlock(src);

  const lines = [
    `**Growtopia Status**`,
    `<a:ONLINE:1196722325463248937> Online count: ${players.toLocaleString(
      "en-US"
    )}`,
    ``,
    `<:Ubisoft:1299677503102914634> **Moderator/Guardian Currently Online**`,
    onlineBlock,
    ``,
    `${seen.title}`,
    seen.list,
    ``,
    serverBlock,
    ``,
    `Last Update: ${fmtHMSLocalNow()}`,
  ];
  return lines.join("\n");
}

// ====== LOOP ======
async function tick() {
  let src;
  try {
    src = await fetchSource();
  } catch (e) {
    log("Fetch error:", e.message);
    return;
  }

  const evs = computeEventsAndState(src);

  if (POST_EVERY_TICK || evs.length > 0) {
    const payload = USE_EMBED
      ? { embeds: [buildEmbed(src)] }
      : { content: buildPlainText(src) };

    await discordEditMessage(payload);
  }

  saveState();
}

async function main() {
  if (!WEBHOOK_ID || !WEBHOOK_TOK || !MESSAGE_ID) {
    console.error(
      "Isi webhookId, webhookToken, dan messageId pada config.json"
    );
    process.exit(1);
  }

  log("Start monitor:", SOURCE_URL, "| poll:", POLL_MS, "ms | tz:", TZ);
  while (true) {
    try {
      await tick();
    } catch (e) {
      log("Tick error:", e.message);
    }
    await wait(POLL_MS);
  }
}

process.on("SIGINT", () => {
  log("SIGINT");
  saveState();
  process.exit(0);
});
process.on("SIGTERM", () => {
  log("SIGTERM");
  saveState();
  process.exit(0);
});

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
