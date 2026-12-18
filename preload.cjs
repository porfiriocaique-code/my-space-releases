// Ponte mínima e explícita entre a tela e o processo principal.
// A tela não tem acesso a Node: só a estas funções.
const { contextBridge, ipcRenderer } = require("electron");

function call(channel, ...args) {
  const res = ipcRenderer.sendSync(channel, ...args);
  if (!res || !res.ok) throw new Error(res?.error || "Falha ao acessar a pasta de dados.");
  return res.value;
}

async function invoke(channel, ...args) {
  const res = await ipcRenderer.invoke(channel, ...args);
  if (!res || !res.ok) throw new Error(res?.error || "Falha na conexão com o banco.");
  return res.value;
}

contextBridge.exposeInMainWorld("myspaceDesktop", {
  getItem: (key) => call("store:get", key),
  setItem: (key, value) => call("store:set", key, value),
  removeItem: (key) => call("store:remove", key),
  keys: () => call("store:keys"),
  dataDir: () => call("dir:get"),
  version: () => call("app:version"),
  chooseDataDir: () => ipcRenderer.invoke("dir:choose"),
  openDataDir: () => ipcRenderer.invoke("dir:open"),
  // Avisa quando arquivos da pasta mudam fora do app (outro PC, via Google Drive).
  onDataChanged: (fn) => {
    const handler = (_event, names) => fn(Array.isArray(names) ? names.filter((n) => typeof n === "string") : []);
    ipcRenderer.on("data:changed", handler);
    return () => ipcRenderer.removeListener("data:changed", handler);
  },
  pluggy: {
    status: () => invoke("pluggy:status"),
    save: (input) => invoke("pluggy:save", input),
    test: () => invoke("pluggy:test"),
    sync: (opts) => invoke("pluggy:sync", opts),
    clear: () => invoke("pluggy:clear"),
  },
});
