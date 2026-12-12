// Lista TODOS os aparelhos da conta Tuya (nuvem), com local key e IP da LAN.
// Uso: npm run tuya:list            → tabela
//      npm run tuya:list -- --json  → JSON completo (tem as local keys!)
// Credenciais: env TUYA_ACCESS_ID/SECRET ou o configstore do @tuyapi/cli.
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

let cli = {};
try { cli = JSON.parse(readFileSync(join(homedir(), '.config', 'configstore', '@tuyapi', 'cli.json'), 'utf-8')); } catch { /* sem configstore */ }
const id = process.env.TUYA_ACCESS_ID || cli.apiKey;
const secret = process.env.TUYA_ACCESS_SECRET || cli.apiSecret;
const host = `https://openapi.tuya${process.env.TUYA_REGION || cli.apiRegion || 'us'}.com`;
// Qualquer aparelho conhecido serve para descobrir o uid da conta.
const anyDevice = cli.apiDeviceID || 'eb0123teegvywbfa';
if (!id || !secret) { console.error('Sem credenciais da Tuya (env ou configstore).'); process.exit(1); }

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
let token = '';
async function api(path) {
  const t = Date.now().toString();
  const sign = crypto.createHmac('sha256', secret)
    .update(id + token + t + `GET\n${sha256('')}\n\n${path}`).digest('hex').toUpperCase();
  const r = await fetch(host + path, {
    headers: { client_id: id, sign, t, sign_method: 'HMAC-SHA256', ...(token && { access_token: token }) },
  }).then((x) => x.json());
  if (!r.success) throw new Error(`${path}: ${r.code} ${r.msg}`);
  return r.result;
}

token = (await api('/v1.0/token?grant_type=1')).access_token;
const { uid } = await api(`/v1.0/devices/${anyDevice}`);
const devices = await api(`/v1.0/users/${uid}/devices`);

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(devices, null, 2));
} else {
  devices.sort((a, b) => b.create_time - a.create_time);   // mais novos primeiro
  console.table(devices.map((d) => ({
    nome: d.name,
    tipo: d.category,
    produto: d.product_name,
    id: d.id,
    online: d.online,
    ip: d.ip,
    'sub-device': d.sub ? 'sim' : '',
    criado: new Date(d.create_time * 1000).toLocaleDateString('pt-BR'),
  })));
}
