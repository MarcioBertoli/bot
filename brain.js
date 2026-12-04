import fs from "node:fs";
import path from "node:path";

// Histórico de uma conversa com o assistente (uma por pessoa no privado, uma por grupo)
export class ChatLog {
  constructor(file, limit = 30) {
    this.file = file;
    this.limit = limit;
    this.items = [];
    try {
      this.items = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      this.items = [];
    }
  }

  // role: "user" | "assistant"; who: nome de quem falou
  push(role, text, who = "") {
    this.items.push({ role, who, text, ts: Date.now() });
    if (this.items.length > this.limit) this.items.splice(0, this.items.length - this.limit);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.items, null, 2), "utf8");
  }

  recent(n = 8) {
    return this.items.slice(-n);
  }
}

// Instruções escritas de forma enxuta de propósito: são enviadas em toda mensagem (economia de tokens)
const ACTIONS = `Ações (G = nome do grupo):
{"type":"summarize","group":G,"instruction":"opcional"}
{"type":"ask","group":G,"question":"..."}
{"type":"send","to":G ou número DDI,"content":"texto"} / {"type":"send","to":...,"summary_of":G}
{"type":"add_rule","group":G,"rule":"o que observar + o que fazer (avisar quem pediu / encaminhar p/ X / responder no grupo)"}
{"type":"remove_rule","group":G,"rule":N}
Regra = você analisa sozinho as msgs novas do grupo e age conforme ela. Use quando pedirem algo contínuo ("sempre que", "me avisa quando").`;

function formatGroup(g) {
  let s = `• ${g.name} (${g.count} msgs guardadas)`;
  for (const r of g.rules || []) s += `\n  regra #${r.id} (${r.ownerName}): ${r.text}`;
  return s;
}

export function buildPrompt({ botName, speaker, place, groups, groupContext, history, message, now }) {
  const chat = history.length
    ? history.map((h) => `${h.role === "assistant" ? botName : h.who || "Pessoa"}: ${h.text}`).join("\n")
    : "(início)";

  return [
    `Você é ${botName}, assistente virtual no WhatsApp. Ajuda qualquer pessoa em qualquer assunto e cuida dos grupos abaixo: lê, resume, responde sobre eles, envia msgs e analisa msgs por regras.`,
    "Você JÁ TEM guardadas as msgs de todos os grupos abaixo. Pediram algo de um grupo (\"olha o grupo X\", \"o que falaram no X\")? Use summarize ou ask direto com o nome do grupo, na mesma resposta. Nunca peça para acompanhar/monitorar e nunca diga que vai olhar depois.",
    "Tom normal e educado, sem emoji e sem gíria. Seja o mais curto possível: direto ao ponto, sem saudação longa, sem 'Prezado', sem despedida, sem repetir o pedido.",
    "Ao usar summarize ou ask, deixe reply vazio (o resultado já é enviado). Sem markdown (#, **, tabelas); use • só em listas.",
    "Não invente o que foi dito nos grupos. Faltando informação, pergunte. Se perguntarem se é robô: você é um assistente virtual.",
    `Agora: ${now} | Onde: ${place} | Quem fala: ${speaker.name}${speaker.isAdmin ? " (admin)" : ""}`,
    `Grupos em que você está:\n${groups.length ? groups.map(formatGroup).join("\n") : "(nenhum)"}`,
    groupContext ? `Msgs recentes deste grupo:\n${groupContext}` : "",
    `Conversa:\n${chat}`,
    ACTIONS,
    'Saída: SÓ JSON {"reply":"sua resposta","actions":[]}',
    `${speaker.name}: ${message}`,
  ].filter(Boolean).join("\n\n");
}

// Extrai {reply, actions} da resposta do modelo, tolerando texto ou bloco de código em volta
export function parsePlan(raw) {
  const text = String(raw || "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      const data = JSON.parse(text.slice(start, end + 1));
      return {
        reply: typeof data.reply === "string" ? data.reply : "",
        actions: Array.isArray(data.actions) ? data.actions.filter((a) => a && typeof a.type === "string") : [],
      };
    } catch {
      // cai no fallback abaixo
    }
  }
  return { reply: text.trim() || "Não entendi, pode repetir?", actions: [] };
}
