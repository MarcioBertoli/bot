// Economia de tokens: tudo aqui roda no código, sem gastar nada com a IA.

const norm = (s) =>
  String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

// Só emoji/pontuação/espaço (sem letras nem números)
const ONLY_SYMBOLS = /^[\p{Extended_Pictographic}\p{P}\p{S}\s‍️]+$/u;

// Confirmações e risadas: não precisam de resposta da IA
const ACK =
  /^(?:ok+|okay|blz|beleza|vlw|valeu|obg|obrigad[oa]|brigad[oa]|tmj|show|top|fechou|fechado|certo|ta bom|tabom|ta|sim|isso|entendi|perfeito|massa|demais|boa|k{2,}|(?:rs)+s*|ha(?:ha)+h?|he(?:he)+|ata|ah|hm+|uhum|aham)[\s!.?]*$/;

// Cumprimentos soltos: no grupo são ruído (no privado o assistente responde)
const GREETING = /^(?:oi+|ola|opa|eae|e ai|bom dia|boa tarde|boa noite)[\s!.?,]*(?:gente|galera|pessoal|todos)?[\s!.?]*$/;

// Mensagem que só confirma algo ("ok", "valeu", "kkk", "👍"): não chama a IA
export function isAck(text) {
  const t = norm(text);
  return !t || ONLY_SYMBOLS.test(t) || ACK.test(t);
}

// Ruído para análises e resumos: confirmações + cumprimentos soltos
export function isNoise(text) {
  return isAck(text) || GREETING.test(norm(text));
}

const pad = (n) => String(n).padStart(2, "0");

// Transcrição compacta: tira ruído, data só quando muda o dia, hora curta, corta mensagens enormes
export function compactTranscript(msgs, { maxLen = 280 } = {}) {
  const lines = [];
  let day = "";
  for (const m of msgs) {
    if (isNoise(m.text)) continue;
    const d = new Date(m.ts);
    const dayStr = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
    if (dayStr !== day) {
      lines.push(`[${dayStr}]`);
      day = dayStr;
    }
    let text = String(m.text).replace(/\s+/g, " ").trim();
    if (text.length > maxLen) text = text.slice(0, maxLen) + "…";
    lines.push(`${pad(d.getHours())}:${pad(d.getMinutes())} ${m.from}: ${text}`);
  }
  return lines.join("\n");
}

// Modo caveman: usado só no que fica guardado e é reenviado várias vezes (memória longa).
// Nas respostas para pessoas não usamos, para o assistente continuar parecendo gente.
export const CAVEMAN =
  "Modo caveman: telegráfico, sem artigos, sem conectivos, sem enrolação. Só fato: quem, o quê, quando, valor, decisão, pendência. Abreviação óbvia ok.";

export function compactionPrompt(groupName, previousSummary, transcript) {
  return [
    `Memória do grupo "${groupName}". ${CAVEMAN}`,
    "Junte memória antiga + msgs abaixo numa memória nova. Máx 25 linhas. Descarta papo sem valor. Mantém nomes, datas, valores, combinados, pendências.",
    previousSummary ? `MEMÓRIA ANTIGA:\n${previousSummary}` : "",
    `MSGS:\n${transcript}`,
    "Responda só a memória nova.",
  ].filter(Boolean).join("\n");
}
