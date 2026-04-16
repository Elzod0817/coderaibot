"use strict";

// ─── Environment ────────────────────────────────────────────────────────────
require("dotenv").config();

const TelegramBot = require("node-telegram-bot-api");
const https = require("https");

// ─── Config ─────────────────────────────────────────────────────────────────
const BOT_TOKEN = process.env.BOT_TOKEN;

if (!BOT_TOKEN) {
  console.error("❌ BOT_TOKEN topilmadi! .env faylni tekshiring.");
  process.exit(1);
}

const CONFIG = {
  image: {
    width: 1024,
    height: 1024,
    nologo: true,
    enhance: true,
  },
  retry: {
    attempts: 3,
    delay: 3000, // ms
  },
  cooldown: {
    seconds: 15,
    ms: 15 * 1000,
  },
  fetch: {
    timeoutMs: 60000, // 60 soniya
  },
};

// ─── Cooldown store (userId -> lastRequestTime) ──────────────────────────────
const cooldownMap = new Map();

// ─── Utility: Sleep ──────────────────────────────────────────────────────────
/**
 * Belgilangan millisekundga kutadi.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Utility: Build Pollinations URL ─────────────────────────────────────────
/**
 * Pollinations API uchun rasm URL ni tuzadi.
 * @param {string} prompt - Rasm tavsifi
 * @returns {string} To'liq URL
 */
function buildImageUrl(prompt) {
  const seed = Math.floor(Math.random() * 2_147_483_647);
  const encodedPrompt = encodeURIComponent(prompt);

  const params = new URLSearchParams({
    width: String(CONFIG.image.width),
    height: String(CONFIG.image.height),
    seed: String(seed),
    nologo: String(CONFIG.image.nologo),
    enhance: String(CONFIG.image.enhance),
  });

  return `https://image.pollinations.ai/prompt/${encodedPrompt}?${params.toString()}`;
}

// ─── Utility: Generate Image Buffer ──────────────────────────────────────────
/**
 * Pollinations dan rasmni Buffer ko'rinishida oladi.
 * Xato bo'lsa retries marta qayta urinadi.
 * @param {string} prompt
 * @param {number} retries
 * @returns {Promise<Buffer>}
 */
async function generateImageBuffer(prompt, retries = CONFIG.retry.attempts) {
  let lastError;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const url = buildImageUrl(prompt);
      console.log(`🔗 [Attempt ${attempt}/${retries}] URL: ${url}`);

      const controller = new AbortController();
      const timeoutId = setTimeout(
        () => controller.abort(),
        CONFIG.fetch.timeoutMs
      );

      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent": "TelegramImageBot/1.0",
          Accept: "image/*",
        },
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(
          `HTTP xatosi: ${response.status} ${response.statusText}`
        );
      }

      const contentType = response.headers.get("content-type") || "";
      if (!contentType.startsWith("image/")) {
        throw new Error(`Kutilmagan content-type: ${contentType}`);
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      if (buffer.length < 1000) {
        throw new Error(`Rasm juda kichik (${buffer.length} bayt) - xato bo'lishi mumkin`);
      }

      console.log(`✅ Rasm muvaffaqiyatli olindi: ${buffer.length} bayt`);
      return buffer;
    } catch (err) {
      lastError = err;
      console.error(`⚠️ [Attempt ${attempt}/${retries}] Xato: ${err.message}`);

      if (attempt < retries) {
        const waitMs = CONFIG.retry.delay * attempt;
        console.log(`⏳ ${waitMs}ms kutilmoqda...`);
        await sleep(waitMs);
      }
    }
  }

  throw new Error(
    `${retries} urinishdan keyin ham rasm olinmadi. So'nggi xato: ${lastError?.message}`
  );
}

// ─── Utility: Check Cooldown ─────────────────────────────────────────────────
/**
 * Foydalanuvchi cooldown da ekanligini tekshiradi.
 * @param {number} userId
 * @returns {{ onCooldown: boolean, remainingSeconds: number }}
 */
function checkCooldown(userId) {
  const now = Date.now();
  const lastRequest = cooldownMap.get(userId);

  if (!lastRequest) {
    return { onCooldown: false, remainingSeconds: 0 };
  }

  const elapsed = now - lastRequest;
  if (elapsed >= CONFIG.cooldown.ms) {
    return { onCooldown: false, remainingSeconds: 0 };
  }

  const remainingMs = CONFIG.cooldown.ms - elapsed;
  const remainingSeconds = Math.ceil(remainingMs / 1000);
  return { onCooldown: true, remainingSeconds };
}

// ─── Core: Handle Prompt ─────────────────────────────────────────────────────
/**
 * Promptni qayta ishlaydi va Telegram ga rasm yuboradi.
 * @param {object} msg - Telegram message object
 * @param {string} prompt - Rasm tavsifi
 */
async function handlePrompt(msg, prompt) {
  const chatId = msg.chat.id;
  const userId = msg.from.id;
  const username = msg.from.username || msg.from.first_name || "Foydalanuvchi";

  // Cooldown tekshiruvi
  const { onCooldown, remainingSeconds } = checkCooldown(userId);
  if (onCooldown) {
    await bot.sendMessage(
      chatId,
      `⏳ Iltimos, yana *${remainingSeconds} soniya* kuting.\nBotni haddan tashqari yuklamaslik uchun har so'rov orasida ${CONFIG.cooldown.seconds} soniya pauza talab qilinadi.`,
      { parse_mode: "Markdown" }
    );
    return;
  }

  // Cooldown ni yangilash
  cooldownMap.set(userId, Date.now());

  // Jarayon haqida xabar
  const processingMsg = await bot.sendMessage(
    chatId,
    `🎨 *Rasm yaratilmoqda...*\n\n📝 Prompt: \`${prompt}\`\n\n⏳ Bu bir necha soniya vaqt olishi mumkin, iltimos kuting...`,
    { parse_mode: "Markdown" }
  );

  try {
    console.log(`🖼️ [User: ${username} (${userId})] Prompt: "${prompt}"`);

    const imageBuffer = await generateImageBuffer(prompt);

    // Rasmni yuborish
    await bot.sendPhoto(chatId, imageBuffer, {
      caption: `✅ *Rasm tayyor!*\n\n📝 _${prompt}_`,
      parse_mode: "Markdown",
      filename: "generated.jpg",
    });

    // Jarayon xabarini o'chirish
    await bot
      .deleteMessage(chatId, processingMsg.message_id)
      .catch(() => null);

    console.log(`✅ [User: ${username}] Rasm muvaffaqiyatli yuborildi.`);
  } catch (err) {
    console.error(`❌ [User: ${username}] Rasm yaratishda xato: ${err.message}`);

    // Jarayon xabarini xato xabari bilan almashtirish
    await bot
      .editMessageText(
        `❌ *Rasm yaratishda xatolik yuz berdi.*\n\nSabab: ${err.message}\n\nIltimos, qayta urinib ko'ring.`,
        {
          chat_id: chatId,
          message_id: processingMsg.message_id,
          parse_mode: "Markdown",
        }
      )
      .catch(async () => {
        // Edit ishlamasa yangi xabar yuborish
        await bot.sendMessage(
          chatId,
          `❌ Rasm yaratishda xatolik yuz berdi. Iltimos, qayta urinib ko'ring.`
        );
      });

    // Xato bo'lganda cooldown ni tiklash (foydalanuvchi qayta urinishi uchun)
    cooldownMap.delete(userId);
  }
}

// ─── Bot Initialization ──────────────────────────────────────────────────────
// IPv4 ni majburlash uchun custom https.Agent
const ipv4Agent = new https.Agent({
  family: 4, // Faqat IPv4
  keepAlive: true,
  timeout: 30000,
});

const bot = new TelegramBot(BOT_TOKEN, {
  polling: {
    interval: 1000,
    autoStart: true,
    params: {
      timeout: 10,
      allowed_updates: ["message"],
    },
  },
  // node-telegram-bot-api request config
  request: {
    agentOptions: {
      family: 4, // IPv4 majburlash — ETIMEDOUT IPv6 muammosini hal qiladi
    },
    url: "https://api.telegram.org",
  },
});

console.log("🤖 Bot ishga tushdi...");

// ─── Command: /start ─────────────────────────────────────────────────────────
bot.onText(/\/start/, async (msg) => {
  const firstName = msg.from.first_name || "Foydalanuvchi";

  await bot.sendMessage(
    msg.chat.id,
    `👋 Salom, *${firstName}*!\n\n` +
      `🎨 Men AI yordamida rasm yaratuvchi botman.\n\n` +
      `📌 *Qanday foydalanish mumkin:*\n` +
      `• /img \`<tavsif>\` — rasm yaratish\n` +
      `• Yoki shunchaki matn yozing — uni prompt sifatida qabul qilaman\n\n` +
      `💡 *Misol:* /img a futuristic city at sunset\n\n` +
      `/help — yordam olish`,
    { parse_mode: "Markdown" }
  );
});

// ─── Command: /help ──────────────────────────────────────────────────────────
bot.onText(/\/help/, async (msg) => {
  await bot.sendMessage(
    msg.chat.id,
    `ℹ️ *Yordam*\n\n` +
      `🖼️ *Rasm yaratish:*\n` +
      `• \`/img <tavsif>\` — ingliz yoki o'zbek tilida tavsif yozing\n` +
      `• Yoki shunchaki xabar yozing — bot uni rasm uchun prompt sifatida ishlatadi\n\n` +
      `⏳ *Cheklovlar:*\n` +
      `• Har so'rov orasida ${CONFIG.cooldown.seconds} soniya kutish kerak\n` +
      `• Rasm 1024×1024 o'lchamda yaratiladi\n\n` +
      `🔧 *Texnik ma'lumot:*\n` +
      `• Rasm Pollinations AI orqali yaratiladi\n` +
      `• Har safar yangi, noyob rasm chiqadi\n\n` +
      `💡 *Maslahat:* Tavsifni ingliz tilida, batafsil yozsangiz natija yaxshiroq chiqadi.`,
    { parse_mode: "Markdown" }
  );
});

// ─── Command: /img ───────────────────────────────────────────────────────────
bot.onText(/\/img (.+)/, async (msg, match) => {
  const prompt = match[1].trim();

  if (!prompt) {
    await bot.sendMessage(
      msg.chat.id,
      `⚠️ Prompt kiritilmadi!\n\nMisol: /img a beautiful mountain landscape`
    );
    return;
  }

  await handlePrompt(msg, prompt);
});

// /img yolg'iz (prompt siz) yuborilgan holat
bot.onText(/^\/img$/, async (msg) => {
  await bot.sendMessage(
    msg.chat.id,
    `⚠️ Iltimos, rasmni tavsiflab bering!\n\n📌 *Foydalanish:* \`/img <tavsif>\`\n\n💡 *Misol:* \`/img a cat sitting on the moon\``,
    { parse_mode: "Markdown" }
  );
});

// ─── Plain Text Handler ───────────────────────────────────────────────────────
bot.on("message", async (msg) => {
  // Commandlarni o'tkazib yuborish
  if (!msg.text) return;
  if (msg.text.startsWith("/")) return;

  const prompt = msg.text.trim();

  if (prompt.length < 2) {
    await bot.sendMessage(
      msg.chat.id,
      `💬 Salom! Rasm yaratish uchun tavsif yozing yoki /img buyrug'ini ishlating.\n\n📌 Misol: \`/img a sunset over the ocean\``,
      { parse_mode: "Markdown" }
    );
    return;
  }

  await handlePrompt(msg, prompt);
});

// ─── Polling Error Handler ───────────────────────────────────────────────────
bot.on("polling_error", (err) => {
  const code = err.code || "UNKNOWN";
  const message = err.message || String(err);
  console.error(`🔴 Polling xatosi [${code}]: ${message}`);

  // EFATAL xatosida botni qayta ishga tushurish
  if (code === "EFATAL") {
    console.error("💥 EFATAL xatosi aniqlandi. Bot to'xtatilmoqda...");
    process.exit(1); // PM2 yoki systemd qayta ishga tushiradi
  }
});

// ─── Error Handler ───────────────────────────────────────────────────────────
bot.on("error", (err) => {
  console.error(`🔴 Bot xatosi: ${err.message}`);
});

// ─── Global Error Handlers ────────────────────────────────────────────────────
process.on("unhandledRejection", (reason, promise) => {
  console.error("🔴 Unhandled Rejection:");
  console.error("Promise:", promise);
  console.error("Reason:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("💥 Uncaught Exception:", err.message);
  console.error(err.stack);
  process.exit(1);
});

// ─── Graceful Shutdown ───────────────────────────────────────────────────────
function gracefulShutdown(signal) {
  console.log(`\n⚠️ ${signal} qabul qilindi. Bot to'xtatilmoqda...`);
  bot.stopPolling().then(() => {
    console.log("✅ Polling to'xtatildi. Xayr!");
    process.exit(0);
  });
}

process.on("SIGINT", () => gracefulShutdown("SIGINT"));
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));

console.log("✅ Bot muvaffaqiyatli ishga tushdi. Xabarlar kutilmoqda...");