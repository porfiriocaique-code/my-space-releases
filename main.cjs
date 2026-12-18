// My Space — app de PC (Electron).
// Mostra o build estático do Next (pasta app/) e guarda os dados em arquivos
// JSON numa pasta escolhida pelo usuário (ex.: uma pasta do Google Drive).
const { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const crypto = require("node:crypto");
const { registerPluggy } = require("./pluggy.cjs");

const APP_DIR = path.join(__dirname, "app");
const PREFIX = "myspace:v1:";
const KEY_RE = /^myspace:v1:([a-z_]{1,40})$/;
const FILE_RE = /^([a-z_]{1,40})\.json$/;

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

// ---------- configuração (onde ficam os dados) ----------
const configPath = () => path.join(app.getPath("userData"), "config.json");
function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), "utf8"));
  } catch {
    return {};
  }
}
function writeConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2));
}
let dataDir = null;
/** Pasta do Google Drive para computador ("Meu Drive" / "My Drive"), se houver. */
function findGoogleDrive() {
  if (process.platform !== "win32") return null;
  for (const letter of "GDEFHIJKLMNOPQRSTUVWXYZ") {
    for (const name of ["Meu Drive", "My Drive"]) {
      const dir = `${letter}:\\${name}`;
      try {
        if (fs.statSync(dir).isDirectory()) return dir;
      } catch {
        /* não existe */
      }
    }
  }
  return null;
}
function defaultDataDir() {
  const drive = findGoogleDrive();
  return drive ? path.join(drive, "My Space") : path.join(app.getPath("documents"), "My Space");
}
function getDataDir() {
  if (!dataDir) {
    const cfg = readConfig();
    if (!cfg.dataDir) writeConfig({ ...cfg, dataDir: defaultDataDir() });
    dataDir = readConfig().dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
  }
  return dataDir;
}
/** A pasta de dados está acessível? (o Google Drive pode demorar a abrir com o Windows) */
function dataDirReady() {
  try {
    dataDir = null;
    getDataDir();
    return true;
  } catch {
    dataDir = null;
    return false;
  }
}

// ---------- armazenamento em arquivos ----------
// Um arquivo por coleção (tasks.json, goals.json, preferences.json...).
// arquivo -> { mtime, hash } da última vez que o app leu ou gravou (para notar mudanças vindas do Drive)
const known = new Map();
// coleções que mudaram fora do app e cuja tela ainda não foi avisada
const pending = new Set();

function fileFor(key) {
  const m = KEY_RE.exec(key);
  if (!m) throw new Error("Chave de dados inválida.");
  return path.join(getDataDir(), `${m[1]}.json`);
}
const nameOf = (file) => path.basename(file, ".json");
const hashOf = (raw) => crypto.createHash("sha1").update(raw).digest("hex");
function remember(file, raw) {
  try {
    const mtime = fs.statSync(file).mtimeMs;
    known.set(file, { mtime, hash: hashOf(raw ?? fs.readFileSync(file)) });
  } catch {
    known.delete(file);
  }
}
const store = {
  get(key) {
    const file = fileFor(key);
    try {
      const raw = fs.readFileSync(file, "utf8");
      // Leu uma versão diferente da que a tela tem (chegou do outro PC)? A tela precisa recarregar.
      const prev = known.get(file);
      remember(file, raw);
      if (prev && prev.hash !== known.get(file)?.hash) pending.add(nameOf(file));
      // Mesmo formato da versão web: { saved_at, data }. Arquivos antigos (só os dados) também valem.
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.saved_at === "string" && "data" in parsed) {
        return parsed.data === null ? null : JSON.stringify(parsed.data);
      }
      return raw;
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  },
  set(key, value) {
    if (typeof value !== "string") throw new Error("Valor inválido.");
    const data = JSON.parse(value); // nunca grava JSON quebrado
    const file = fileFor(key);
    const tmp = `${file}.${process.pid}.tmp`;
    const raw = JSON.stringify({ saved_at: new Date().toISOString(), data }, null, 1);
    fs.writeFileSync(tmp, raw);
    fs.renameSync(tmp, file); // troca atômica: um arquivo nunca fica pela metade
    remember(file, raw);
    return null;
  },
  remove(key) {
    const file = fileFor(key);
    fs.rmSync(file, { force: true });
    known.delete(file);
    return null;
  },
  keys() {
    return listDataFiles(getDataDir()).map((f) => PREFIX + FILE_RE.exec(f)[1]);
  },
};
function listDataFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => FILE_RE.test(f));
  } catch {
    return [];
  }
}
/**
 * Quais coleções mudaram fora do app (outro PC, via Drive) desde a última olhada?
 * Compara o conteúdo, não só a data: o Drive às vezes mexe na data sem mudar nada.
 */
function collectChanges() {
  const dir = getDataDir();
  const files = new Set(listDataFiles(dir).map((f) => path.join(dir, f)));
  const changed = new Set(pending);
  pending.clear();
  for (const f of files) {
    let mtime;
    try {
      mtime = fs.statSync(f).mtimeMs;
    } catch {
      continue;
    }
    const k = known.get(f);
    if (k && k.mtime === mtime) continue;
    const raw = fs.readFileSync(f);
    const hash = hashOf(raw);
    if (!k || k.hash !== hash) changed.add(nameOf(f));
    known.set(f, { mtime, hash });
  }
  for (const f of [...known.keys()]) {
    if (!files.has(f)) {
      known.delete(f);
      changed.add(nameOf(f));
    }
  }
  return [...changed];
}

function handleSync(channel, fn) {
  ipcMain.on(channel, (event, ...args) => {
    try {
      event.returnValue = { ok: true, value: fn(...args) };
    } catch (e) {
      event.returnValue = { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });
}
handleSync("store:get", (k) => store.get(k));
handleSync("store:set", (k, v) => store.set(k, v));
handleSync("store:remove", (k) => store.remove(k));
handleSync("store:keys", () => store.keys());
handleSync("dir:get", () => getDataDir());
handleSync("app:version", () => app.getVersion());

ipcMain.handle("dir:open", () => shell.openPath(getDataDir()));
registerPluggy();
ipcMain.handle("dir:choose", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: "Escolha a pasta de dados do My Space",
    defaultPath: getDataDir(),
    properties: ["openDirectory", "createDirectory"],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const next = res.filePaths[0];
  const current = getDataDir();
  if (path.resolve(next) === path.resolve(current)) return null;

  if (listDataFiles(next).length > 0) {
    const r = await dialog.showMessageBox(win, {
      type: "question",
      buttons: ["Usar os dados desta pasta", "Cancelar"],
      defaultId: 0,
      cancelId: 1,
      message: "Esta pasta já tem dados do My Space.",
      detail: "O app vai passar a mostrar os dados dela. Os dados da pasta atual continuam guardados onde estão.",
    });
    if (r.response !== 0) return null;
  } else {
    const r = await dialog.showMessageBox(win, {
      type: "question",
      buttons: ["Copiar meus dados", "Começar vazio", "Cancelar"],
      defaultId: 0,
      cancelId: 2,
      message: "Levar seus dados atuais para a nova pasta?",
      detail: "Os arquivos da pasta atual são copiados, não apagados.",
    });
    if (r.response === 2) return null;
    if (r.response === 0) {
      for (const f of listDataFiles(current)) fs.copyFileSync(path.join(current, f), path.join(next, f));
    }
  }
  writeConfig({ ...readConfig(), dataDir: next });
  dataDir = null;
  known.clear();
  getDataDir();
  return next;
});

// ---------- arquivos do app ----------
function resolveAppFile(url) {
  let rel = decodeURIComponent(new URL(url).pathname);
  const target = path.normalize(path.join(APP_DIR, rel));
  if (!target.startsWith(APP_DIR)) return null; // nada fora da pasta do app
  try {
    if (fs.statSync(target).isDirectory()) return path.join(target, "index.html");
    return target;
  } catch {
    const html = path.join(target, "index.html");
    return fs.existsSync(html) ? html : null;
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    title: "My Space",
    backgroundColor: "#0d0526",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  win.once("ready-to-show", () => win.show());

  // Links externos abrem no navegador; a janela só navega dentro do app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("app://")) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    }
  });

  // O Drive trouxe mudanças do outro PC? Avisa a tela, que recarrega só essas coleções.
  // Confere a cada poucos segundos e sempre que a janela volta a ficar em primeiro plano.
  const check = () => {
    if (win.isDestroyed()) return;
    try {
      const names = collectChanges();
      if (names.length) win.webContents.send("data:changed", names);
    } catch {
      /* pasta indisponível: o próximo salvamento mostra o erro */
    }
  };
  try {
    collectChanges(); // ponto de partida: o que já está na pasta ao abrir não é "mudança"
  } catch {
    /* pasta indisponível */
  }
  win.on("focus", check);
  const timer = setInterval(check, 4000);
  win.on("closed", () => clearInterval(timer));

  void win.loadURL("app://myspace/");
  return win;
}

app.on("second-instance", () => {
  const [win] = BrowserWindow.getAllWindows();
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

/** Espera o Google Drive montar a pasta; se não aparecer, pergunta o que fazer. */
async function waitForDataDir() {
  for (let i = 0; i < 30 && !dataDirReady(); i++) await new Promise((r) => setTimeout(r, 1000));
  while (!dataDirReady()) {
    const r = await dialog.showMessageBox({
      type: "warning",
      buttons: ["Tentar de novo", "Escolher outra pasta", "Sair"],
      defaultId: 0,
      cancelId: 2,
      message: "A pasta de dados do My Space não está disponível.",
      detail: `${readConfig().dataDir}\n\nSe ela fica no Google Drive, confira se o Google Drive está aberto.`,
    });
    if (r.response === 2) {
      app.quit();
      return false;
    }
    if (r.response === 1) {
      const pick = await dialog.showOpenDialog({ title: "Escolha a pasta de dados do My Space", properties: ["openDirectory", "createDirectory"] });
      if (!pick.canceled && pick.filePaths[0]) writeConfig({ ...readConfig(), dataDir: pick.filePaths[0] });
    }
  }
  return true;
}

// Datas, campos de data e números sempre no formato brasileiro, qualquer que seja o idioma do Windows.
app.commandLine.appendSwitch("lang", "pt-BR");

app.whenReady().then(async () => {
  if (!(await waitForDataDir())) return;
  protocol.handle("app", (req) => {
    const file = resolveAppFile(req.url);
    if (!file) {
      const notFound = path.join(APP_DIR, "404.html");
      return net.fetch(pathToFileURL(notFound).toString()).then(
        (r) => new Response(r.body, { status: 404, headers: { "content-type": "text/html" } }),
      );
    }
    return net.fetch(pathToFileURL(file).toString());
  });
  createWindow();
});

app.on("window-all-closed", () => app.quit());
