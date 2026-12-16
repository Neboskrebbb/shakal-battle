const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const { Pool } = require("pg");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_TELEGRAM_ID = process.env.ADMIN_TELEGRAM_ID;

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : null;

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

function verifyTelegramWebApp(initData) {
  if (!BOT_TOKEN || !initData) return null;

  const params = new URLSearchParams(initData);
  const hash = params.get("hash");

  if (!hash) return null;

  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = crypto
    .createHmac("sha256", "WebAppData")
    .update(BOT_TOKEN)
    .digest();

  const calculatedHash = crypto
    .createHmac("sha256", secretKey)
    .update(dataCheckString)
    .digest("hex");

  const hashBuffer = Buffer.from(hash, "hex");
  const calculatedBuffer = Buffer.from(calculatedHash, "hex");

  if (
    hashBuffer.length !== calculatedBuffer.length ||
    !crypto.timingSafeEqual(hashBuffer, calculatedBuffer)
  ) {
    return null;
  }

  const userData = params.get("user");
  if (!userData) return null;

  try {
    return JSON.parse(userData);
  } catch {
    return null;
  }
}

function requireTelegram(req, res, next) {
  const initData = req.headers["x-telegram-init-data"];
  const user = verifyTelegramWebApp(initData);

  if (!user) {
    return res.status(401).json({
      error: "Telegram authentication failed"
    });
  }

  req.telegramUser = user;
  next();
}

function requireAdmin(req, res, next) {
  if (String(req.telegramUser.id) !== String(ADMIN_TELEGRAM_ID)) {
    return res.status(403).json({
      error: "Admin access denied"
    });
  }

  next();
}

app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    game: "SHAKAL BATTLE",
    message: "Сервер работает!"
  });
});

app.get("/api/db-check", async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      status: "error",
      message: "DATABASE_URL не настроен"
    });
  }

  try {
    await pool.query("SELECT 1");

    res.json({
      status: "ok",
      database: "connected",
      message: "Neon PostgreSQL подключён!"
    });
  } catch (error) {
    console.error("Database connection error:", error.message);

    res.status(500).json({
      status: "error",
      database: "disconnected",
      message: "Не удалось подключиться к базе данных"
    });
  }
});

app.get("/api/me", requireTelegram, (req, res) => {
  res.json({
    id: req.telegramUser.id,
    first_name: req.telegramUser.first_name,
    username: req.telegramUser.username || null,
    is_admin: String(req.telegramUser.id) === String(ADMIN_TELEGRAM_ID)
  });
});

app.get("/api/admin/check", requireTelegram, requireAdmin, (req, res) => {
  res.json({
    status: "ok",
    message: "Администратор подтверждён"
  });
});

app.listen(PORT, () => {
  console.log(`SHAKAL BATTLE server started on port ${PORT}`);
});