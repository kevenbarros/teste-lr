// ABRE A PORTA uma vez e mede cada trecho. Só rode com alguém perto da porta.
// Uso: npm run lock:medir
import * as fechadura from '../fechadura.js';

const t0 = Date.now();
fechadura.start();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let st = fechadura.status();
while (Date.now() - t0 < 30000 && !(st.ready && st.lan.connected)) {
  await sleep(200);
  st = fechadura.status();
}
console.log(`pronto em ${Date.now() - t0}ms · bilhete ${st.ready ? 'ok' : 'NÃO'} · LAN ${st.lan.connected ? 'ok' : 'NÃO'}`);
if (!st.ready) { console.log('sem bilhete:', st.cloud.error); process.exit(1); }

// Deixa a conexão assentar (keep-alive, primeira leitura da LAN).
await sleep(2000);

console.log('\nabrindo...');
const r = await fechadura.open();
console.log(`nuvem aceitou o comando em ${r.sentMs}ms (bilhete pronto: ${r.hadTicket})`);

const t1 = Date.now();
while (Date.now() - t1 < 21000 && fechadura.status().last?.reactedMs == null) await sleep(100);
const last = fechadura.status().last;
console.log(last?.reactedMs != null
  ? `fechadura reagiu na LAN em ${last.reactedMs}ms depois do clique`
  : 'fechadura não mandou nada pela LAN em 20s');
process.exit(0);
