import {
  default as makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  Browsers,
} from "@whiskeysockets/baileys";
import pino from "pino";
import qrcode from "qrcode-terminal";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Memory, num, membersFrom } from "./memory.js";
import { createAssistant } from "./opencode.js";
import { ChatLog, buildPrompt, parsePlan } from "./brain.js";
import { extractText, idsFrom, isAddressedToBot, RateLimiter, stripEmoji } from "./util.js";
import { isAck, compactTranscript, compactionPrompt } from "./economy.js";
import { Humanizer } from "./humanizer.js";
import { createAnalyzer } from "./analyzer.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---------- Configuração (.env) ----------
const env = process.env;
const OWNER_NUMBER = (env.OWNER_NUMBER || "").replace(/\D/g, ""); // administrador (opcional)
const BOT_NAME = env.BOT_NAME || "Assistente";
const RATE_LIMIT_PER_HOUR = Number(env.RATE_LIMIT_PER_HOUR ?? 30);
const MAX_MESSAGES = Number(env.MAX_MESSAGES || 500);
const COMPACT_AT = Number(env.COMPACT_AT || 200);
const HUMANIZE = (env.HUMANIZE ?? "true") !== "false";
const ANALYZE_BATCH = Number(env.ANALYZE_BATCH || 15);
const ANALYZE_IDLE_MIN = Number(env.ANALYZE_IDLE_MIN || 5);
const ANALYSIS_ACTIONS_PER_HOUR = Number(env.ANALYSIS_ACTIONS_PER_HOUR || 6);

if (!OWNER_NUMBER) {
  console.warn("Aviso: OWNER_NUMBER vazio. Ninguém será administrador (só o 'Mensagens para mim mesmo' do número do bot).");
}

// LOG_LEVEL=error mostra erros internos da Baileys (ex: falha ao descriptografar). DEBUG=true mostra cada mensagem.
const logger = pino({ level: env.LOG_LEVEL || "silent" });
const DEBUG = env.DEBUG === "true";
const dbg = (...a) => DEBUG && console.log("[debug]", ...a);
const memory = new Memory(path.join(__dirname, "data", "memoria.json"), { maxRaw: MAX_MESSAGES, compactAt: COMPACT_AT });
const limiter = new RateLimiter(RATE_LIMIT_PER_HOUR);
const analysisLimiter = new RateLimiter(ANALYSIS_ACTIONS_PER_HOUR);

let assistant;
try {
  assistant = createAssistant({
    baseUrl: env.OPENCODE_API_URL || "https://opencode.ai/zen/v1",
    apiKey: env.OPENCODE_API_KEY || "",
    model: env.OPENCODE_MODEL || "",
    effort: env.REASONING_EFFORT || "minimal",
  });
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

// ---------- WhatsApp + humanização ----------
let sock; // socket atual (troca quando reconecta)
const sentIds = new Set(); // IDs das mensagens que o próprio bot mandou (para não responder a si mesmo)
const humanizer = new Humanizer({
  getSock: () => sock,
  enabled: HUMANIZE,
  cps: Number(env.TYPING_CPS || 18),
  onSent: (id) => {
    if (!id) return;
    sentIds.add(id);
    if (sentIds.size > 2000) sentIds.delete(sentIds.values().next().value);
  },
});

// Envio por iniciativa própria (avisos, encaminhamentos), sem travar quem chamou
function sendLater(jid, text) {
  humanizer.send(jid, stripEmoji(text)).catch((err) => console.error("Erro ao enviar:", err.message));
}

// ---------- Conversas com o assistente (uma por pessoa no privado, uma por grupo) ----------
const chatLogs = new Map();
function chatFor(key) {
  if (!chatLogs.has(key)) chatLogs.set(key, new ChatLog(path.join(__dirname, "data", "conversas", `${key}.json`)));
  return chatLogs.get(key);
}

// ---------- Mensagens dos grupos ----------
// Toda mensagem de todo grupo em que o bot está é guardada. Não precisa pedir para "acompanhar".

function entryFromMsg(msg, text) {
  const from = msg.key.fromMe
    ? "Número do bot"
    : msg.pushName || num(msg.key.participantAlt || msg.key.participant) || "Alguém";
  return { id: msg.key.id, ts: Number(msg.messageTimestamp || 0) * 1000 || Date.now(), from, text };
}

function handleGroupMessage(jid, msg, text) {
  if (memory.add(jid, entryFromMsg(msg, text))) analyzer.onNewMessage(jid);
}

// Memória longa SOB DEMANDA: só quando alguém consulta um grupo com mais de COMPACT_AT msgs,
// as mais antigas viram resumo caveman. Grupo que ninguém consulta não gasta nada de IA.
const compacting = new Map(); // jid -> Promise (quem pedir junto espera a mesma compactação)
function compactIfNeeded(jid) {
  if (!memory.needsCompaction(jid)) return Promise.resolve();
  if (!compacting.has(jid)) compacting.set(jid, doCompact(jid));
  return compacting.get(jid);
}

async function doCompact(jid) {
  try {
    const batch = memory.compactionBatch(jid);
    const transcript = compactTranscript(batch);
    const summary = transcript
      ? await assistant.ask(compactionPrompt(memory.name(jid), memory.longSummary(jid), transcript), { tag: "memória" })
      : memory.longSummary(jid);
    if (summary || !transcript) memory.applyCompaction(jid, summary || memory.longSummary(jid), batch);
  } catch (err) {
    console.error("Erro ao compactar memória:", err.message);
  } finally {
    compacting.delete(jid);
  }
}

// Contexto de um grupo para a IA: memória longa (caveman) + mensagens recentes compactas
function groupKnowledge(jid) {
  const long = memory.longSummary(jid);
  const recent = compactTranscript(memory.messages(jid));
  return [long ? `MEMÓRIA ANTIGA:\n${long}` : "", recent ? `MSGS RECENTES:\n${recent}` : ""].filter(Boolean).join("\n");
}

function recentGroupLines(jid, n = 25) {
  return compactTranscript(memory.messages(jid, n));
}

const EMPTY_GROUP =
  "Ainda não há mensagens registradas deste grupo. Tenho acesso apenas ao que foi enviado após a minha entrada no grupo e ao histórico recebido na conexão do número.";

async function summarize(group, extra) {
  await compactIfNeeded(group.jid);
  const knowledge = groupKnowledge(group.jid);
  if (!knowledge) return EMPTY_GROUP;
  return assistant.ask(
    [
      `Resuma o grupo de WhatsApp "${group.name}".`,
      "O mais curto possível: só o essencial, tópicos curtos com •. Sem introdução, sem títulos, sem seções vazias, sem emoji.",
      extra ? `Pedido: ${extra}` : "",
      knowledge,
    ].filter(Boolean).join("\n"),
    { tag: "resumo" },
  );
}

async function answer(group, question) {
  await compactIfNeeded(group.jid);
  const knowledge = groupKnowledge(group.jid);
  if (!knowledge) return EMPTY_GROUP;
  return assistant.ask(
    [
      `Responda em 1 ou 2 frases, sem emoji, usando só o conteúdo do grupo "${group.name}". Se não constar, diga que não há registro.`,
      knowledge,
      `Pergunta: ${question}`,
    ].join("\n"),
    { tag: "pergunta" },
  );
}

// ---------- Permissões ----------
// ctx = { speaker: { name, ids: { num, lid }, isAdmin }, groupJid (grupo onde chamaram ou null), notifyJid }
// Qualquer pessoa acessa todos os grupos em que o robô está (não precisa ser membro do grupo).
function canAccess(ctx, groupJid) {
  return memory.has(groupJid);
}

function resolveGroup(ctx, name) {
  return memory.findGroup(String(name || ""), (jid) => canAccess(ctx, jid));
}

function resolveDestination(ctx, to) {
  const raw = String(to || "").trim();
  const digits = raw.replace(/\D/g, "");
  if (digits.length >= 10 && /^[\d\s()+-]+$/.test(raw)) {
    if (!ctx.speaker.isAdmin) {
      return { error: "O envio para números avulsos é restrito ao administrador. Posso enviar para os grupos em que estou." };
    }
    return { jid: `${digits}@s.whatsapp.net`, label: digits };
  }
  const found = resolveGroup(ctx, raw);
  if (found.error) return { error: found.error };
  return { jid: found.group.jid, label: `o grupo ${found.group.name}` };
}

async function runAction(a, ctx) {
  switch (a.type) {
    case "summarize": {
      const r = resolveGroup(ctx, a.group);
      if (r.error) return r.error;
      return await summarize(r.group, a.instruction);
    }

    case "ask": {
      const r = resolveGroup(ctx, a.group);
      if (r.error) return r.error;
      return await answer(r.group, a.question || "");
    }

    case "add_rule": {
      const r = resolveGroup(ctx, a.group);
      if (r.error) return r.error;
      if (!a.rule) return "Por favor, informe a regra: o que devo observar e qual ação devo tomar.";
      const rule = memory.addRule(r.group.jid, {
        text: String(a.rule).slice(0, 300),
        ownerName: ctx.speaker.name,
        ownerIds: ctx.speaker.ids,
        ownerIsAdmin: ctx.speaker.isAdmin,
        notifyJid: ctx.notifyJid,
      });
      return `(regra #${rule.id} criada em ${r.group.name})`;
    }

    case "remove_rule": {
      const r = resolveGroup(ctx, a.group);
      if (r.error) return r.error;
      const rule = memory.rules(r.group.jid).find((x) => x.id === Number(a.rule));
      if (!rule) return `Não encontrei a regra #${a.rule} no grupo ${r.group.name}.`;
      const isOwner = (ctx.speaker.ids.num && rule.ownerIds?.num === ctx.speaker.ids.num) ||
        (ctx.speaker.ids.lid && rule.ownerIds?.lid === ctx.speaker.ids.lid);
      if (!isOwner && !ctx.speaker.isAdmin) return `A regra #${rule.id} pertence a ${rule.ownerName}. Somente o autor ou o administrador podem removê-la.`;
      memory.removeRule(r.group.jid, rule.id);
      return "";
    }

    case "send": {
      const dest = resolveDestination(ctx, a.to);
      if (dest.error) return dest.error;
      let content = a.content;
      if (!content && a.summary_of) {
        const src = resolveGroup(ctx, a.summary_of);
        if (src.error) return src.error;
        content = `*Resumo do grupo ${src.group.name}*\n${await summarize(src.group, a.instruction)}`;
      }
      if (!content) return "Não há conteúdo para enviar.";
      const sameChat = dest.jid === ctx.groupJid;
      sendLater(dest.jid, sameChat ? content : `${content}\n\n_(enviado a pedido de ${ctx.speaker.name})_`);
      return "";
    }

    default:
      return "";
  }
}

// Decisões da análise automática (regras): executa com as permissões de quem criou a regra
async function onDecision(jid, d) {
  if (!analysisLimiter.allow(jid)) {
    console.log(`Limite de ações automáticas atingido em ${memory.name(jid)}; decisão ignorada.`);
    return;
  }
  const rule = d.rule;
  const groupName = memory.name(jid);
  const ctx = {
    speaker: { name: rule.ownerName, ids: rule.ownerIds || {}, isAdmin: Boolean(rule.ownerIsAdmin) },
    groupJid: jid,
  };
  console.log(`[decisão] ${groupName}: regra #${rule.id} -> ${d.tipo}`);

  if (d.tipo === "avisar") {
    if (rule.notifyJid) sendLater(rule.notifyJid, `${d.texto}\n\n_(${groupName}, regra #${rule.id})_`);
  } else if (d.tipo === "responder") {
    sendLater(jid, d.texto);
  } else if (d.tipo === "encaminhar") {
    const dest = resolveDestination(ctx, d.para);
    if (dest.error) {
      if (rule.notifyJid) sendLater(rule.notifyJid, `Não foi possível encaminhar a mensagem do grupo ${groupName} (regra #${rule.id}): ${dest.error}`);
      return;
    }
    sendLater(dest.jid, `${d.texto}\n\n_(encaminhado do grupo ${groupName})_`);
  }
}

const analyzer = createAnalyzer({
  memory,
  ask: assistant.ask,
  onDecision,
  batchSize: ANALYZE_BATCH,
  idleMs: ANALYZE_IDLE_MIN * 60_000,
});

// ---------- Conversa ----------
async function produceReply(text, ctx) {
  const chatLog = chatFor(ctx.chatKey);
  try {
    chatLog.push("user", text, ctx.speaker.name);
    const prompt = buildPrompt({
      botName: BOT_NAME,
      speaker: ctx.speaker,
      place: ctx.groupJid ? `grupo "${memory.name(ctx.groupJid)}" (te chamaram; resposta vai pro grupo todo)` : "privado",
      groups: memory.groups((jid) => canAccess(ctx, jid)),
      groupContext: ctx.groupJid ? recentGroupLines(ctx.groupJid) : "",
      history: chatLog.recent(9).slice(0, -1), // a mensagem atual já vai no fim do prompt
      message: text,
      now: new Date().toLocaleString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }),
    });
    const plan = parsePlan(await assistant.ask(prompt, { tag: "conversa" }));

    const results = [];
    for (const a of plan.actions) {
      try {
        const out = await runAction(a, ctx);
        if (out) results.push(out);
      } catch (err) {
        console.error("Erro na ação:", a, err);
        results.push(`Não foi possível concluir esta ação: ${err.message}`);
      }
    }

    const final = stripEmoji([plan.reply, ...results].filter(Boolean).join("\n\n")) || "Concluído.";
    chatLog.push("assistant", final, BOT_NAME);
    return final;
  } catch (err) {
    console.error("Erro no assistente:", err);
    return "Ocorreu um erro ao processar a sua solicitação. Por favor, tente novamente em alguns instantes.";
  }
}

function converse(msg, text, ctx) {
  return humanizer.respond({
    jid: ctx.replyJid,
    key: msg.key,
    incomingText: text,
    quoted: ctx.groupJid ? msg : undefined, // no grupo, responde citando quem chamou
    produce: () => produceReply(text, ctx),
  });
}

// ---------- Conexão ----------
async function refreshGroup(jid) {
  try {
    const meta = await sock.groupMetadata(jid);
    memory.ensureGroup(jid, meta.subject, membersFrom(meta.participants));
  } catch (err) {
    console.error("Não consegui atualizar o grupo:", err.message);
  }
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(__dirname, "auth"));
  sock = makeWASocket({
    auth: state,
    logger,
    syncFullHistory: true, // pede ao celular o histórico recente no pareamento
    browser: Browsers.windows("Desktop"), // aparece como WhatsApp Desktop no Windows
    markOnlineOnConnect: false, // não fica "online" o tempo todo
  });

  sock.ev.on("creds.update", saveCreds);

  // Grupos e participantes: mantém a lista de quem é membro de cada grupo
  sock.ev.on("groups.upsert", (groups) => {
    for (const g of groups) memory.ensureGroup(g.id, g.subject, membersFrom(g.participants));
  });
  sock.ev.on("groups.update", (updates) => {
    for (const u of updates) if (u.id && u.subject) memory.ensureGroup(u.id, u.subject);
  });
  sock.ev.on("group-participants.update", ({ id }) => {
    if (id) refreshGroup(id);
  });

  // Histórico que chega do celular (no pareamento ou sob demanda)
  sock.ev.on("messaging-history.set", ({ messages }) => {
    const byGroup = new Map();
    for (const msg of messages || []) {
      try {
        const jid = msg.key?.remoteJid;
        if (!jid || !jid.endsWith("@g.us") || !msg.message) continue;
        const text = extractText(msg.message);
        if (!text) continue;
        if (!byGroup.has(jid)) byGroup.set(jid, []);
        byGroup.get(jid).push(entryFromMsg(msg, text));
      } catch (err) {
        console.error("Erro ao ler histórico:", err);
      }
    }
    for (const [jid, entries] of byGroup) memory.importMessages(jid, entries);
    if (byGroup.size) console.log(`Histórico recebido: ${byGroup.size} grupo(s).`);
  });

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      // A Baileys 7 não desenha mais o QR sozinha: desenhamos aqui (ele se renova a cada ~20s)
      console.log("\nEscaneie no celular do assistente: WhatsApp > Aparelhos conectados > Conectar um aparelho\n");
      qrcode.generate(qr, { small: true });
    }
    if (connection === "open") {
      console.log(`${BOT_NAME} conectado ao WhatsApp. Humanização: ${HUMANIZE ? "ligada" : "DESLIGADA"}.`);
      try {
        const all = await sock.groupFetchAllParticipating();
        for (const g of Object.values(all)) memory.ensureGroup(g.id, g.subject, membersFrom(g.participants));
        console.log(`${Object.keys(all).length} grupo(s) encontrado(s).`);
      } catch (err) {
        console.error("Não consegui listar os grupos:", err.message);
      }
    }
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        console.log("Sessão encerrada no celular. Apague a pasta 'auth' e rode de novo para parear.");
      } else {
        const wait = 3000 + Math.random() * 7000; // não reconecta em rajada
        console.log(`Conexão caiu, reconectando em ${Math.round(wait / 1000)}s...`);
        setTimeout(() => start().catch((e) => console.error(e)), wait);
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    dbg(`chegaram ${messages.length} msg(s), tipo=${type}`);
    if (type !== "notify") return;
    for (const msg of messages) {
      try {
        const jid = msg.key.remoteJid;
        dbg(`msg de ${msg.key.participant || jid} em ${jid} fromMe=${msg.key.fromMe} tipos=${Object.keys(msg.message || {}).join(",") || "(vazia: não descriptografou?)"}`);
        if (!jid || jid === "status@broadcast" || !msg.message) continue;
        if (msg.key.fromMe && sentIds.has(msg.key.id)) continue; // mensagem que o próprio bot mandou

        const text = extractText(msg.message);
        if (!text) {
          dbg("ignorada: sem texto");
          continue;
        }
        dbg(`texto: ${text.slice(0, 80)}`);

        const botIds = [num(sock.user?.id), num(sock.user?.lid)];

        // ----- Grupo: guarda a mensagem e só responde quando chamado -----
        if (jid.endsWith("@g.us")) {
          handleGroupMessage(jid, msg, text);
          if (msg.key.fromMe) continue;
          if (!isAddressedToBot({ message: msg.message, text, botIds, botName: BOT_NAME })) {
            dbg("grupo: guardada, não chamaram o assistente");
            continue;
          }

          const ids = idsFrom(msg.key.participant, msg.key.participantAlt);
          const isAdmin = Boolean(OWNER_NUMBER) && ids.num === OWNER_NUMBER;
          if (!isAdmin && !limiter.allow(ids.num || ids.lid)) continue; // no grupo, fica quieto

          const speaker = { name: msg.pushName || ids.num || "Alguém", ids, isAdmin };
          const notifyJid = ids.num ? `${ids.num}@s.whatsapp.net` : msg.key.participant;
          converse(msg, text, { speaker, groupJid: jid, chatKey: `g_${num(jid)}`, replyJid: jid, notifyJid });
          continue;
        }

        // ----- Privado: qualquer pessoa pode conversar -----
        const selfChat = botIds.includes(num(jid));
        if (msg.key.fromMe && !selfChat) {
          dbg("ignorada: enviada pelo próprio número do bot em conversa de outra pessoa");
          continue;
        }

        // "ok", "valeu", "kkk", 👍: só lê (como uma pessoa faria), sem gastar com a IA
        if (isAck(text)) {
          dbg("só confirmação (ok/valeu): marcada como lida, sem resposta");
          humanizer.readLater(msg.key);
          continue;
        }

        const ids = msg.key.fromMe ? { num: OWNER_NUMBER || num(sock.user?.id), lid: "" } : idsFrom(jid, msg.key.remoteJidAlt);
        const isAdmin = msg.key.fromMe || (Boolean(OWNER_NUMBER) && ids.num === OWNER_NUMBER);
        const key = ids.num || ids.lid;

        if (!isAdmin && !limiter.allow(key)) {
          if (limiter.shouldWarn(key)) sendLater(jid, "Recebi muitas mensagens em um curto período. Por favor, aguarde alguns minutos e tente novamente.");
          continue;
        }

        const speaker = { name: msg.key.fromMe ? "Administrador" : msg.pushName || key || "Alguém", ids, isAdmin };
        converse(msg, text, { speaker, groupJid: null, chatKey: `p_${key}`, replyJid: jid, notifyJid: jid });
      } catch (err) {
        console.error("Erro ao processar mensagem:", err);
      }
    }
  });
}

// Garante que a memória vai pro disco ao fechar (Ctrl+C)
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    memory.flush();
    process.exit(0);
  });
}

start().catch((err) => {
  console.error("Falha ao iniciar:", err);
  process.exit(1);
});
