import express from "express";
import { z } from "zod";
import { cleanInline, digest, HttpError, id, randomToken, safeEqual } from "./primitives.js";

const connectionLife = 10 * 60_000;
const chatTypes = new Set(["private", "group", "supergroup"]);
const proofCommand = /^\/start(?:@([a-z0-9_]+))? (f4w_[a-z0-9_-]{43})$/i;
const opaqueProof = z.uuid();

function proofRecordId(proofId, destination) {
  if (!opaqueProof.safeParse(proofId).success) return null;
  return destination ? digest(JSON.stringify([proofId, destination.id, destination.version])) : proofId;
}

export function createTelegramBot(config, { db, pack, unpack }) {
  const username = config.managedTelegram ? config.TELEGRAM_BOT_USERNAME.toLowerCase() : "";
  const webhookSecret = username && digest(config.TELEGRAM_WEBHOOK_SECRET);
  const callbackBody = express.json({ limit: "128kb" });
  const scope = "form_id = ? AND user_id = ? AND proof_id = ? AND bot_username = ? AND expires_at > ?";
  const findProof = db.prepare("SELECT chat FROM telegram_connection_proofs WHERE " + scope);
  const takeProof = db.prepare("DELETE FROM telegram_connection_proofs WHERE " + scope + " AND chat IS NOT NULL RETURNING chat");
  const recordProof = db.prepare(`
    UPDATE telegram_connection_proofs SET chat = ?
    WHERE token_digest = ? AND bot_username = ? AND expires_at > ? AND chat IS NULL
  `);
  const issueProof = db.prepare(`
    INSERT INTO telegram_connection_proofs (form_id, user_id, proof_id, token_digest, bot_username, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (form_id, user_id) DO UPDATE SET proof_id = excluded.proof_id,
      token_digest = excluded.token_digest, bot_username = excluded.bot_username,
      expires_at = excluded.expires_at, chat = NULL
  `);

  function requireConfigured() {
    if (!username) throw new HttpError(404, "The Forms4Web Telegram bot is unavailable.");
  }

  async function issue(formId, userId, destination) {
    requireConfigured();
    const proofId = id();
    const token = "f4w_" + randomToken();
    const expiresAt = Date.now() + connectionLife;
    await issueProof.run(formId, userId, proofRecordId(proofId, destination), digest(token), username, expiresAt);
    const botLink = "https://t.me/" + username;
    return { proofId, expiresAt, privateLink: botLink + "?start=" + token, groupLink: botLink + "?startgroup=" + token };
  }

  async function status(formId, userId, proofId, destination) {
    requireConfigured();
    const proof = await findProof.get(formId, userId, proofRecordId(proofId, destination), username, Date.now());
    if (!proof) throw new HttpError(404, "This Telegram connection link has expired or was replaced.");
    if (proof.chat === null) return { chat: null };
    const { chatType, chatTitle } = unpack(proof.chat);
    return { chat: { type: chatType, title: chatTitle } };
  }

  async function consume(formId, userId, proofId, destination) {
    requireConfigured();
    const proof = await takeProof.get(formId, userId, proofRecordId(proofId, destination), username, Date.now());
    if (!proof) throw new HttpError(409, "A verified Telegram chat is required. Open Telegram from a current connection link.");
    return { ...unpack(proof.chat), managedBot: username };
  }

  function verifyWebhook(req, _res, next) {
    requireConfigured();
    const secret = req.get("X-Telegram-Bot-Api-Secret-Token");
    if (!secret || !safeEqual(digest(secret), webhookSecret)) throw new HttpError(403, "Invalid Telegram webhook secret.");
    next();
  }

  async function receiveWebhook(req, res) {
    const { message } = req.body ?? {};
    const { chat, from, forward_origin: forwarded, sender_chat: senderChat, text } = message ?? {};
    const command = typeof text === "string" && text.match(proofCommand);
    if (command && (!command[1] || command[1].toLowerCase() === username)
      && !forwarded && !senderChat && from?.is_bot === false && Number.isSafeInteger(from.id) && from.id > 0
      && chatTypes.has(chat?.type) && Number.isSafeInteger(chat.id)
      && (chat.type === "private" ? chat.id === from.id : chat.id < 0)) {
      const chatName = chat.type === "private" ? chat.first_name : chat.title;
      const chatTitle = (typeof chatName === "string" && cleanInline(chatName).slice(0, 128)) || "Telegram chat";
      const details = { chatId: String(chat.id), chatType: chat.type, chatTitle };
      await recordProof.run(pack(details), digest(command[2]), username, Date.now());
    }
    res.sendStatus(204);
  }

  return {
    available: Boolean(username), issue, status, consume,
    botAvailable: bot => Boolean(username && username === bot),
    endpoint: () => "https://api.telegram.org/bot" + config.TELEGRAM_BOT_TOKEN + "/sendMessage",
    webhook: [verifyWebhook, callbackBody, receiveWebhook],
  };
}
