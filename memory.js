import fs from "node:fs";
import path from "node:path";

// Só os dígitos de um JID: "5511999999999:12@s.whatsapp.net" -> "5511999999999"
export function num(jid) {
  return String(jid || "").split("@")[0].split(":")[0].replace(/\D/g, "");
}

// Converte participantes da Baileys em [{ pn, lid }] (número de telefone e LID, só dígitos)
export function membersFrom(participants = []) {
  return participants.map((p) => {
    const ids = [p.id, p.lid, p.phoneNumber].filter(Boolean);
    const pn = ids.find((i) => i.endsWith("@s.whatsapp.net"));
    const lid = ids.find((i) => i.endsWith("@lid"));
    return { pn: pn ? num(pn) : "", lid: lid ? num(lid) : "" };
  });
}

export const norm = (s) =>
  String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

// ---------- Busca de grupo tolerante a erro ----------
const STOP = new Set(["grupo", "grupos", "gp", "de", "do", "da", "dos", "das", "o", "a", "os", "as", "e", "no", "na", "em", "pra", "para"]);
const words = (s) => norm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !STOP.has(w));

// Semelhança 0..1 (distância de edição): "bataguasu" x "bataguassu" = 0.9
export function similarity(a, b) {
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  if (!m || !n) return 0;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return 1 - prev[n] / Math.max(m, n);
}

function wordMatches(q, w) {
  if (w.includes(q) || (q.length >= 4 && q.includes(w) && w.length >= 4)) return true; // orcamento x orcamentos
  return Math.min(q.length, w.length) >= 4 && similarity(q, w) >= 0.75; // erro de digitação
}

// Quanto do que a pessoa escreveu bate com o nome do grupo (0..1)
export function nameScore(query, name) {
  const qw = words(query);
  const nw = words(name);
  if (!qw.length || !nw.length) return 0;
  return qw.filter((q) => nw.some((w) => wordMatches(q, w))).length / qw.length;
}

// Memória em arquivo JSON, um item por grupo:
// {
//   name, members: [{ pn, lid }],
//   messages: [{ id, ts, from, text }],   // mensagens recentes (cruas)
//   longSummary: "...",                    // mensagens antigas compactadas (modo caveman)
//   rules: [{ id, text, ownerName, ownerIds, ownerIsAdmin, notifyJid, created }],
//   lastAnalyzedTs, nextRuleId
// }
// Todo grupo em que o bot está é guardado automaticamente (não precisa pedir para acompanhar).
export class Memory {
  // maxRaw: máximo de mensagens cruas por grupo (as mais antigas saem, sem gastar IA)
  // compactAt: ao consultar um grupo com mais que isso, as antigas viram memória caveman
  constructor(file, { maxRaw = 500, compactAt = 200 } = {}) {
    this.file = file;
    this.maxRaw = maxRaw;
    this.compactAt = compactAt;
    this.data = {};
    this.load();
    this.saveTimer = null;
  }

  load() {
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      this.data = {};
    }
  }

  // Grava em disco no máximo 1x por segundo (agora todo grupo é guardado, então chega muita mensagem)
  save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), 1000);
  }

  flush() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), "utf8");
  }

  // Garante que o grupo existe (e completa campos de versões antigas); atualiza nome/participantes
  ensureGroup(groupJid, groupName, members) {
    const g = (this.data[groupJid] ??= { name: groupName || groupJid });
    if (groupName) g.name = groupName;
    if (Array.isArray(members)) g.members = members;
    delete g.watched; // conceito antigo ("acompanhar"), não existe mais
    g.members ??= [];
    g.messages ??= [];
    g.longSummary ??= "";
    g.rules ??= [];
    g.lastAnalyzedTs ??= 0;
    g.nextRuleId ??= 1;
    this.save();
    return g;
  }

  has(groupJid) {
    return Boolean(this.data[groupJid]);
  }

  name(groupJid) {
    return this.data[groupJid]?.name || groupJid;
  }

  // ids: { num, lid } da pessoa (só dígitos)
  isMember(groupJid, ids) {
    const members = this.data[groupJid]?.members || [];
    return members.some((m) => (ids.num && m.pn === ids.num) || (ids.lid && m.lid === ids.lid));
  }

  // ---------- Mensagens ----------
  add(groupJid, entry) {
    return this.importMessages(groupJid, [entry]);
  }

  // Importa sem duplicar, em ordem de horário; acima de maxRaw as mais antigas saem
  importMessages(groupJid, entries) {
    if (!entries.length) return 0;
    const g = this.ensureGroup(groupJid);
    const seen = new Set(g.messages.map((m) => m.id).filter(Boolean));
    let added = 0;
    for (const e of entries) {
      if (e.id && seen.has(e.id)) continue;
      if (e.id) seen.add(e.id);
      g.messages.push(e);
      added++;
    }
    if (!added) return 0;
    g.messages.sort((a, b) => a.ts - b.ts);
    if (g.messages.length > this.maxRaw) g.messages.splice(0, g.messages.length - this.maxRaw);
    this.save();
    return added;
  }

  messages(groupJid, limit = Infinity) {
    const g = this.data[groupJid];
    if (!g) return [];
    return Number.isFinite(limit) ? g.messages.slice(-limit) : g.messages.slice();
  }

  newSince(groupJid, ts) {
    return (this.data[groupJid]?.messages || []).filter((m) => m.ts > ts);
  }

  // ---------- Memória longa (compactação sob demanda) ----------
  needsCompaction(groupJid) {
    return (this.data[groupJid]?.messages.length || 0) > this.compactAt;
  }

  // Lote a compactar: tudo menos as compactAt/2 mais recentes
  compactionBatch(groupJid) {
    const msgs = this.data[groupJid]?.messages || [];
    const keep = Math.floor(this.compactAt / 2);
    return msgs.slice(0, Math.max(0, msgs.length - keep));
  }

  applyCompaction(groupJid, newSummary, compacted) {
    const g = this.data[groupJid];
    if (!g) return;
    const ids = new Set(compacted.map((m) => m.id).filter(Boolean));
    const maxTs = Math.max(0, ...compacted.map((m) => m.ts));
    g.messages = g.messages.filter((m) => (m.id ? !ids.has(m.id) : m.ts > maxTs));
    g.longSummary = newSummary;
    this.save();
  }

  longSummary(groupJid) {
    return this.data[groupJid]?.longSummary || "";
  }

  // ---------- Regras de análise ----------
  addRule(groupJid, rule) {
    const g = this.ensureGroup(groupJid);
    const r = { id: g.nextRuleId++, created: Date.now(), ...rule };
    g.rules.push(r);
    if (!g.lastAnalyzedTs) g.lastAnalyzedTs = Date.now(); // analisa só daqui pra frente
    this.save();
    return r;
  }

  removeRule(groupJid, ruleId) {
    const g = this.data[groupJid];
    if (!g) return false;
    const before = g.rules.length;
    g.rules = g.rules.filter((r) => r.id !== Number(ruleId));
    this.save();
    return g.rules.length < before;
  }

  rules(groupJid) {
    return this.data[groupJid]?.rules || [];
  }

  lastAnalyzed(groupJid) {
    return this.data[groupJid]?.lastAnalyzedTs || 0;
  }

  setLastAnalyzed(groupJid, ts) {
    const g = this.data[groupJid];
    if (!g) return;
    g.lastAnalyzedTs = Math.max(g.lastAnalyzedTs || 0, ts);
    this.save();
  }

  // ---------- Listagem / busca ----------
  // [{ jid, name, count, rules }]; filter opcional (jid) => boolean
  groups(filter = () => true) {
    return Object.entries(this.data)
      .filter(([jid]) => filter(jid))
      .map(([jid, g]) => ({
        jid,
        name: g.name || jid,
        count: (g.messages || []).length,
        rules: g.rules || [],
      }));
  }

  // Acha o grupo pelo que a pessoa escreveu, mesmo com erro de digitação ou palavras a mais.
  // Só entre os grupos permitidos (filter).
  findGroup(query, filter = () => true) {
    const q = norm(query);
    if (!q) return { error: "Por favor, informe o nome do grupo (ou parte dele)." };
    const list = this.groups(filter);

    const exact = list.filter((g) => norm(g.name) === q);
    if (exact.length === 1) return { group: exact[0] };

    const contains = list.filter((g) => norm(g.name).includes(q));
    if (contains.length === 1) return { group: contains[0] };

    const pool = contains.length > 1 ? contains : list;
    const scored = pool
      .map((g) => ({ g, s: nameScore(query, g.name) }))
      .filter((x) => x.s >= 0.6)
      .sort((a, b) => b.s - a.s);

    if (scored.length === 0) {
      return { error: `Não encontrei nenhum grupo semelhante a "${query}" entre os grupos em que estou.` };
    }
    const best = scored.filter((x) => x.s === scored[0].s);
    if (best.length > 1) {
      return {
        error: `Encontrei mais de um grupo semelhante a "${query}":\n` +
          best.map((x) => `• ${x.g.name}`).join("\n") +
          "\nPor favor, indique qual deles.",
      };
    }
    return { group: best[0].g };
  }
}
