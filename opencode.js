// Cliente direto da API do OpenCode (compatível com OpenAI Chat Completions).
// Economia: reasoning_effort "minimal" por padrão (mediu ~70-85% menos tokens de saída
// com o muse-ember-1.0, porque quase tudo que ele gastava era "raciocínio" interno).

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createAssistant({ baseUrl, apiKey, model, effort = "minimal", log = true }) {
  if (!apiKey) throw new Error("Defina OPENCODE_API_KEY no .env");
  if (!model) throw new Error("Defina OPENCODE_MODEL no .env (ex: muse-ember-1.0)");

  const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const stats = { calls: 0, input: 0, output: 0, reasoning: 0, cost: 0 };
  let effortSupported = true;

  async function request(body) {
    let res;
    let data;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      data = await res.json().catch(() => null);
      if (res.ok || ![429, 500, 502, 503, 504].includes(res.status)) break;
      await sleep(1500 * 2 ** attempt); // espera e tenta de novo
    }
    return { res, data };
  }

  // opts: { effort, tag }
  async function ask(prompt, opts = {}) {
    const body = { model, messages: [{ role: "user", content: prompt }] };
    const eff = opts.effort ?? effort;
    if (effortSupported && eff && eff !== "default") body.reasoning_effort = eff;

    let { res, data } = await request(body);

    // Se trocar para um modelo que não aceita esse nível de raciocínio, segue sem ele
    if (!res.ok && body.reasoning_effort && /reasoning/i.test(JSON.stringify(data))) {
      effortSupported = false;
      delete body.reasoning_effort;
      ({ res, data } = await request(body));
    }

    if (!res.ok) {
      throw new Error(`API do OpenCode respondeu ${res.status}: ${JSON.stringify(data ?? res.statusText)}`);
    }

    const u = data?.usage;
    if (u) {
      stats.calls++;
      stats.input += u.prompt_tokens || 0;
      stats.output += u.completion_tokens || 0;
      stats.reasoning += u.completion_tokens_details?.reasoning_tokens || 0;
      stats.cost += u.cost || 0;
      if (log) {
        console.log(
          `[uso] ${opts.tag || "ia"}: entrada ${u.prompt_tokens} | saída ${u.completion_tokens}` +
            ` (raciocínio ${u.completion_tokens_details?.reasoning_tokens ?? "?"})` +
            ` | sessão: ${stats.calls} chamadas, ${stats.input + stats.output} tokens, US$ ${stats.cost.toFixed(4)}`,
        );
      }
    }

    const text = data?.choices?.[0]?.message?.content?.trim();
    return text || "";
  }

  return { ask, stats };
}
