// Conexão com bancos via Pluggy (Open Finance), só no app de PC.
// As chaves ficam no PC, fora da pasta de dados (que vai para o Google Drive),
// criptografadas pelo Windows (safeStorage/DPAPI). A tela nunca recebe o segredo.
const { app, ipcMain, net, safeStorage } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const API = (process.env.MYSPACE_PLUGGY_API || "https://api.pluggy.ai").replace(/\/+$/, "");
const file = () => path.join(app.getPath("userData"), "pluggy.json");
const ITEM_RE = /^[0-9a-f-]{36}$/i;

function readCfg() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), "utf8"));
    const secret = raw.encrypted
      ? safeStorage.decryptString(Buffer.from(raw.secret, "base64"))
      : Buffer.from(raw.secret, "base64").toString("utf8");
    return { clientId: raw.clientId, clientSecret: secret, itemIds: raw.itemIds || [], lastSync: raw.lastSync || null };
  } catch {
    return null;
  }
}
function writeCfg(cfg) {
  const encrypted = safeStorage.isEncryptionAvailable();
  const secret = encrypted ? safeStorage.encryptString(cfg.clientSecret).toString("base64") : Buffer.from(cfg.clientSecret, "utf8").toString("base64");
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify({ clientId: cfg.clientId, secret, encrypted, itemIds: cfg.itemIds, lastSync: cfg.lastSync || null }, null, 2), { mode: 0o600 });
}

const status = () => {
  const c = readCfg();
  return c ? { configured: true, itemIds: c.itemIds, lastSync: c.lastSync, clientIdHint: `${c.clientId.slice(0, 4)}…` } : { configured: false, itemIds: [], lastSync: null, clientIdHint: null };
};

async function call(method, url, { body, apiKey } = {}) {
  let res;
  try {
    res = await net.fetch(url, {
      method,
      headers: { "Content-Type": "application/json", Accept: "application/json", ...(apiKey ? { "X-API-KEY": apiKey } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
    });
  } catch {
    throw new Error("Sem conexão com o Pluggy. Verifique a internet e tente de novo.");
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* resposta não-JSON */ }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error(url.endsWith("/auth") ? "O Pluggy recusou o Client ID ou o Client Secret. Confira as chaves." : "O Pluggy negou acesso a esta conexão. Confira o Item ID e se a conexão está compartilhada com a sua aplicação.");
    }
    if (res.status === 404) throw new Error("Conexão não encontrada no Pluggy. Confira o Item ID.");
    if (res.status === 429) throw new Error("O Pluggy pediu para esperar um pouco (muitas consultas). Tente daqui a alguns minutos.");
    throw new Error(`O Pluggy respondeu com erro (${res.status})${json && json.message ? `: ${json.message}` : ""}.`);
  }
  return json;
}

async function apiKeyFor(cfg) {
  const r = await call("POST", `${API}/auth`, { body: { clientId: cfg.clientId, clientSecret: cfg.clientSecret, nonExpiring: false } });
  if (!r || !r.apiKey) throw new Error("O Pluggy não devolveu a chave de acesso.");
  return r.apiKey;
}

const q = (params) => "?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();

async function allTransactions(apiKey, accountId, dateFrom) {
  const out = [];
  let after;
  for (let i = 0; i < 200; i++) {
    const page = await call("GET", `${API}/v2/transactions${q({ accountId, dateFrom, after })}`, { apiKey });
    out.push(...(page.results || []));
    if (!page.next) break;
    after = new URL(page.next, API).searchParams.get("after");
    if (!after) break;
  }
  return out;
}

async function allInvestments(apiKey, itemId) {
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const r = await call("GET", `${API}/investments${q({ itemId, page, pageSize: 500 })}`, { apiKey });
    out.push(...(r.results || []));
    if (!r.totalPages || page >= r.totalPages) break;
  }
  return out;
}

const day = (d) => (typeof d === "string" ? d.slice(0, 10) : null);

/** Busca tudo e devolve só o que o My Space usa (sem dados de documento, conta ou titular). */
async function sync(event, opts) {
  const cfg = readCfg();
  if (!cfg) throw new Error("Conecte o Pluggy primeiro.");
  const sinceByAccount = (opts && opts.sinceByAccount) || {};
  const defaultSince = (opts && opts.defaultSince) || null;
  const apiKey = await apiKeyFor(cfg);
  const items = [];
  for (const itemId of cfg.itemIds) {
    let connector = null;
    try {
      const it = await call("GET", `${API}/items/${itemId}`, { apiKey });
      connector = it && it.connector ? it.connector.name : null;
    } catch { /* o acesso pessoal pode não listar o item; seguimos pelas contas */ }
    const acc = await call("GET", `${API}/accounts${q({ itemId })}`, { apiKey });
    const accounts = [];
    for (const a of acc.results || []) {
      const txs = await allTransactions(apiKey, a.id, sinceByAccount[a.id] || defaultSince);
      accounts.push({
        id: a.id, type: a.type, subtype: a.subtype, name: a.marketingName || a.name, number: a.number ? String(a.number).replace(/\D/g, "").slice(-4) || null : null,
        balance: a.balance, currency: a.currencyCode,
        transactions: txs.map((t) => ({
          id: t.id, date: day(t.date), description: (t.merchant && (t.merchant.name || t.merchant.businessName)) || t.description || t.descriptionRaw || "Lançamento",
          amount: t.amountInAccountCurrency ?? t.amount, type: t.type, status: t.status || "POSTED", category: t.category || null,
          installment: t.creditCardMetadata && t.creditCardMetadata.totalInstallments ? `${t.creditCardMetadata.installmentNumber}/${t.creditCardMetadata.totalInstallments}` : null,
        })),
      });
    }
    let investments = [];
    try {
      investments = (await allInvestments(apiKey, itemId)).map((i) => ({
        id: i.id, name: i.name, code: i.code, type: i.type, subtype: i.subtype, balance: i.balance, amount: i.amount, amountOriginal: i.amountOriginal,
        quantity: i.quantity, date: day(i.date), purchaseDate: day(i.purchaseDate) || day(i.issueDate), status: i.status, institution: i.institution ? i.institution.name : null,
      }));
    } catch (e) {
      if (!/negou acesso|não encontrada/.test(String(e.message))) throw e;
    }
    items.push({ itemId, connector, accounts, investments });
  }
  writeCfg({ ...cfg, lastSync: new Date().toISOString() });
  return { items, syncedAt: new Date().toISOString() };
}

async function checkAccess(cfg) {
  const apiKey = await apiKeyFor(cfg);
  const found = [];
  for (const itemId of cfg.itemIds) {
    const r = await call("GET", `${API}/accounts${q({ itemId })}`, { apiKey });
    found.push({ itemId, accounts: (r.results || []).length });
  }
  return found;
}

/** Só guarda as chaves depois de o Pluggy aceitar (chave errada nunca fica salva). */
async function save(event, input) {
  const clientId = String(input && input.clientId || "").trim();
  const clientSecret = String(input && input.clientSecret || "").trim();
  const itemIds = [...new Set(String(input && input.itemIds || "").split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))];
  const prev = readCfg();
  if (!clientId) throw new Error("Informe o Client ID.");
  if (!clientSecret && !(prev && prev.clientId === clientId)) throw new Error("Informe o Client Secret.");
  if (itemIds.length === 0) throw new Error("Informe pelo menos um Item ID.");
  const bad = itemIds.find((id) => !ITEM_RE.test(id));
  if (bad) throw new Error(`"${bad}" não parece um Item ID (formato 8-4-4-4-12).`);
  const cfg = { clientId, clientSecret: clientSecret || prev.clientSecret, itemIds, lastSync: prev && prev.clientId === clientId ? prev.lastSync : null };
  const found = await checkAccess(cfg);
  writeCfg(cfg);
  return { status: status(), found };
}

async function test() {
  const cfg = readCfg();
  if (!cfg) throw new Error("Conecte o Pluggy primeiro.");
  return checkAccess(cfg);
}

function clear() {
  try { fs.rmSync(file()); } catch { /* já não existia */ }
  return status();
}

/** Respostas sempre {ok, value|error}, para a mensagem chegar inteira na tela. */
function wrap(fn) {
  return async (...args) => {
    try { return { ok: true, value: await fn(...args) }; } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  };
}

function registerPluggy() {
  ipcMain.handle("pluggy:status", wrap(status));
  ipcMain.handle("pluggy:save", wrap(save));
  ipcMain.handle("pluggy:test", wrap(test));
  ipcMain.handle("pluggy:sync", wrap(sync));
  ipcMain.handle("pluggy:clear", wrap(clear));
}

module.exports = { registerPluggy };
