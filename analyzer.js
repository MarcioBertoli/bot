import { compactTranscript } from "./economy.js";

// Analisa as mensagens novas dos grupos e decide o que fazer, seguindo as regras que as
// pessoas criaram pelo chat ("me avisa quando pedirem orçamento", "encaminha pedidos pro grupo Vendas"...).
//
// Economia de tokens:
// - só roda em grupos que têm regra
// - nunca analisa mensagem por mensagem: junta em lote (batchSize msgs OU idleMs de silêncio)
// - manda só as mensagens novas (desde a última análise), sem ruído, + memória longa caveman

const TIPOS = new Set(["avisar", "encaminhar", "responder"]);

export function analysisPrompt({ groupName, rules, longSummary, transcript }) {
  return [
    `Analise msgs novas do grupo "${groupName}". Aja SÓ se alguma regra pedir. Na dúvida: nada.`,
    "Regras:",
    ...rules.map((r) => `#${r.id} (${r.ownerName}): ${r.text}`),
    longSummary ? `Contexto antigo:\n${longSummary}` : "",
    `Msgs novas:\n${transcript}`,
    'Saída: SÓ JSON {"acoes":[{"tipo":"avisar|encaminhar|responder","regra":N,"para":"<grupo ou número, só p/ encaminhar>","texto":"<msg pronta, 1 frase curta e direta, sem emoji>"}]}',
    'avisar = msg privada p/ dono da regra. responder = msg no próprio grupo. Sem ação: {"acoes":[]}',
  ].filter(Boolean).join("\n");
}

export function parseDecisions(raw, rules) {
  const text = String(raw || "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return [];
  try {
    const data = JSON.parse(text.slice(start, end + 1));
    const list = Array.isArray(data.acoes) ? data.acoes : [];
    return list
      .filter((a) => a && TIPOS.has(a.tipo) && typeof a.texto === "string" && a.texto.trim())
      .map((a) => ({ ...a, rule: rules.find((r) => r.id === Number(a.regra)) }))
      .filter((a) => a.rule && (a.tipo !== "encaminhar" || a.para));
  } catch {
    return [];
  }
}

export function createAnalyzer({ memory, ask, onDecision, batchSize = 15, idleMs = 5 * 60_000, maxActions = 3 }) {
  const timers = new Map();
  const pending = new Map();
  const running = new Set();

  // Chamar a cada mensagem nova guardada de um grupo
  function onNewMessage(jid) {
    if (!memory.rules(jid).length) return;
    const n = (pending.get(jid) || 0) + 1;
    pending.set(jid, n);
    clearTimeout(timers.get(jid));
    if (n >= batchSize) {
      run(jid);
      return;
    }
    timers.set(jid, setTimeout(() => run(jid), idleMs));
  }

  async function run(jid) {
    clearTimeout(timers.get(jid));
    timers.delete(jid);
    if (running.has(jid)) return [];
    running.add(jid);
    pending.set(jid, 0);
    try {
      const rules = memory.rules(jid);
      if (!rules.length) return [];
      const fresh = memory.newSince(jid, memory.lastAnalyzed(jid));
      if (!fresh.length) return [];
      const lastTs = fresh[fresh.length - 1].ts;

      const transcript = compactTranscript(fresh);
      if (!transcript) {
        memory.setLastAnalyzed(jid, lastTs); // só ruído ("kkk", "ok"): nem chama a IA
        return [];
      }

      const raw = await ask(
        analysisPrompt({ groupName: memory.name(jid), rules, longSummary: memory.longSummary(jid), transcript }),
        { tag: "análise" },
      );
      memory.setLastAnalyzed(jid, lastTs);
      const decisions = parseDecisions(raw, rules).slice(0, maxActions);
      for (const d of decisions) {
        try {
          await onDecision(jid, d);
        } catch (err) {
          console.error("Erro ao executar decisão:", err);
        }
      }
      return decisions;
    } catch (err) {
      console.error("Erro na análise:", err.message);
      return [];
    } finally {
      running.delete(jid);
    }
  }

  return { onNewMessage, run };
}
