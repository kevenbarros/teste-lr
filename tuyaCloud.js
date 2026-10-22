// ────────────────────────────────────────────────────────────────────────────
//  tuyaCloud — cliente da OpenAPI da Tuya (nuvem) + fechadura CTL20H.
//
//  POR QUE NUVEM E NÃO LOCAL (tuyapi):
//  A CTL20H é uma fechadura BLUETOOTH. Ela não fala na LAN: quem está no
//  Wi-Fi é o "Wireless Bluetooth gateway" (CDT02), e a fechadura entra como
//  SUB-DEVICE dele. O DP de abrir (dp 61, remote_no_dp_key — "abertura remota
//  sem senha, COM CHAVE") é um raw que só aceita um payload assinado com uma
//  chave temporária emitida pela nuvem (o dp 73 é quem configura essa chave).
//  Ou seja: não dá para abrir mandando um DP solto por tuyapi — o caminho
//  suportado é password-ticket + open-door na OpenAPI.
//
//  Assinatura (HMAC-SHA256, hex MAIÚSCULO):
//    token:  client_id + t + stringToSign
//    normal: client_id + access_token + t + stringToSign
//    stringToSign = METHOD \n sha256(body) \n <headers> \n path?querystring
//
//  API:
//    configured()        → há credenciais + lockId?
//    status()            → { configured, online, gateway, battery, alarm, ... }
//    unlock()            → abre a porta (ticket + open-door)
//    setFunction(c, v)   → escreve um DP simples (automatic_lock, beep_volume)
//
//  Config em tuya-cloud.json (gitignored):
//    { accessId, accessSecret, region, lockId, lockName, gatewayId, gatewayName }
//  Fallbacks de credencial, nesta ordem:
//    tuya-cloud.json → env TUYA_ACCESS_ID/TUYA_ACCESS_SECRET/TUYA_REGION
//                    → ~/.config/configstore/@tuyapi/cli.json (o do @tuyapi/cli)
// ────────────────────────────────────────────────────────────────────────────
import crypto from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cfgPath = join(__dirname, 'tuya-cloud.json');
const cliCfgPath = join(homedir(), '.config', 'configstore', '@tuyapi', 'cli.json');

const DEFAULTS = {
  accessId: '',
  accessSecret: '',
  region: 'us',                // us | eu | cn | in
  lockId: '',
  lockName: 'Fechadura',
  gatewayId: '',
  gatewayName: 'Gateway Bluetooth',
  // Endereçamento LOCAL do par gateway+fechadura (local key do gateway e cid
  // da fechadura como sub-device). Serve para ler estado e mexer nos DPs
  // simples pela LAN, sem gastar cota da OpenAPI.
  // NÃO serve para destrancar: ver o bloco sobre o dp 61 no topo do arquivo.
  gatewayKey: '',
  gatewayIp: '',
  gatewayVersion: '3.4',
  lockCid: '',
};

// cfg = o que vale em execução (já com os fallbacks aplicados).
// persisted = só o que realmente mora no tuya-cloud.json. Os dois são
// separados de propósito: sem isso, salvar o NOME da fechadura gravaria de
// tabela o accessSecret que veio do configstore, duplicando o segredo num
// segundo arquivo sem ninguém pedir.
const persisted = fileConfig();
let cfg = load();

function fileConfig() {
  if (!existsSync(cfgPath)) return {};
  try {
    return JSON.parse(readFileSync(cfgPath, 'utf-8'));
  } catch (err) {
    console.error('[fechadura] tuya-cloud.json inválido:', err.message);
    return {};
  }
}

function load() {
  const out = { ...DEFAULTS, ...persisted };
  // Env preenche o que o arquivo deixou vazio (não sobrescreve o arquivo).
  out.accessId = out.accessId || process.env.TUYA_ACCESS_ID || '';
  out.accessSecret = out.accessSecret || process.env.TUYA_ACCESS_SECRET || '';
  out.region = out.region || process.env.TUYA_REGION || 'us';
  // Último fallback: as credenciais que o `npx @tuyapi/cli wizard` já salvou.
  if (!out.accessId || !out.accessSecret) {
    try {
      const cli = JSON.parse(readFileSync(cliCfgPath, 'utf-8'));
      out.accessId = out.accessId || cli.apiKey || '';
      out.accessSecret = out.accessSecret || cli.apiSecret || '';
      out.region = out.region || cli.apiRegion || 'us';
    } catch { /* sem configstore — segue sem credencial */ }
  }
  return out;
}

const host = () => `https://openapi.tuya${cfg.region || 'us'}.com`;
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const hmac = (s) =>
  crypto.createHmac('sha256', cfg.accessSecret).update(s, 'utf8').digest('hex').toUpperCase();

// access_token em memória; a Tuya devolve expire_time em SEGUNDOS.
let token = { value: null, expiresAt: 0 };

// Traduz os códigos da Tuya que o usuário precisa entender sem abrir o console.
function friendlyError(code, msg) {
  if (code === 28841101 || code === 28841106) {
    return 'A API de fechaduras não está habilitada neste projeto da Tuya. ' +
      'Em iot.tuya.com → Cloud → seu projeto → Service API → "Go to Authorize", ' +
      'assine "Smart Lock Open Service" (gratuito) e tente de novo.';
  }
  if (code === 2001) return 'Dispositivo offline — ligue o gateway Bluetooth e espere ele conectar.';
  if (code === 2327) return 'Bilhete de abertura recusado pela Tuya (expirou ou já foi usado) — tente de novo.';
  if (code === 1108) return 'Endpoint de fechadura inválido nesta conta — ver docs/FECHADURA.md.';
  if (code === 1106) return 'Sem permissão: confirme que este projeto da Tuya é dono do dispositivo.';
  if (code === 1010 || code === 1011) return 'Token da Tuya inválido — credenciais erradas em tuya-cloud.json.';
  return msg || `erro ${code} da Tuya`;
}

async function request(method, path, body, { auth = true } = {}) {
  if (!cfg.accessId || !cfg.accessSecret) {
    throw new Error('Credenciais da Tuya ausentes (tuya-cloud.json / TUYA_ACCESS_ID).');
  }
  const t = Date.now().toString();
  const bodyStr = body ? JSON.stringify(body) : '';
  const access = auth ? await accessToken() : '';
  const stringToSign = `${method}\n${sha256(bodyStr)}\n\n${path}`;
  const headers = {
    client_id: cfg.accessId,
    sign: hmac(cfg.accessId + access + t + stringToSign),
    t,
    sign_method: 'HMAC-SHA256',
    'Content-Type': 'application/json',
  };
  if (access) headers.access_token = access;

  const res = await fetch(host() + path, { method, headers, body: bodyStr || undefined });
  const data = await res.json().catch(() => ({}));
  if (!data.success) {
    const err = new Error(friendlyError(data.code, data.msg));
    err.tuyaCode = data.code;
    throw err;
  }
  return data.result;
}

async function accessToken() {
  if (token.value && Date.now() < token.expiresAt) return token.value;
  const r = await request('GET', '/v1.0/token?grant_type=1', null, { auth: false });
  token = {
    value: r.access_token,
    // 60s de folga para não usar um token que expira no meio da chamada.
    expiresAt: Date.now() + Math.max(0, (r.expire_time || 7200) - 60) * 1000,
  };
  return token.value;
}

export function configured() {
  return !!(cfg.accessId && cfg.accessSecret && cfg.lockId);
}

// Sem segredos: isso vai para o navegador. accessSecret e gatewayKey viram
// apenas "tenho ou não tenho".
export function config() {
  return {
    region: cfg.region,
    lockId: cfg.lockId,
    lockName: cfg.lockName,
    gatewayId: cfg.gatewayId,
    gatewayName: cfg.gatewayName,
    lockCid: cfg.lockCid,
    hasCredentials: !!(cfg.accessId && cfg.accessSecret),
    hasLocalGateway: !!(cfg.gatewayKey && cfg.lockCid),
  };
}

export function setConfig(patch = {}) {
  const keys = ['accessId', 'accessSecret', 'region', 'lockId', 'lockName',
    'gatewayId', 'gatewayName', 'gatewayKey', 'gatewayIp', 'gatewayVersion', 'lockCid'];
  for (const k of keys) {
    if (typeof patch[k] !== 'string' || !patch[k].trim()) continue;
    cfg[k] = patch[k].trim();
    persisted[k] = patch[k].trim();
  }
  writeFileSync(cfgPath, JSON.stringify(persisted, null, 2) + '\n');
  token = { value: null, expiresAt: 0 };   // a credencial pode ter mudado
  return config();
}

const pick = (status, code) => status?.find((s) => s.code === code)?.value;

// Estado da fechadura + do gateway. O gateway importa porque a fechadura é
// Bluetooth: gateway offline = fechadura inalcançável, não importa o resto.
export async function status() {
  if (!configured()) return { configured: false, ...config() };

  const lock = await request('GET', `/v1.0/devices/${cfg.lockId}`);
  let gateway = null;
  if (cfg.gatewayId) {
    try {
      const g = await request('GET', `/v1.0/devices/${cfg.gatewayId}`);
      gateway = { id: g.id, name: g.name || cfg.gatewayName, online: !!g.online };
    } catch (err) {
      gateway = { id: cfg.gatewayId, name: cfg.gatewayName, online: false, error: err.message };
    }
  }

  return {
    configured: true,
    id: lock.id,
    name: lock.name || cfg.lockName,
    online: !!lock.online,
    battery: pick(lock.status, 'residual_electricity') ?? null,
    alarm: pick(lock.status, 'alarm_lock') ?? null,
    autoLock: pick(lock.status, 'automatic_lock') ?? null,
    beepVolume: pick(lock.status, 'beep_volume') ?? null,
    // contadores de abertura — servem de "última atividade" sem a API de logs
    unlockBle: pick(lock.status, 'unlock_ble') ?? null,
    unlockRemote: pick(lock.status, 'unlock_phone_remote') ?? null,
    gateway,
  };
}

// Abre a porta. Dois passos obrigatórios da Tuya:
//   1. password-ticket → bilhete temporário { ticket_id, ticket_key, expire_time }
//   2. password-free/open-door → usa o bilhete para mandar o dp 61 assinado
//
// ⚠️ O endpoint é "open-door", NÃO "door-operate" (esse devolve 1108 "uri path
// invalid"). E ele NÃO aceita um flag open:true/false — só abre.
//
// NÃO EXISTE endpoint de trancar: close-door, lock-door e door-operate todos
// devolvem 1108 nesta conta. Quem tranca é a própria fechadura, pelo dp 33
// (automatic_lock), que o card expõe como "Trancar sozinha depois de abrir".
export async function unlock() {
  if (!configured()) throw new Error('Fechadura não configurada (tuya-cloud.json).');

  const ticket = await withVersionFallback((v) =>
    request('POST', `/${v}/devices/${cfg.lockId}/door-lock/password-ticket`));

  const result = await withVersionFallback((v) =>
    request('POST', `/${v}/devices/${cfg.lockId}/door-lock/password-free/open-door`, {
      ticket_id: ticket.ticket_id,
    }));

  return { ok: result === true || result?.result === true };
}

// Diagnóstico — responde "a abertura vai funcionar?" SEM abrir a porta.
// Pede só o password-ticket, que é o passo que esbarra na assinatura da API
// de fechaduras: emitir um bilhete não mexe na fechadura (ele é um token
// temporário; sem o open-door depois, nada acontece).
export async function diagnose() {
  const out = { credentials: false, token: false, lockApi: false, lock: null, errors: {} };
  if (!cfg.accessId || !cfg.accessSecret) {
    out.errors.credentials = 'Sem accessId/accessSecret (tuya-cloud.json, env ou configstore).';
    return out;
  }
  out.credentials = true;

  try {
    await accessToken();
    out.token = true;
  } catch (err) {
    out.errors.token = err.message;
    return out;
  }

  if (!cfg.lockId) {
    out.errors.lock = 'Sem lockId em tuya-cloud.json.';
    return out;
  }

  try {
    out.lock = await status();
  } catch (err) {
    out.errors.lock = err.message;
  }

  try {
    const t = await withVersionFallback((v) =>
      request('POST', `/${v}/devices/${cfg.lockId}/door-lock/password-ticket`));
    out.lockApi = !!t?.ticket_id;
  } catch (err) {
    out.errors.lockApi = err.message;
    out.lockApiCode = err.tuyaCode;
  }

  return out;
}

// 1108 = "uri path invalid": a conta serve esse endpoint noutra versão.
async function withVersionFallback(fn) {
  try {
    return await fn('v1.0');
  } catch (err) {
    if (err.tuyaCode !== 1108) throw err;
    return fn('v1.1');
  }
}

// DPs simples (automatic_lock, beep_volume) passam pelo controle genérico de
// dispositivos, que NÃO depende da assinatura da API de fechaduras.
export async function setFunction(code, value) {
  if (!configured()) throw new Error('Fechadura não configurada (tuya-cloud.json).');
  const allowed = ['automatic_lock', 'beep_volume'];
  if (!allowed.includes(code)) throw new Error(`DP "${code}" não é editável por aqui.`);
  await request('POST', `/v1.0/devices/${cfg.lockId}/commands`, {
    commands: [{ code, value }],
  });
  return { ok: true, code, value };
}
