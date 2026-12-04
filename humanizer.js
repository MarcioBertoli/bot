// Comportamento "humano" para reduzir o risco de banimento:
// - espera um pouco antes de ler e marca como lida (não responde instantâneo)
// - fica "digitando..." enquanto a IA pensa e por um tempo proporcional ao tamanho da resposta
// - quebra respostas longas em até 3 mensagens, com pausa entre elas
// - intervalo mínimo entre envios no número todo (sem rajadas)
// - aparece online só quando está respondendo e some depois de um tempo parado
// - "ok", "valeu", "kkk" só são lidos, sem resposta

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// Divide o texto em mensagens pelas linhas em branco (máx. maxParts) e corta partes enormes
export function splitIntoMessages(text, { maxParts = 3, hardMax = 1200 } = {}) {
  const paras = String(text || "").split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  if (!paras.length) return [];
  const parts =
    paras.length <= maxParts ? paras : [...paras.slice(0, maxParts - 1), paras.slice(maxParts - 1).join("\n\n")];

  const out = [];
  for (let p of parts) {
    while (p.length > hardMax) {
      let cut = p.lastIndexOf("\n", hardMax);
      if (cut < hardMax * 0.4) cut = p.lastIndexOf(". ", hardMax) + 1;
      if (cut < hardMax * 0.4) cut = hardMax;
      out.push(p.slice(0, cut).trim());
      p = p.slice(cut).trim();
    }
    if (p) out.push(p);
  }
  return out;
}

// Tempo "digitando" para um texto (cps = caracteres por segundo)
export function typingMs(text, cps = 18) {
  return clamp((String(text).length / cps) * 1000 * rand(0.85, 1.15), 1200, 12000);
}

// Tempo até "ler" a mensagem recebida (mensagens maiores demoram um pouco mais)
export function readMs(incoming = "", min = 1500, max = 4500) {
  return clamp(rand(min, max) + String(incoming).length * 20, min, max + 3000);
}

export class Humanizer {
  constructor({
    getSock,
    enabled = true,
    cps = 18,
    readMin = 1500,
    readMax = 4500,
    gapMin = 1200,
    gapMax = 2500,
    offlineAfterMs = 45000,
    onSent,
  }) {
    Object.assign(this, { getSock, enabled, cps, readMin, readMax, gapMin, gapMax, offlineAfterMs, onSent });
    this.chains = new Map(); // uma fila por conversa
    this.lastSendAt = 0; // para o intervalo mínimo entre envios no número todo
    this.offlineTimer = null;
  }

  _chain(jid, fn) {
    const prev = this.chains.get(jid) || Promise.resolve();
    const next = prev.then(fn, fn);
    this.chains.set(jid, next.catch(() => {}));
    return next;
  }

  async _presence(type, jid) {
    if (!this.enabled) return;
    try {
      await this.getSock().sendPresenceUpdate(type, jid);
    } catch {}
  }

  async _online() {
    if (!this.enabled) return;
    clearTimeout(this.offlineTimer);
    await this._presence("available");
    this.offlineTimer = setTimeout(() => this._presence("unavailable"), this.offlineAfterMs);
  }

  async _throttle() {
    if (!this.enabled) return;
    const wait = this.lastSendAt + rand(this.gapMin, this.gapMax) - Date.now();
    if (wait > 0) await sleep(wait);
  }

  async _typeFor(jid, ms) {
    let left = ms;
    while (left > 0) {
      await this._presence("composing", jid); // o "digitando" expira sozinho, então renova
      const step = Math.min(left, 7000);
      await sleep(step);
      left -= step;
    }
  }

  async _deliver(jid, text, { quoted, alreadyTypedMs = 0 } = {}) {
    const sock = this.getSock();
    const parts = splitIntoMessages(text);
    for (let i = 0; i < parts.length; i++) {
      await this._online();
      if (this.enabled) {
        const t = typingMs(parts[i], this.cps) - (i === 0 ? alreadyTypedMs : 0);
        if (t > 0) await this._typeFor(jid, t);
      }
      await this._throttle();
      const sent = await sock.sendMessage(jid, { text: parts[i] }, i === 0 && quoted ? { quoted } : undefined);
      this.lastSendAt = Date.now();
      this.onSent?.(sent?.key?.id);
      await this._presence("paused", jid);
      if (this.enabled && i < parts.length - 1) await sleep(rand(700, 1800));
    }
  }

  // Responde a uma mensagem: "lê", marca como lida, fica digitando enquanto a IA trabalha e manda.
  // produce() é chamado na hora (a IA trabalha durante a "leitura") e devolve o texto da resposta.
  respond({ jid, key, incomingText = "", quoted, produce }) {
    const work = Promise.resolve().then(produce);
    return this._chain(jid, async () => {
      if (this.enabled) await sleep(readMs(incomingText, this.readMin, this.readMax));
      await this._online();
      try {
        await this.getSock().readMessages([key]);
      } catch {}

      const start = Date.now();
      let waiting = true;
      if (this.enabled) {
        (async () => {
          while (waiting) {
            await this._presence("composing", jid);
            await sleep(6000);
          }
        })();
      }
      let text;
      try {
        text = await work;
      } finally {
        waiting = false;
      }
      if (!text) {
        await this._presence("paused", jid);
        return;
      }
      await this._deliver(jid, text, { quoted, alreadyTypedMs: Date.now() - start });
    });
  }

  // Para "ok", "valeu", "kkk": só marca como lida depois de um tempo, sem responder
  readLater(key) {
    const delay = this.enabled ? rand(this.readMin, this.readMax * 2) : 0;
    setTimeout(async () => {
      try {
        await this.getSock().readMessages([key]);
      } catch {}
    }, delay);
  }

  // Mensagem por iniciativa própria (avisos, encaminhamentos). Não chame com await de dentro de um respond()
  // para a mesma conversa (ficaria esperando a si mesmo).
  send(jid, text, opts) {
    return this._chain(jid, () => this._deliver(jid, text, opts));
  }
}
