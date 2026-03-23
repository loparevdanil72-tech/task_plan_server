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
