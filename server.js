require('dotenv').config();
const express = require('express');
const cors = require('cors');
const cron = require('node-cron');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json());
app.use(cors());

const BOT_TOKEN = process.env.BOT_TOKEN;
const USERS_FILE = path.join(__dirname, 'users.json');
const NOTES_FILE = path.join(__dirname, 'notes.json');

// Task notifications: 00:00, 12:00, 19:00
const NOTIFY_HOURS = [0, 12, 19];
// Notes notifications: 06:00, 16:00
const NOTES_NOTIFY_HOURS = [6, 16];

const MSG_INCOMPLETE = 'сегодня ты еще не выполнил свой план на день, не забудь про него! 🔥';
const MSG_COMPLETE   = 'сегодня все дела сделаны молодец, можешь отдыхать! 🎉';

// ── Storage ──────────────────────────────────────────────────────────────────

function loadUsers() {
  if (!fs.existsSync(USERS_FILE)) return {};
  try { return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')); } catch { return {}; }
}

function saveUsers(users) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
}

// notes.json structure: { "userId": { "2026-03-23": "note text", ... } }
function loadNotes() {
  if (!fs.existsSync(NOTES_FILE)) return {};
  try { return JSON.parse(fs.readFileSync(NOTES_FILE, 'utf8')); } catch { return {}; }
}

function saveNotes(notes) {
  fs.writeFileSync(NOTES_FILE, JSON.stringify(notes, null, 2));
}

// ── API ───────────────────────────────────────────────────────────────────────

// Register user (called on app open)
app.post('/api/register', (req, res) => {
  const { userId, chatId, timezoneOffset } = req.body;
  if (!userId || !chatId) return res.status(400).json({ ok: false, error: 'missing fields' });

  const users = loadUsers();
  users[String(userId)] = {
    chatId: String(chatId),
    timezoneOffset: timezoneOffset ?? 0,
    allDone: false,
    registeredAt: new Date().toISOString(),
  };
  saveUsers(users);
  console.log(`Registered user ${userId} (tz offset ${timezoneOffset})`);
  res.json({ ok: true });
});

// Update task completion status
app.post('/api/status', (req, res) => {
  const { userId, allDone } = req.body;
  if (!userId) return res.status(400).json({ ok: false, error: 'missing userId' });

  const users = loadUsers();
  if (users[String(userId)]) {
    users[String(userId)].allDone = Boolean(allDone);
    saveUsers(users);
  }
  res.json({ ok: true });
});

// Save note for a specific date
// Body: { userId, date: "YYYY-MM-DD", text }
app.post('/api/notes', (req, res) => {
  const { userId, date, text } = req.body;
  if (!userId || !date) return res.status(400).json({ ok: false, error: 'missing fields' });

  const notes = loadNotes();
  if (!notes[String(userId)]) notes[String(userId)] = {};

  if (text && text.trim()) {
    notes[String(userId)][date] = text.trim();
  } else {
    delete notes[String(userId)][date];
  }
  saveNotes(notes);
  res.json({ ok: true });
});

// Health check
app.get('/health', (_, res) => res.json({ ok: true }));

// ── Admin dashboard ───────────────────────────────────────────────────────────

app.get('/admin', (req, res) => {
  const ADMIN_KEY = process.env.ADMIN_KEY;
  if (ADMIN_KEY && req.query.key !== ADMIN_KEY) {
    return res.status(401).send('<h2>401 Unauthorized — add ?key=YOUR_ADMIN_KEY</h2>');
  }

  const users = loadUsers();
  const notes = loadNotes();
  const total = Object.keys(users).length;
  const doneTodayCount = Object.values(users).filter(u => u.allDone).length;
  const notDoneCount = total - doneTodayCount;

  const rows = Object.entries(users).map(([uid, u]) => {
    const userNotes = notes[uid] ? Object.keys(notes[uid]).length : 0;
    const tz = u.timezoneOffset ?? 0;
    const tzStr = tz <= 0 ? `UTC+${Math.abs(tz) / 60}` : `UTC-${tz / 60}`;
    const reg = u.registeredAt ? new Date(u.registeredAt).toLocaleDateString('ru-RU') : '—';
    return `<tr>
      <td>${uid}</td>
      <td>${reg}</td>
      <td>${tzStr}</td>
      <td style="color:${u.allDone ? '#4caf50' : '#f44336'}">${u.allDone ? '✅ Выполнено' : '⏳ Не выполнено'}</td>
      <td>${userNotes}</td>
    </tr>`;
  }).join('');

  res.send(`<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Task Plan — Admin</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, sans-serif; background: #1C1A20; color: #fff; padding: 24px; }
    h1 { font-size: 22px; margin-bottom: 20px; color: #C4395A; }
    .cards { display: flex; gap: 16px; flex-wrap: wrap; margin-bottom: 28px; }
    .card { background: #2A2730; border-radius: 12px; padding: 20px 28px; min-width: 160px; }
    .card__value { font-size: 36px; font-weight: 800; color: #C4395A; }
    .card__label { font-size: 13px; color: #999; margin-top: 4px; }
    table { width: 100%; border-collapse: collapse; background: #2A2730; border-radius: 12px; overflow: hidden; }
    th { background: #3a3645; padding: 12px 16px; text-align: left; font-size: 13px; color: #aaa; }
    td { padding: 10px 16px; font-size: 13px; border-top: 1px solid #3a3645; }
    tr:hover td { background: #322f3d; }
    .refresh { margin-bottom: 16px; }
    .refresh a { color: #C4395A; font-size: 13px; text-decoration: none; }
    .refresh a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <h1>🔥 Task Plan — Developer Dashboard</h1>
  <div class="cards">
    <div class="card"><div class="card__value">${total}</div><div class="card__label">Всего пользователей</div></div>
    <div class="card"><div class="card__value" style="color:#4caf50">${doneTodayCount}</div><div class="card__label">Задачи выполнены сегодня</div></div>
    <div class="card"><div class="card__value" style="color:#f44336">${notDoneCount}</div><div class="card__label">Задачи не выполнены</div></div>
  </div>
  <div class="refresh"><a href="?key=${ADMIN_KEY || ''}">↻ Обновить</a></div>
  <table>
    <thead><tr><th>User ID</th><th>Дата регистрации</th><th>Часовой пояс</th><th>Статус задач</th><th>Заметок</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5" style="text-align:center;color:#999;padding:24px">Пользователей пока нет</td></tr>'}</tbody>
  </table>
</body>
</html>`);
});

// ── Telegram ──────────────────────────────────────────────────────────────────

async function sendMessage(chatId, text) {
  if (!BOT_TOKEN) {
    console.warn('BOT_TOKEN not set — skipping notification');
    return;
  }
  await axios.post(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
  });
}

// Returns "YYYY-MM-DD" for a given UTC minute count + timezone offset
function localDateStr(utcMinutes, tzOffset) {
  const localMinutes = ((utcMinutes - tzOffset) % 1440 + 1440) % 1440;
  // Use real UTC date adjusted by full days
  const now = new Date();
  const offsetMs = -tzOffset * 60 * 1000; // tzOffset is negative for UTC+
  const local = new Date(now.getTime() - offsetMs);
  return local.toISOString().slice(0, 10);
}

// ── Cron: every minute ────────────────────────────────────────────────────────

cron.schedule('* * * * *', async () => {
  const now = new Date();
  const utcMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();

  const users = loadUsers();
  const allNotes = loadNotes();

  for (const [userId, user] of Object.entries(users)) {
    const tz = user.timezoneOffset ?? 0;
    const localMinutes = ((utcMinutes - tz) % 1440 + 1440) % 1440;
    const localHour = Math.floor(localMinutes / 60);
    const localMin  = localMinutes % 60;

    if (localMin !== 0) continue;

    // ── Task completion notifications: 00:00, 12:00, 19:00 ──
    if (NOTIFY_HOURS.includes(localHour)) {
      const text = user.allDone ? MSG_COMPLETE : MSG_INCOMPLETE;
      try {
        await sendMessage(user.chatId, text);
        console.log(`[tasks] Notified ${userId} at ${localHour}:00 local — ${user.allDone ? 'done' : 'pending'}`);
      } catch (e) {
        console.error(`[tasks] Failed to notify ${userId}:`, e.message);
      }
    }

    // ── Notes reminder: 06:00, 16:00 ──
    if (NOTES_NOTIFY_HOURS.includes(localHour)) {
      const todayDate = localDateStr(utcMinutes, tz);
      const userNotes = allNotes[String(userId)] || {};
      const noteText = userNotes[todayDate] || '';

      const plansLine = noteText
        ? `\n\n📋 Твои планы на сегодня:\n${noteText}`
        : '';

      const msg = `сегодня у тебя насыщенный день, не забудь про свои планы 🗓${plansLine}`;
      try {
        await sendMessage(user.chatId, msg);
        console.log(`[notes] Notified ${userId} at ${localHour}:00 local — date: ${todayDate}, hasNote: ${!!noteText}`);
      } catch (e) {
        console.error(`[notes] Failed to notify ${userId}:`, e.message);
      }
    }
  }
});

// ── Start ────────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`Task Plan notification server running on port ${PORT}`);
  console.log(`BOT_TOKEN: ${BOT_TOKEN ? '✓ set' : '✗ NOT SET — notifications will be skipped'}`);
});
