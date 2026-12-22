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

  let client;

  try {
    const user = req.telegramUser;

    client = await pool.connect();

    await client.query("BEGIN");

    // Проверяем, новый ли это игрок
    const insertResult = await client.query(
      `INSERT INTO players
       (telegram_id, username, first_name, photo_url)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (telegram_id) DO NOTHING
       RETURNING xp, wins, losses`,
      [
        user.id,
        user.username || null,
        user.first_name || null,
        user.photo_url || null
      ]
    );

    let stats;

    if (insertResult.rows.length > 0) {
      // Новый игрок — выбираем случайную Common-карту
      const characterResult = await client.query(
        `SELECT id
         FROM characters
         WHERE rarity = 'common'
         ORDER BY RANDOM()
         LIMIT 1`
      );

      if (characterResult.rows.length === 0) {
        throw new Error("No common characters available");
      }

      // Добавляем стартовую карту в коллекцию
      await client.query(
        `INSERT INTO player_inventory
         (telegram_id, character_id)
         VALUES ($1, $2)`,
        [
          user.id,
          characterResult.rows[0].id
        ]
      );

      stats = insertResult.rows[0];

      console.log("Starter Common card granted to player:", user.id);

    } else {
      // Существующий игрок — обновляем профиль без выдачи карты
      const updateResult = await client.query(
        `UPDATE players
         SET username = $2,
             first_name = $3,
             photo_url = $4
         WHERE telegram_id = $1
         RETURNING xp, wins, losses`,
        [
          user.id,
          user.username || null,
          user.first_name || null,
          user.photo_url || null
        ]
      );

      stats = updateResult.rows[0];
    }

    await client.query("COMMIT");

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
    if (client) {
      await client.query("ROLLBACK").catch(() => {});
    }

    console.error("Player registration error:", error.message);

    res.status(500).json({
      error: "Could not load player profile"
    });

  } finally {
    if (client) {
      client.release();
    }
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

// РЕЙТИНГ ИГРОКОВ
app.get("/api/rating", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  try {
    const result = await pool.query(
      `WITH ranked_players AS (
        SELECT
          telegram_id,
          username,
          first_name,
          photo_url,
          wins,
          losses,
          xp,
          ROW_NUMBER() OVER (
            ORDER BY wins DESC, xp DESC, telegram_id ASC
          ) AS position
        FROM players
      )
      SELECT *
      FROM ranked_players
      WHERE position <= 100 OR telegram_id = $1
      ORDER BY position ASC`,
      [req.telegramUser.id]
    );

    res.json({
      players: result.rows,
      current_player_id: String(req.telegramUser.id)
    });

  } catch (error) {
    console.error("Rating loading error:", error.message);

    res.status(500).json({
      error: "Could not load rating"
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


// ===============================
// RANDOM CASE — 100 XP
// ===============================

app.post("/api/cases/open-random", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  const telegramId = String(req.telegramUser.id);
  const isAdmin =
    telegramId === String(ADMIN_TELEGRAM_ID);

  let client;
  let transactionStarted = false;

  try {
    client = await pool.connect();

    await client.query("BEGIN");
    transactionStarted = true;

    await client.query(
      `INSERT INTO players (telegram_id, username, first_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (telegram_id) DO NOTHING`,
      [
        telegramId,
        req.telegramUser.username || null,
        req.telegramUser.first_name || null
      ]
    );

    const playerResult = await client.query(
      `SELECT xp
       FROM players
       WHERE telegram_id = $1
       FOR UPDATE`,
      [telegramId]
    );

    if (playerResult.rows.length === 0) {
      throw new Error("Player not found");
    }

    let totalXp = Number(playerResult.rows[0].xp);

    // Списываем 100 XP только с обычного игрока
    if (!isAdmin) {
      const debitResult = await client.query(
        `UPDATE players
         SET xp = xp - 100
         WHERE telegram_id = $1
           AND xp >= 100
         RETURNING xp`,
        [telegramId]
      );

      if (debitResult.rows.length === 0) {
        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(400).json({
          error: "Недостаточно XP. Нужно 100 XP."
        });
      }

      totalXp = Number(debitResult.rows[0].xp);

      await client.query(
        `INSERT INTO xp_transactions
         (telegram_id, amount, reason)
         VALUES ($1, -100, $2)`,
        [telegramId, "Открытие RANDOM кейса"]
      );
    }

// Шансы выпадения редкости
const rarityChances = {
  common: 60,
  rare: 25,
  epic: 12,
  legendary: 3
};

// Проверяем, какие редкости есть в базе
const availableRaritiesResult = await client.query(
  `SELECT DISTINCT LOWER(rarity) AS rarity
   FROM characters
   WHERE LOWER(rarity) = ANY($1::text[])`,
  [["common", "rare", "epic", "legendary"]]
);

const availableRarities = availableRaritiesResult.rows
  .map(row => row.rarity)
  .filter(rarity => rarityChances[rarity]);

if (availableRarities.length === 0) {
  throw new Error("Персонажи пока не добавлены");
}

// Суммируем шансы доступных редкостей
const totalChance = availableRarities.reduce(
  (sum, rarity) => sum + rarityChances[rarity],
  0
);

// Случайно выбираем редкость
let randomChance = Math.random() * totalChance;
let selectedRarity = availableRarities[0];

for (const rarity of availableRarities) {
  randomChance -= rarityChances[rarity];

  if (randomChance < 0) {
    selectedRarity = rarity;
    break;
  }
}

// Выбираем случайного персонажа выбранной редкости
const characterResult = await client.query(
  `SELECT id, name, description, quote, rarity, image_url, power
   FROM characters
   WHERE LOWER(rarity) = $1
   ORDER BY RANDOM()
   LIMIT 1`,
  [selectedRarity]
);

if (characterResult.rows.length === 0) {
  throw new Error("Не удалось выбрать персонажа");
}

const character = characterResult.rows[0];

    await client.query(
      `INSERT INTO case_openings
       (telegram_id, character_id, case_type, stars_paid, xp_paid)
       VALUES ($1, $2, $3, 0, $4)`,
      [
        telegramId,
        character.id,
        isAdmin ? "random_admin" : "random_xp",
        isAdmin ? 0 : 100
      ]
    );

    await client.query(
      `INSERT INTO player_inventory
       (telegram_id, character_id)
       VALUES ($1, $2)`,
      [telegramId, character.id]
    );

    await client.query("COMMIT");
    transactionStarted = false;

    return res.json({
      success: true,
      character,
      admin_free: isAdmin,
      xp_spent: isAdmin ? 0 : 100,
      total_xp: totalXp
    });

  } catch (error) {
    if (client && transactionStarted) {
      await client.query("ROLLBACK");
    }

    console.error("Random case opening error:", error.message);

    return res.status(500).json({
      error: "Не удалось открыть RANDOM кейс"
    });

  } finally {
    if (client) {
      client.release();
    }
  }
});


// ===============================
// TELEGRAM STARS — СОЗДАНИЕ СЧЁТА
// ===============================


app.post("/api/cases/create-invoice", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  const telegramId = String(req.telegramUser.id);

  const casePrices = {
    common: 15,
    rare: 20,
    epic: 30,
    legendary: 50
  };

  const caseTitles = {
    common: "Common",
    rare: "Rare",
    epic: "Epic",
    legendary: "Legendary"
  };

  const caseType = req.body?.case_type || "common";
  const amount = casePrices[caseType];

  if (!amount) {
    return res.status(400).json({
      error: "Неизвестный тип кейса"
    });
  }

  const payload = `${caseType}_${crypto.randomUUID()}`;
  const title = `${caseTitles[caseType]} кейс`;

  try {
    await pool.query(
      `INSERT INTO pending_payments
       (telegram_id, payload, amount, currency, case_type)
       VALUES ($1, $2, $3, 'XTR', $4)`,
      [telegramId, payload, amount, caseType]
    );

    const response = await fetch(
      `https://api.telegram.org/bot${BOT_TOKEN}/createInvoiceLink`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          title,
          description: `Открытие ${title} SHAKAL BATTLE`,
          payload,
          provider_token: "",
          currency: "XTR",
          prices: [
            {
              label: title,
              amount
            }
          ]
        })
      }
    );

    const result = await response.json();

    if (!result.ok || !result.result) {
      await pool.query(
        `UPDATE pending_payments
         SET status = 'failed'
         WHERE payload = $1`,
        [payload]
      );

      console.error("Invoice creation error:", result.description);

      return res.status(500).json({
        error: "Не удалось создать счёт Telegram Stars"
      });
    }

    res.json({
      success: true,
      invoice_url: result.result,
      payload
    });

  } catch (error) {
    console.error("Invoice route error:", error.message);

    res.status(500).json({
      error: "Не удалось создать счёт"
    });
  }
});


// ===============================
// ПРОВЕРКА СТАТУСА ОПЛАТЫ COMMON
// ===============================

app.get("/api/cases/payment-status", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  const payload = String(req.query.payload || "");

  if (!payload || payload.length > 200) {
    return res.status(400).json({
      error: "Неверный номер заказа"
    });
  }

  try {
    const result = await pool.query(
      `SELECT
         pp.status,
         c.id,
         c.name,
         c.description,
         c.quote,
         c.rarity,
         c.image_url,
         c.power
       FROM pending_payments pp
       LEFT JOIN characters c ON c.id = pp.character_id
       WHERE pp.payload = $1
         AND pp.telegram_id = $2`,
      [payload, String(req.telegramUser.id)]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: "Заказ не найден"
      });
    }

    const order = result.rows[0];

    if (order.status !== "completed" || !order.id) {
      return res.json({
        status: order.status
      });
    }

    return res.json({
      status: "completed",
      character: {
        id: order.id,
        name: order.name,
        description: order.description,
        quote: order.quote,
        rarity: order.rarity,
        image_url: order.image_url,
        power: order.power
      }
    });

  } catch (error) {
    console.error("Payment status error:", error.message);

    return res.status(500).json({
      error: "Не удалось проверить оплату"
    });
  }
});


// ===============================
// ИСТОРИЯ ПОКУПОК TELEGRAM STARS
// ===============================

app.get("/api/payments/history", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  try {
    const result = await pool.query(
      `SELECT
         p.id,
         p.amount,
         p.currency,
         p.case_type,
         p.status,
         p.created_at,
         c.id AS character_id,
         c.name AS character_name,
         c.rarity,
         c.image_url,
         c.power
       FROM payments p
       LEFT JOIN characters c ON c.id = p.character_id
       WHERE p.telegram_id = $1
         AND p.status = 'completed'
       ORDER BY p.created_at DESC`,
      [String(req.telegramUser.id)]
    );

    return res.json(result.rows);

  } catch (error) {
    console.error("Payment history error:", error.message);

    return res.status(500).json({
      error: "Не удалось загрузить историю покупок"
    });
  }
});


// ===============================
// FREE COMMON CASE — РАЗ В 72 ЧАСА
// ===============================

app.get("/api/cases/free-status", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  try {
    const telegramId = String(req.telegramUser.id);
    const isAdmin =
      String(telegramId) === String(ADMIN_TELEGRAM_ID);

    if (isAdmin) {
      return res.json({
        remaining_seconds: 0
      });
    }

    const result = await pool.query(
      `SELECT
         GREATEST(
           0,
           CEIL(EXTRACT(EPOCH FROM (
             opened_at + INTERVAL '72 hours' - NOW()
           )))
         )::INTEGER AS remaining_seconds
       FROM case_openings
       WHERE telegram_id = $1
         AND (
           case_type = 'common_free'
           OR (case_type = 'common' AND stars_paid = 0)
         )
       ORDER BY opened_at DESC
       LIMIT 1`,
      [telegramId]
    );

    const remaining = result.rows.length > 0
      ? result.rows[0].remaining_seconds
      : 0;

    return res.json({
      remaining_seconds: remaining
    });

  } catch (error) {
    console.error("Free case status error:", error.message);

    return res.status(500).json({
      error: "Could not get free case status"
    });
  }
});

app.post("/api/cases/open", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  let client;
  let transactionStarted = false;

  try {
    const telegramId = String(req.telegramUser.id);
    const isAdmin =
      String(telegramId) === String(ADMIN_TELEGRAM_ID);

    const requestedCase = req.body?.case_type || "common_free";

    const caseRarities = {
      common: "common",
      common_free: "common",
      rare: "rare",
      epic: "epic",
      legendary: "legendary",
      random: null
    };

    // Администратору доступны все кейсы.
    // Остальным — только бесплатный COMMON.
    if (isAdmin) {
      if (!Object.prototype.hasOwnProperty.call(caseRarities, requestedCase)) {
        return res.status(400).json({
          error: "Неизвестный тип кейса"
        });
      }
    } else {
      if (requestedCase !== "common_free") {
        return res.status(403).json({
          error: "Этот кейс доступен только администратору бесплатно"
        });
      }
    }

    client = await pool.connect();

    await client.query("BEGIN");
    transactionStarted = true;

    await client.query(
      `INSERT INTO players (telegram_id, username, first_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (telegram_id) DO NOTHING`,
      [
        telegramId,
        req.telegramUser.username || null,
        req.telegramUser.first_name || null
      ]
    );

    await client.query(
      `SELECT telegram_id
       FROM players
       WHERE telegram_id = $1
       FOR UPDATE`,
      [telegramId]
    );

    // Обычный игрок проверяется на таймер 72 часа.
    if (!isAdmin) {
      const cooldownResult = await client.query(
        `SELECT
           GREATEST(
             0,
             CEIL(EXTRACT(EPOCH FROM (
               opened_at + INTERVAL '72 hours' - NOW()
             )))
           )::INTEGER AS remaining_seconds
         FROM case_openings
         WHERE telegram_id = $1
           AND (
             case_type = 'common_free'
             OR (case_type = 'common' AND stars_paid = 0)
           )
         ORDER BY opened_at DESC
         LIMIT 1`,
        [telegramId]
      );

      if (
        cooldownResult.rows.length > 0 &&
        cooldownResult.rows[0].remaining_seconds > 0
      ) {
        const remaining = cooldownResult.rows[0].remaining_seconds;

        await client.query("ROLLBACK");
        transactionStarted = false;

        return res.status(429).json({
          error: "Бесплатный кейс пока недоступен",
          retry_after_seconds: remaining
        });
      }
    }

    const rarity = caseRarities[requestedCase];

    let characterResult;

    if (rarity) {
      characterResult = await client.query(
        `SELECT id, name, description, quote, rarity, image_url, power
         FROM characters
         WHERE rarity = $1
         ORDER BY RANDOM()
         LIMIT 1`,
        [rarity]
      );
    } else {
      characterResult = await client.query(
        `SELECT id, name, description, quote, rarity, image_url, power
         FROM characters
         ORDER BY RANDOM()
         LIMIT 1`
      );
    }

    if (characterResult.rows.length === 0) {
      await client.query("ROLLBACK");
      transactionStarted = false;

      return res.status(400).json({
        error: "В этом кейсе пока нет персонажей"
      });
    }

    const character = characterResult.rows[0];

    const openingType = isAdmin
      ? `${requestedCase === "common_free" ? "common" : requestedCase}_admin`
      : "common_free";

    await client.query(
      `INSERT INTO case_openings
       (telegram_id, character_id, case_type, stars_paid, xp_paid)
       VALUES ($1, $2, $3, 0, 0)`,
      [telegramId, character.id, openingType]
    );

    await client.query(
      `INSERT INTO player_inventory
       (telegram_id, character_id)
       VALUES ($1, $2)`,
      [telegramId, character.id]
    );

    await client.query("COMMIT");
    transactionStarted = false;

    return res.json({
      success: true,
      character,
      admin_free: isAdmin,
      next_free_case_hours: isAdmin ? 0 : 72
    });

  } catch (error) {
    if (client && transactionStarted) {
      await client.query("ROLLBACK");
    }

    console.error("Case opening error:", error.message);

    return res.status(500).json({
      error: "Could not open case"
    });

  } finally {
    if (client) {
      client.release();
    }
  }
});

// ===============================
// ПЕРСОНАЖИ ДЛЯ РУЛЕТКИ ПО РЕДКОСТИ
// ===============================

app.get("/api/cases/roulette-characters", requireTelegram, async (req, res) => {
  if (!pool) {
    return res.status(500).json({
      error: "Database is not configured"
    });
  }

  try {
   const rarity = String(req.query.rarity || "").toLowerCase();

const allowedRarities = [
  "common",
  "rare",
  "epic",
  "legendary",
  "all"
];

if (!allowedRarities.includes(rarity)) {
  return res.status(400).json({
    error: "Неизвестная редкость"
  });
}

let result;

if (rarity === "all") {
  result = await pool.query(
    `SELECT id, name, description, quote, rarity, image_url, power
     FROM characters
     WHERE LOWER(rarity) IN ('common', 'rare', 'epic', 'legendary')
     ORDER BY RANDOM()`
  );
} else {
  result = await pool.query(
    `SELECT id, name, description, quote, rarity, image_url, power
     FROM characters
     WHERE LOWER(rarity) = $1
     ORDER BY RANDOM()`,
    [rarity]
  );
}

if (result.rows.length === 0) {
  return res.status(404).json({
    error: "Нет персонажей этой редкости"
  });
}
    return res.json(result.rows);
  } catch (error) {
    console.error("Roulette characters error:", error.message);

    return res.status(500).json({
      error: "Не удалось загрузить персонажей для рулетки"
    });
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

    // Автоматическая отмена зависших матчей
await client.query(
  `UPDATE matches
   SET status = 'cancelled'
   WHERE status = 'selecting'
     AND created_at < NOW() - INTERVAL '5 minutes'`
);

// Очистка устаревших заявок поиска
await client.query(
  `DELETE FROM matchmaking_queue
   WHERE created_at < NOW() - INTERVAL '5 minutes'`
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

   await client.query(
  `INSERT INTO matchmaking_queue (telegram_id, created_at)
   VALUES ($1, NOW())
   ON CONFLICT (telegram_id)
   DO UPDATE SET created_at = NOW()`,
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

    // Проверяем, есть ли активный матч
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

    // Обновляем время заявки, пока игрок находится в поиске
    const queue = await pool.query(
      `UPDATE matchmaking_queue
       SET created_at = NOW()
       WHERE telegram_id = $1
       RETURNING telegram_id`,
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
    console.log("🎯 SELECT REQUEST:", {
    matchId: req.params.matchId,
    telegramId: String(req.telegramUser.id),
    inventoryId: req.body.inventory_id
  });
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
       VALUES ($1, $2, $3)
       ON CONFLICT (match_id, telegram_id)
       DO UPDATE SET character_id = EXCLUDED.character_id`,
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
     m.animation_started_at,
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
  animation_started_at: match.animation_started_at,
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
    const animationUpdate = await client.query(
      `UPDATE matches
 SET winner_id = $1,
     status = 'finished',
     finished_at = NOW(),
     animation_started_at = NOW(),
     battle_result = $2::jsonb
 WHERE id = $3
 RETURNING animation_started_at`,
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
  animation_started_at: animationUpdate.rows[0].animation_started_at,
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

  const update = req.body || {};

  // ===============================
  // 1. ПРОВЕРКА ПЛАТЕЖА ПЕРЕД ОПЛАТОЙ
  // ===============================

  if (update.pre_checkout_query) {
    const query = update.pre_checkout_query;
    let paymentIsValid = false;

    try {
      const result = await pool.query(
        `SELECT id
         FROM pending_payments
         WHERE payload = $1
           AND telegram_id = $2
           AND amount = $3
           AND currency = $4
          AND case_type IN ('common', 'rare', 'epic', 'legendary')
           AND status = 'pending'`,
        [
          query.invoice_payload,
          String(query.from.id),
          query.total_amount,
          query.currency
        ]
      );

      paymentIsValid = result.rows.length > 0;
    } catch (error) {
      console.error("Pre-checkout validation error:", error.message);
    }

    try {
      const answer = await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/answerPreCheckoutQuery`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            pre_checkout_query_id: query.id,
            ok: paymentIsValid,
            ...(!paymentIsValid
              ? { error_message: "Счёт недействителен. Создайте новый." }
              : {})
          })
        }
      );

      const answerResult = await answer.json();

      if (!answerResult.ok) {
        console.error("Pre-checkout answer error:", answerResult.description);
      }

      return res.sendStatus(200);
    } catch (error) {
      console.error("Pre-checkout response error:", error.message);
      return res.sendStatus(500);
    }
  }

  // ===============================
  // 2. УСПЕШНАЯ ОПЛАТА
  // ===============================

  const message = update.message;
  const payment = message?.successful_payment;


if (payment) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const pendingResult = await client.query(
      `SELECT *
       FROM pending_payments
       WHERE payload = $1
       FOR UPDATE`,
      [payment.invoice_payload]
    );

    if (pendingResult.rows.length === 0) {
      await client.query("ROLLBACK");
      console.error("Payment order not found:", payment.invoice_payload);
      return res.sendStatus(200);
    }

    const pending = pendingResult.rows[0];

    if (pending.status === "completed") {
      await client.query("COMMIT");
      return res.sendStatus(200);
    }

    const caseRarities = {
      common: "common",
      rare: "rare",
      epic: "epic",
      legendary: "legendary"
    };

    const rarity = caseRarities[pending.case_type];

    if (
      pending.status !== "pending" ||
      String(pending.telegram_id) !== String(message.from.id) ||
      Number(pending.amount) !== Number(payment.total_amount) ||
      pending.currency !== payment.currency ||
      !rarity ||
      payment.currency !== "XTR"
    ) {
      await client.query("ROLLBACK");
      console.error("Payment data mismatch:", payment.invoice_payload);
      return res.sendStatus(200);
    }

    const characterResult = await client.query(
      `SELECT id, name, description, quote, rarity, image_url, power
       FROM characters
       WHERE rarity = $1
       ORDER BY RANDOM()
       LIMIT 1`,
      [rarity]
    );

    if (characterResult.rows.length === 0) {
      throw new Error(`No ${rarity.toUpperCase()} characters available`);
    }

    const character = characterResult.rows[0];

   await client.query(
  `INSERT INTO payments
   (
     telegram_id,
     telegram_payment_charge_id,
     provider_payment_charge_id,
     amount,
     currency,
     case_type,
     status,
     character_id
   )
   VALUES ($1, $2, $3, $4, $5, $6, 'completed', $7)`,
  [
    String(message.from.id),
    payment.telegram_payment_charge_id,
    payment.provider_payment_charge_id || null,
    payment.total_amount,
    payment.currency,
    pending.case_type,
    character.id
  ]
);

    await client.query(
      `INSERT INTO case_openings
       (telegram_id, character_id, case_type, stars_paid, xp_paid)
       VALUES ($1, $2, $3, $4, 0)`,
      [
        String(message.from.id),
        character.id,
        `${pending.case_type}_paid`,
        payment.total_amount
      ]
    );

    await client.query(
      `INSERT INTO player_inventory
       (telegram_id, character_id)
       VALUES ($1, $2)`,
      [String(message.from.id), character.id]
    );

    await client.query(
      `UPDATE pending_payments
       SET status = 'completed',
           character_id = $2
       WHERE id = $1`,
      [pending.id, character.id]
    );

    await client.query("COMMIT");

    console.log(
      "Stars payment completed:",
      payment.telegram_payment_charge_id,
      "Case:",
      pending.case_type
    );

    return res.sendStatus(200);

  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Successful payment processing error:", error.message);
    return res.sendStatus(500);

  } finally {
    client.release();
  }
}


// ===============================
// 3. КОМАНДА /START
// ===============================

if (message?.text) {
  const command = message.text.trim().split(/\s+/)[0].split("@")[0];

  if (command === "/start") {
    try {
      await fetch(
        `https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            chat_id: message.chat.id,
            photo: "https://res.cloudinary.com/ixnxtdpe/image/upload/v1797954045/%D0%A8%D0%B0%D0%BA%D0%B0%D0%BB_%D0%91%D0%B0%D1%82%D1%82%D0%BB__%D0%94%D0%BE%D0%B1%D1%80%D0%BE_%D0%BF%D0%BE%D0%B6%D0%B0%D0%BB%D0%BE%D0%B2%D0%B0%D1%82%D1%8C.png",
           caption:
  "🐺 SHAKAL BATTLE — уличная коллекционная PvP-игра.\n\n" +
  "Открывай кейсы, собирай карточки знакомых персонажей, " +
  "повышай свою коллекцию и сражайся с другими игроками.\n\n" +
  "Побеждай, получай XP и забирай карты соперников!"
          })
        }
      );
    } catch (error) {
      console.error("Telegram start error:", error.message);
    }
  }
}

  return res.sendStatus(200);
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
          allowed_updates: ["message", "pre_checkout_query"],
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
