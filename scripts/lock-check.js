// Checa se a fechadura CTL20H está pronta para abrir — SEM abrir a porta.
// Uso: npm run lock:check
//
// Testa, em ordem, as 4 coisas que podem estar faltando:
//   credenciais → token da Tuya → gateway/fechadura online → API de fechaduras
// O último passo pede um "password-ticket", que é só um bilhete temporário:
// sem o open-door depois dele, a fechadura não se move.
import * as lock from '../tuyaCloud.js';

const ok = (s) => `\x1b[32m✅ ${s}\x1b[0m`;
const bad = (s) => `\x1b[31m❌ ${s}\x1b[0m`;
const warn = (s) => `\x1b[33m⚠️  ${s}\x1b[0m`;

const d = await lock.diagnose();

console.log('\n── Fechadura CTL20H: diagnóstico ──\n');

console.log(d.credentials
  ? ok('Credenciais da Tuya encontradas')
  : bad(`Credenciais: ${d.errors.credentials}`));
if (!d.credentials) process.exit(1);

console.log(d.token ? ok('Token da Tuya obtido') : bad(`Token: ${d.errors.token}`));
if (!d.token) process.exit(1);

if (d.errors.lock) {
  console.log(bad(`Fechadura: ${d.errors.lock}`));
} else if (d.lock) {
  const gw = d.lock.gateway;
  console.log(gw?.online
    ? ok(`Gateway "${gw.name}" online`)
    : warn(`Gateway "${gw?.name || '?'}" OFFLINE — ligue o gateway Bluetooth`));
  console.log(d.lock.online
    ? ok(`Fechadura "${d.lock.name}" alcançável — bateria ${d.lock.battery}%`)
    : warn(`Fechadura "${d.lock.name}" fora de alcance — bateria ${d.lock.battery}%`));
}

console.log(d.lockApi
  ? ok('API de fechaduras assinada (password-ticket emitido)')
  : bad(`API de fechaduras: ${d.errors.lockApi}`));

const pronto = d.lockApi && d.lock?.online && d.lock?.gateway?.online;
console.log('\n' + (pronto
  ? ok('TUDO PRONTO — o botão "Abrir porta" no Porão deve funcionar.')
  : warn('Ainda falta resolver os itens acima. Detalhes: docs/FECHADURA.md')) + '\n');

process.exit(pronto ? 0 : 1);
