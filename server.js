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
    message: "Ñåðâåð ðàáîòàåò!"
  });
});

app.get("/api/db-check", async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      status: "error",
      message: "DATABASE_URL íå íàñòðîåí"
    });
  }

  try {
    await pool.query("SELECT 1");

    res.json({
      status: "ok",
      database: "connected",
      message: "Neon PostgreSQL ïîäêëþ÷¸í!"
    });
  } catch (error) {
    console.error("Database connection error:", error.message);

    res.status(500).json({
      status: "error",
      database: "disconnected",
      message: "Íå óäàëîñü ïîäêëþ÷èòüñÿ ê áàçå äàííûõ"
    });
  }
});

app.get("/api/me", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  try {
    const user = req.telegramUser;

    const result = await pool.query(
     `INSERT INTO players (telegram_id, username, first_name, photo_url)
 VALUES ($1, $2, $3, $4)
 ON CONFLICT (telegram_id)
 DO UPDATE SET
   username = EXCLUDED.username,
   first_name = EXCLUDED.first_name,
   photo_url = EXCLUDED.photo_url
 RETURNING xp, wins, losses`,
    [
  user.id,
  user.username || null,
  user.first_name || null,
  user.photo_url || null
]
    );

    const stats = result.rows[0];

    res.json({
      id: user.id,
      first_name: user.first_name,
      username: user.username || null,
      xp: stats.xp,
      wins: stats.wins,
      losses: stats.losses,
      is_admin: String(user.id) === String(ADMIN_TELEGRAM_ID)
    });
  } catch (error) {
    console.error("Player registration error:", error.message);

    res.status(500).json({
      error: "Could not load player profile"
    });
  }
});
app.get("/api/admin/check", requireTelegram, requireAdmin, (req, res) => {
  res.json({
    status: "ok",
    message: "Администратор подтверждён"
  });
});

app.get("/api/admin/characters", requireTelegram, requireAdmin, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  try {
    const result = await pool.query(
      `SELECT * FROM characters ORDER BY created_at DESC`
    );

    res.json(result.rows);
  } catch (error) {
    console.error("Characters loading error:", error.message);

    res.status(500).json({
      error: "Could not load characters"
    });
  }
});

// Создание персонажа (только администратор)
app.post("/api/admin/characters", requireTelegram, requireAdmin, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  try {
    const {
      name,
      description,
      quote,
      rarity,
      image_url,
      power
    } = req.body;

    if (!name || !rarity || !Number.isInteger(Number(power)) || Number(power) <= 0) {
      return res.status(400).json({
        error: "Проверь имя, редкость и силу персонажа"
      });
    }

    const allowedRarities = ["common", "rare", "epic", "legendary"];

    if (!allowedRarities.includes(rarity)) {
      return res.status(400).json({
        error: "Неверная редкость"
      });
    }

    const result = await pool.query(
      `INSERT INTO characters
       (name, description, quote, rarity, image_url, power)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        name,
        description || "",
        quote || "",
        rarity,
        image_url || "",
        Number(power)
      ]
    );

    res.status(201).json(result.rows[0]);

  } catch (error) {
    console.error("Character creation error:", error.message);

    res.status(500).json({
      error: "Не удалось создать персонажа"
    });
  }
});
app.get("/api/characters", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  try {
    const result = await pool.query(
  `SELECT
         pi.id AS inventory_id,
         c.id,
         c.name,
         c.description,
         c.quote,
         c.rarity,
         c.image_url,
         c.power
       FROM player_inventory pi
       JOIN characters c ON c.id = pi.character_id
       WHERE pi.telegram_id = $1
       ORDER BY pi.obtained_at DESC`,
      [req.telegramUser.id]
    );

    res.json(result.rows);
  } catch (error) {
    console.error("Player collection loading error:", error.message);

    res.status(500).json({
      error: "Could not load collection"
    });
  }
});
// Получение карт, доступных для обмена
app.get("/api/exchange/cards", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  try {
    const result = await pool.query(
      `SELECT
         pi.id AS inventory_id,
         c.id AS character_id,
         c.name,
         c.description,
         c.quote,
         c.rarity,
         c.image_url,
         c.power,
         CASE c.rarity
           WHEN 'common' THEN 10
           WHEN 'rare' THEN 25
           WHEN 'epic' THEN 60
           WHEN 'legendary' THEN 150
           ELSE 0
         END AS exchange_xp
       FROM player_inventory pi
       JOIN characters c ON c.id = pi.character_id
       WHERE pi.telegram_id = $1
       ORDER BY pi.obtained_at DESC`,
      [req.telegramUser.id]
    );

    res.json(result.rows);
  } catch (error) {
    console.error("Exchange cards loading error:", error.message);

    res.status(500).json({
      error: "Could not load exchange cards"
    });
  }
});


// Обмен конкретной карты на XP
app.post("/api/exchange", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  const inventoryId = String(req.body.inventory_id || "");

  if (!/^[1-9]\d*$/.test(inventoryId)) {
    return res.status(400).json({
      error: "Invalid inventory ID"
    });
  }

  let client;
  let transactionStarted = false;

  try {
    client = await pool.connect();

    await client.query("BEGIN");
    transactionStarted = true;

    // Блокируем выбранную карту до завершения обмена
    const cardResult = await client.query(
      `SELECT
         pi.id AS inventory_id,
         c.id AS character_id,
         c.name,
         c.rarity
       FROM player_inventory pi
       JOIN characters c ON c.id = pi.character_id
       WHERE pi.id = $1
         AND pi.telegram_id = $2
       FOR UPDATE OF pi`,
      [inventoryId, req.telegramUser.id]
    );

    if (cardResult.rows.length === 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(404).json({
        error: "Card not found in your collection"
      });
    }

    const card = cardResult.rows[0];

    const xpRewards = {
      common: 10,
      rare: 25,
      epic: 60,
      legendary: 150
    };

    const xpAmount = xpRewards[card.rarity];

    if (!xpAmount) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(400).json({
        error: "This card cannot be exchanged"
      });
    }

    // Начисляем XP игроку
    const playerResult = await client.query(
      `UPDATE players
       SET xp = xp + $1
       WHERE telegram_id = $2
       RETURNING xp`,
      [xpAmount, req.telegramUser.id]
    );

    if (playerResult.rows.length === 0) {
      throw new Error("Player not found");
    }

    // Записываем историю обмена
    await client.query(
      `INSERT INTO xp_transactions
       (telegram_id, amount, reason, inventory_id)
       VALUES ($1, $2, $3, $4)`,
      [
        req.telegramUser.id,
        xpAmount,
        `Обмен карты: ${card.name}`,
        inventoryId
      ]
    );

    // Удаляем только выбранный экземпляр карты
    await client.query(
      `DELETE FROM player_inventory
       WHERE id = $1
         AND telegram_id = $2`,
      [inventoryId, req.telegramUser.id]
    );

    await client.query("COMMIT");
    transactionStarted = false;

    res.json({
      success: true,
      exchanged_card: card.name,
      xp_received: xpAmount,
      total_xp: playerResult.rows[0].xp
    });

  } catch (error) {
    if (client && transactionStarted) {
      await client.query("ROLLBACK");
    }

    console.error("Card exchange error:", error.message);

    if (error.code === "23505") {
      return res.status(409).json({
        error: "This card has already been exchanged"
      });
    }

    res.status(500).json({
      error: "Could not exchange card"
    });

  } finally {
    if (client) {
      client.release();
    }
  }
});

 
app.post("/api/cases/open", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

   // Проверяем, что игрок существует
await client.query(
  `INSERT INTO players (telegram_id, username, first_name)
   VALUES ($1, $2, $3)
   ON CONFLICT (telegram_id) DO NOTHING`,
  [
    req.telegramUser.id,
    req.telegramUser.username || null,
    req.telegramUser.first_name || null
  ]
);
    // Выбираем случайного COMMON-персонажа
    const characterResult = await client.query(
      `SELECT id, name, description, quote, rarity, image_url, power
       FROM characters
       WHERE rarity = 'common'
       ORDER BY RANDOM()
       LIMIT 1`
    );

    if (characterResult.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(400).json({
        error: "No COMMON characters available"
      });
    }

    const character = characterResult.rows[0];

    // Записываем открытие кейса
    await client.query(
      `INSERT INTO case_openings
       (telegram_id, character_id, case_type, stars_paid, xp_paid)
       VALUES ($1, $2, $3, 0, 0)`,
      [req.telegramUser.id, character.id, "common"]
    );

    // Добавляем персонажа в инвентарь
    await client.query(
      `INSERT INTO player_inventory
       (telegram_id, character_id)
       VALUES ($1, $2)`,
      [req.telegramUser.id, character.id]
    );

    await client.query("COMMIT");

    res.json({
      success: true,
      character: character
    });

  } catch (error) {
    await client.query("ROLLBACK");

    console.error("Case opening error:", error.message);

    res.status(500).json({
      error: "Could not open case"
    });

  } finally {
    client.release();
  }
});

// История обменов игрока
app.get("/api/exchange/history", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  try {
    const result = await pool.query(
      `SELECT
         inventory_id,
         amount,
         reason,
         created_at
       FROM xp_transactions
       WHERE telegram_id = $1
         AND inventory_id IS NOT NULL
       ORDER BY created_at DESC`,
      [req.telegramUser.id]
    );

    res.json(result.rows);

  } catch (error) {
    console.error("Exchange history loading error:", error.message);

    res.status(500).json({
      error: "Could not load exchange history"
    });
  }
});



// ===============================
// MATCHMAKING — ПОИСК СОПЕРНИКА
// ===============================

// Подключение к поиску
app.post("/api/matchmaking/join", requireTelegram, async (req, res) => {
  const client = await pool.connect();

  try {
    const telegramId = BigInt(req.telegramUser.id).toString();
    const username = req.telegramUser.username || null;
    const firstName = req.telegramUser.first_name || null;

    await client.query(
  `INSERT INTO players (telegram_id, username, first_name, photo_url)
   VALUES ($1, $2, $3, $4)
   ON CONFLICT (telegram_id)
   DO UPDATE SET
     username = EXCLUDED.username,
     first_name = EXCLUDED.first_name,
     photo_url = EXCLUDED.photo_url`,
  [
    telegramId,
    username,
    firstName,
    req.telegramUser.photo_url || null
  ]
);

    await client.query("BEGIN");

    // Защита от одновременного создания нескольких пар
    await client.query(
      "SELECT pg_advisory_xact_lock(20261220, 1)"
    );

    // Проверяем, нет ли уже активного матча
    const activeMatch = await client.query(
      `SELECT id
       FROM matches
       WHERE (player1_id = $1 OR player2_id = $1)
         AND status IN ('selecting', 'active')
       LIMIT 1`,
      [telegramId]
    );

    if (activeMatch.rows.length > 0) {
      await client.query("COMMIT");

      return res.json({
        status: "matched",
        match_id: activeMatch.rows[0].id
      });
    }

    // Ищем самого старого ожидающего игрока
    const opponent = await client.query(
      `SELECT telegram_id
       FROM matchmaking_queue
       WHERE telegram_id <> $1
       ORDER BY created_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1`,
      [telegramId]
    );

    if (opponent.rows.length > 0) {
      const opponentId = opponent.rows[0].telegram_id;

      // Удаляем обе заявки
      await client.query(
        `DELETE FROM matchmaking_queue
         WHERE telegram_id = $1 OR telegram_id = $2`,
        [telegramId, opponentId]
      );

      // Создаём матч
      const match = await client.query(
        `INSERT INTO matches (player1_id, player2_id, status)
         VALUES ($1, $2, 'selecting')
         RETURNING id`,
        [opponentId, telegramId]
      );

      await client.query("COMMIT");

      return res.json({
        status: "matched",
        match_id: match.rows[0].id
      });
    }

    // Если соперника нет — ставим игрока в очередь
    await client.query(
      `INSERT INTO matchmaking_queue (telegram_id)
       VALUES ($1)
       ON CONFLICT (telegram_id) DO NOTHING`,
      [telegramId]
    );

    await client.query("COMMIT");

    return res.json({
      status: "waiting"
    });

  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Matchmaking join error:", error);
    return res.status(500).json({
      error: "Ошибка поиска соперника"
    });

  } finally {
    client.release();
  }
});


// Проверка статуса поиска
app.get("/api/matchmaking/status", requireTelegram, async (req, res) => {
  try {
    const telegramId = BigInt(req.telegramUser.id).toString();

    const match = await pool.query(
      `SELECT id
       FROM matches
       WHERE (player1_id = $1 OR player2_id = $1)
         AND status IN ('selecting', 'active')
       LIMIT 1`,
      [telegramId]
    );

    if (match.rows.length > 0) {
      return res.json({
        status: "matched",
        match_id: match.rows[0].id
      });
    }

    const queue = await pool.query(
      `SELECT telegram_id
       FROM matchmaking_queue
       WHERE telegram_id = $1`,
      [telegramId]
    );

    if (queue.rows.length > 0) {
      return res.json({
        status: "searching"
      });
    }

    return res.json({
      status: "idle"
    });

  } catch (error) {
    console.error("Matchmaking status error:", error);
    return res.status(500).json({
      error: "Ошибка проверки поиска"
    });
  }
});


// Отмена поиска
app.post("/api/matchmaking/leave", requireTelegram, async (req, res) => {
  const client = await pool.connect();

  try {
    const telegramId = BigInt(req.telegramUser.id).toString();

    await client.query("BEGIN");

    await client.query(
      "SELECT pg_advisory_xact_lock(20261220, 1)"
    );

    await client.query(
      `DELETE FROM matchmaking_queue
       WHERE telegram_id = $1`,
      [telegramId]
    );

    await client.query("COMMIT");

    return res.json({
      status: "idle"
    });

  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Matchmaking leave error:", error);
    return res.status(500).json({
      error: "Ошибка отмены поиска"
    });

  } finally {
    client.release();
  }
});

// Получить информацию о матче
// Отмена матча одним из игроков
app.post("/api/matches/:matchId/cancel", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  const matchId = req.params.matchId;
  const telegramId = String(req.telegramUser.id);

  if (!/^[1-9]\d*$/.test(matchId)) {
    return res.status(400).json({
      error: "Неверный ID матча"
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await client.query(
      `UPDATE matches
       SET status = 'cancelled',
           cancelled_by = $1
       WHERE id = $2
         AND (player1_id = $1 OR player2_id = $1)
         AND status = 'selecting'
       RETURNING id`,
      [telegramId, matchId]
    );

    if (result.rows.length === 0) {
      await client.query("ROLLBACK");

      return res.status(400).json({
        error: "Матч нельзя отменить"
      });
    }

    await client.query("COMMIT");

    res.json({
      success: true,
      status: "cancelled",
      cancelled_by: telegramId
    });

  } catch (error) {
    await client.query("ROLLBACK");

    console.error("Match cancellation error:", error);

    res.status(500).json({
      error: "Не удалось отменить матч"
    });

  } finally {
    client.release();
  }
});
app.get("/api/matches/:matchId", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  const matchId = req.params.matchId;
  const telegramId = req.telegramUser.id;

  try {
    const result = await pool.query(
     `SELECT
   m.id,
   m.player1_id,
   m.player2_id,
   m.player1_character_id,
   m.player2_character_id,
  m.status,
m.battle_result,
m.cancelled_by,

  p1.username AS player1_username,
p2.username AS player2_username,

p1.first_name AS player1_first_name,
p2.first_name AS player2_first_name,

p1.photo_url AS player1_photo_url,
p2.photo_url AS player2_photo_url,

   ms1.character_id AS player1_selection,
   ms2.character_id AS player2_selection,

   c1.name AS player1_character_name,
   c1.image_url AS player1_character_image,
   c1.rarity AS player1_character_rarity,
   c1.power AS player1_character_power,

   c2.name AS player2_character_name,
   c2.image_url AS player2_character_image,
   c2.rarity AS player2_character_rarity,
   c2.power AS player2_character_power

 FROM matches m

 JOIN players p1 ON p1.telegram_id = m.player1_id
 JOIN players p2 ON p2.telegram_id = m.player2_id

 LEFT JOIN match_selections ms1
   ON ms1.match_id = m.id
  AND ms1.telegram_id = m.player1_id

 LEFT JOIN match_selections ms2
   ON ms2.match_id = m.id
  AND ms2.telegram_id = m.player2_id

 LEFT JOIN characters c1
   ON c1.id = m.player1_character_id

 LEFT JOIN characters c2
   ON c2.id = m.player2_character_id

 WHERE m.id = $1
   AND (m.player1_id = $2 OR m.player2_id = $2)`,
[matchId, telegramId]
);

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: "Матч не найден"
      });
    }

    res.json(result.rows[0]);

  } catch (error) {
    console.error("Match loading error:", error.message);

    res.status(500).json({
      error: "Could not load match"
    });
  }
});

// Выбор персонажа для матча
app.post("/api/matches/:matchId/select", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  const matchId = req.params.matchId;
  const telegramId = String(req.telegramUser.id);
  const inventoryId = String(req.body.inventory_id || "");

  if (!/^[1-9]\d*$/.test(matchId) || !/^[1-9]\d*$/.test(inventoryId)) {
    return res.status(400).json({
      error: "Неверный ID матча или персонажа"
    });
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const matchResult = await client.query(
      `SELECT *
       FROM matches
       WHERE id = $1
         AND (player1_id = $2 OR player2_id = $2)
       FOR UPDATE`,
      [matchId, telegramId]
    );

    if (matchResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        error: "Матч не найден"
      });
    }

    const match = matchResult.rows[0];

    if (match.status !== "selecting") {
      await client.query("ROLLBACK");
      return res.status(400).json({
        error: "Выбор персонажа уже закрыт"
      });
    }

    const cardResult = await client.query(
      `SELECT character_id
       FROM player_inventory
       WHERE id = $1
         AND telegram_id = $2
       FOR UPDATE`,
      [inventoryId, telegramId]
    );

    if (cardResult.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({
        error: "Персонаж не найден в вашей коллекции"
      });
    }

    const characterId = cardResult.rows[0].character_id;

    await client.query(
      `INSERT INTO match_selections
       (match_id, telegram_id, character_id)
       VALUES ($1, $2, $3)`,
      [matchId, telegramId, characterId]
    );

    if (String(match.player1_id) === telegramId) {
      await client.query(
        `UPDATE matches
         SET player1_character_id = $1
         WHERE id = $2`,
        [characterId, matchId]
      );
    } else {
      await client.query(
        `UPDATE matches
         SET player2_character_id = $1
         WHERE id = $2`,
        [characterId, matchId]
      );
    }

    const selections = await client.query(
      `SELECT COUNT(*) AS total
       FROM match_selections
       WHERE match_id = $1`,
      [matchId]
    );

    const bothSelected = Number(selections.rows[0].total) === 2;

    if (bothSelected) {
      await client.query(
        `UPDATE matches
         SET status = 'active'
         WHERE id = $1`,
        [matchId]
      );
    }

    await client.query("COMMIT");

    res.json({
      success: true,
      character_id: characterId,
      both_selected: bothSelected,
      status: bothSelected ? "active" : "selecting"
    });

  } catch (error) {
    await client.query("ROLLBACK");

    console.error("Character selection error:", error.message);

    if (error.code === "23505") {
      return res.status(409).json({
        error: "Вы уже выбрали персонажа"
      });
    }

    res.status(500).json({
      error: "Не удалось выбрать персонажа"
    });

  } finally {
    client.release();
  }
});

// ===============================
// BATTLE — РАСЧЁТ И ЗАВЕРШЕНИЕ БОЯ
// ===============================


// ===============================
// BATTLE — РАСЧЁТ И ЗАВЕРШЕНИЕ БОЯ
// ===============================

app.post("/api/matches/:matchId/fight", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  const matchId = req.params.matchId;
  const telegramId = String(req.telegramUser.id);

  if (!/^[1-9]\d*$/.test(matchId)) {
    return res.status(400).json({
      error: "Неверный ID матча"
    });
  }

  const client = await pool.connect();
  let transactionStarted = false;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const matchResult = await client.query(
      `SELECT
         m.id,
         m.player1_id,
         m.player2_id,
         m.player1_character_id,
         m.player2_character_id,
         m.status,
         m.winner_id,
         m.battle_result,
         c1.name AS player1_character_name,
         c1.power AS player1_power,
         c2.name AS player2_character_name,
         c2.power AS player2_power
       FROM matches m
       JOIN characters c1 ON c1.id = m.player1_character_id
       JOIN characters c2 ON c2.id = m.player2_character_id
       WHERE m.id = $1
         AND (m.player1_id = $2 OR m.player2_id = $2)
       FOR UPDATE OF m`,
      [matchId, telegramId]
    );

    if (matchResult.rows.length === 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(404).json({
        error: "Матч не найден или персонажи не выбраны"
      });
    }

    const match = matchResult.rows[0];

    // Если бой уже завершён — возвращаем сохранённый результат
    if (match.status === "finished") {
      await client.query("COMMIT");
      transactionStarted = false;

      return res.json({
        success: true,
        already_finished: true,
        winner_id: match.winner_id,
        result: match.battle_result
      });
    }

    if (match.status !== "active") {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(400).json({
        error: "Матч ещё не готов к бою"
      });
    }

    // Случайные множители силы от 0.500 до 1.500
    const player1Multiplier = crypto.randomInt(500, 1501) / 1000;
    const player2Multiplier = crypto.randomInt(500, 1501) / 1000;

    const player1Score =
      Number(match.player1_power) * player1Multiplier;

    const player2Score =
      Number(match.player2_power) * player2Multiplier;

    let winnerId = null;

    let player1Reward = 20;
    let player2Reward = 20;

    let player1Wins = 0;
    let player2Wins = 0;

    let player1Losses = 0;
    let player2Losses = 0;

    let result = "draw";

    if (player1Score > player2Score) {
      winnerId = match.player1_id;
      player1Reward = 30;
      player2Reward = 10;
      player1Wins = 1;
      player2Losses = 1;
      result = "player1_win";
    } else if (player2Score > player1Score) {
      winnerId = match.player2_id;
      player1Reward = 10;
      player2Reward = 30;
      player2Wins = 1;
      player1Losses = 1;
      result = "player2_win";
    }

    // Начисляем XP и обновляем статистику первого игрока
    const player1Update = await client.query(
      `UPDATE players
       SET xp = xp + $1,
           wins = wins + $2,
           losses = losses + $3
       WHERE telegram_id = $4`,
      [
        player1Reward,
        player1Wins,
        player1Losses,
        match.player1_id
      ]
    );

    // Начисляем XP и обновляем статистику второго игрока
    const player2Update = await client.query(
      `UPDATE players
       SET xp = xp + $1,
           wins = wins + $2,
           losses = losses + $3
       WHERE telegram_id = $4`,
      [
        player2Reward,
        player2Wins,
        player2Losses,
        match.player2_id
      ]
    );

    if (player1Update.rowCount !== 1 || player2Update.rowCount !== 1) {
      throw new Error("Один из игроков не найден");
    }

    // Записываем награды в историю XP
    await client.query(
      `INSERT INTO xp_transactions
       (telegram_id, amount, reason, match_id)
       VALUES
       ($1, $2, $3, $4),
       ($5, $6, $7, $4)`,
      [
        match.player1_id,
        player1Reward,
        `Награда за бой: ${result}`,
        match.id,
        match.player2_id,
        player2Reward,
        `Награда за бой: ${result}`
      ]
    );

    // Формируем полный результат боя
    const battleResult = {
      match_id: match.id,
      status: "finished",
      result,
      winner_id: winnerId,

      player1: {
        telegram_id: match.player1_id,
        character: match.player1_character_name,
        base_power: Number(match.player1_power),
        multiplier: player1Multiplier,
        final_power: Number(player1Score.toFixed(3)),
        xp_received: player1Reward
      },

      player2: {
        telegram_id: match.player2_id,
        character: match.player2_character_name,
        base_power: Number(match.player2_power),
        multiplier: player2Multiplier,
        final_power: Number(player2Score.toFixed(3)),
        xp_received: player2Reward
      }
    };

    // Сохраняем результат в базе данных
    await client.query(
      `UPDATE matches
       SET winner_id = $1,
           status = 'finished',
           finished_at = NOW(),
           battle_result = $2::jsonb
       WHERE id = $3`,
      [
        winnerId,
        JSON.stringify(battleResult),
        match.id
      ]
    );

    await client.query("COMMIT");
    transactionStarted = false;

    return res.json({
      success: true,
      already_finished: false,
      ...battleResult
    });

  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK");
    }

    console.error("Battle error:", error);

    return res.status(500).json({
      error: "Не удалось провести бой"
    });

  } finally {
    client.release();
  }
});



// ===============================
// TELEGRAM BOT — WEBHOOK И /START
// ===============================

const TELEGRAM_WEBHOOK_URL =
  "https://shakal-battle.onrender.com/telegram/webhook";

const TELEGRAM_WEBHOOK_SECRET = crypto
  .createHmac("sha256", BOT_TOKEN)
  .update("SHAKAL_BATTLE_WEBHOOK_SECRET")
  .digest("hex");

// Приём сообщений от Telegram
app.post("/telegram/webhook", async (req, res) => {
  const receivedSecret =
    req.get("X-Telegram-Bot-Api-Secret-Token") || "";

  const receivedBuffer = Buffer.from(receivedSecret);
  const expectedBuffer = Buffer.from(TELEGRAM_WEBHOOK_SECRET);

  if (
    receivedBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(receivedBuffer, expectedBuffer)
  ) {
    return res.sendStatus(401);
  }

  const message = req.body?.message;

  // Подтверждаем получение обновления
  res.sendStatus(200);

  if (!message || !message.text) return;

  const command = message.text.trim().split(/\s+/)[0].split("@")[0];

  if (command === "/start") {
    try {
      const response = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            chat_id: message.chat.id,
            text:
              "🐺 ДОБРО ПОЖАЛОВАТЬ В SHAKAL BATTLE!\n\n" +
              "Собирай персонажей, открывай кейсы и сражайся с другими игроками!"
          })
        }
      );

      const result = await response.json();

      if (!result.ok) {
        console.error("Telegram sendMessage error:", result.description);
      }
    } catch (error) {
      console.error("Telegram message error:", error.message);
    }
  }
});

// Запуск сервера и подключение webhook
app.listen(PORT, "0.0.0.0", async () => {
  console.log(`SHAKAL BATTLE server started on port ${PORT}`);

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${BOT_TOKEN}/setWebhook`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          url: TELEGRAM_WEBHOOK_URL,
          secret_token: TELEGRAM_WEBHOOK_SECRET,
          allowed_updates: ["message"],
          drop_pending_updates: false
        })
      }
    );

    const data = await response.json();

    if (data.ok) {
      console.log("TELEGRAM WEBHOOK SET:", TELEGRAM_WEBHOOK_URL);
    } else {
      console.error("TELEGRAM WEBHOOK ERROR:", data.description);
    }
  } catch (error) {
    console.error("Webhook setup failed:", error.message);
  }
});
