// Confere se a fechadura está pronta para abrir — SEM abrir a porta.
// Uso: npm run lock:check
// Sobe o módulo como o servidor sobe e espera até 15s pelo bilhete e pela LAN.
import * as fechadura from '../fechadura.js';

const t0 = Date.now();
const started = fechadura.start();
const mark = (ok, s) => console.log(`${ok ? '\x1b[32m✅' : '\x1b[31m❌'} ${s}\x1b[0m`);

let st = fechadura.status();
while (Date.now() - t0 < 15000 && !(st.ready && st.lan.connected) && st.cloud.ok !== false) {
  await new Promise((r) => setTimeout(r, 200));
  st = fechadura.status();
}

console.log('\n── Fechadura: diagnóstico ──\n');
mark(started.cloud, started.cloud ? 'Config + credenciais da nuvem' : 'Sem lockId ou credenciais da Tuya');
mark(st.ready, st.ready ? `Bilhete pronto em ${Date.now() - t0}ms` : `Bilhete: ${st.cloud.error || 'não chegou em 15s'}`);
mark(st.lan.connected, st.lan.connected
  ? `Gateway na LAN${st.battery != null ? ` · bateria ${st.battery}%` : ''}`
  : `Gateway fora da LAN: ${st.lan.error || 'sem resposta'}`);
process.exit(st.ready ? 0 : 1);
