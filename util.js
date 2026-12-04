import { num } from "./memory.js";

// Tira os "envelopes" que o WhatsApp põe em volta da mensagem (temporária, visualização única...)
function unwrap(message) {
  let m = message || {};
  for (let i = 0; i < 3; i++) {
    const inner =
      m.ephemeralMessage?.message ||
      m.viewOnceMessage?.message ||
      m.viewOnceMessageV2?.message ||
      m.documentWithCaptionMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

export function extractText(message) {
  const m = unwrap(message);
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ""
  ).trim();
}

// contextInfo traz menções (mentionedJid) e a quem a mensagem responde (participant)
export function contextInfoOf(message) {
  const m = unwrap(message);
  for (const value of Object.values(m)) {
    if (value && typeof value === "object" && value.contextInfo) return value.contextInfo;
  }
  return null;
}

// Junta os IDs de uma pessoa: número de telefone e LID (só dígitos)
export function idsFrom(...jids) {
  const all = jids.filter(Boolean);
  const pn = all.find((j) => j.endsWith("@s.whatsapp.net"));
  const lid = all.find((j) => j.endsWith("@lid"));
  return { num: pn ? num(pn) : "", lid: lid ? num(lid) : "" };
}

const norm = (s) =>
  String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// No grupo, o assistente só responde quando é chamado:
// - mencionado com @
// - alguém responde a uma mensagem dele
// - a mensagem começa com o nome dele ("Assistente, ..." / "oi assistente ...")
export function isAddressedToBot({ message, text, botIds, botName }) {
  const ids = botIds.filter(Boolean);
  const ctx = contextInfoOf(message);
  if (ctx?.mentionedJid?.some((j) => ids.includes(num(j)))) return true;
  if (ctx?.participant && ids.includes(num(ctx.participant))) return true;

  const name = norm(botName);
  if (!name) return false;
  const re = new RegExp(`^(?:(?:oi|ola|ei|eai|e ai|opa|bom dia|boa tarde|boa noite)[\\s,!]+)?@?${escapeRe(name)}(?![a-z0-9])`);
  return re.test(norm(text));
}

// Tom profissional: remove qualquer emoji do texto antes de enviar (garantia, caso o modelo use)
export function stripEmoji(text) {
  return String(text || "")
    .replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}‍️⃣]/gu, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

// Limite simples de mensagens por pessoa por hora (evita abuso e gasto alto com a API)
export class RateLimiter {
  constructor(perHour) {
    this.perHour = perHour;
    this.hits = new Map();
    this.warned = new Map();
  }

  allow(key, now = Date.now()) {
    if (!this.perHour || !key) return true;
    const recent = (this.hits.get(key) || []).filter((t) => now - t < 3600_000);
    if (recent.length >= this.perHour) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }

  // Avisa no máximo uma vez a cada 10 minutos por pessoa
  shouldWarn(key, now = Date.now()) {
    const last = this.warned.get(key);
    if (last !== undefined && now - last < 600_000) return false;
    this.warned.set(key, now);
    return true;
  }
}
