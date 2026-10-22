const json = (r) => r.json().then((data) => {
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
});

const post = (path, body) =>
  fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  }).then(json);

// Fechadura CTL20H — só existe caminho pela nuvem (ela é Bluetooth e fala
// pelo gateway). Ver tuyaCloud.js para o porquê.
export const lockApi = {
  status: () => fetch('/api/lock/status').then(json),
  config: () => fetch('/api/lock/config').then(json),
  saveConfig: (patch) => post('/api/lock/config', patch),
  unlock: () => post('/api/lock/unlock'),
  // Sem "trancar": a Tuya não expõe esse comando para esta fechadura — quem
  // tranca é o automatic_lock (setFunction).
  setFunction: (code, value) => post('/api/lock/function', { code, value }),
};
