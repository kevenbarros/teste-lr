// ────────────────────────────────────────────────────────────────────────────
//  fechadura — CTL20H SmartLock (Bluetooth, pendurada no gateway CDT02).
//
//  Dois canais, cada um usado só no que faz melhor:
//
//    LAN   gateway (tuyapi 3.4) + cid da fechadura → estado em tempo real
//          (bateria, trava automática) e o AVISO de que a fechadura reagiu.
//          Sem cota e sem internet: ~50ms para conectar.
//
//    NUVEM OpenAPI da Tuya → o comando de abrir. O dp de abrir (61) só aceita
//          payload assinado com chave que a nuvem emite, então abrir passa
//          por password-ticket + open-door.
//
//  Por que abre rápido: TUDO o que dá para pagar antes é pago antes.
//    - conexão HTTPS sempre aberta (GET / sem assinatura a cada 25s, não
//      gasta cota): poupa ~500ms de TCP+TLS
//    - token renovado sozinho antes de vencer
//    - bilhete SEMPRE na mão: pedido na subida, renovado antes de vencer e
//      logo depois de cada abertura (é de uso único)
//  No clique sobra uma ida e volta só: open-door (~240ms).
//
//  Config em fechadura.json (gitignored; modelo em fechadura.example.json).
//  Credenciais da nuvem: fechadura.json → env TUYA_ACCESS_ID/SECRET
//                        → ~/.config/configstore/@tuyapi/cli.json
// ────────────────────────────────────────────────────────────────────────────
import crypto from 'node:crypto';
import https from 'node:https';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import TuyAPI from 'tuyapi';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cfgPath = join(__dirname, 'fechadura.json');
const cliCfgPath = join(homedir(), '.config', 'configstore', '@tuyapi', 'cli.json');

// DPs que a fechadura reporta pela LAN (conferidos em 2026-10-28).
const DP = { battery: '8', beep: '31', autoLock: '33' };

const cfg = loadConfig();

function loadConfig() {
  let file = {};
  if (existsSync(cfgPath)) {
    try {
      file = JSON.parse(readFileSync(cfgPath, 'utf-8'));
    } catch (err) {
      console.error('[fechadura] fechadura.json inválido:', err.message);
    }
  }
  let cli = {};
  try { cli = JSON.parse(readFileSync(cliCfgPath, 'utf-8')); } catch { /* sem configstore */ }
  return {
    name: file.name || 'Fechadura',
    lockId: file.lockId || '',
    lockCid: file.lockCid || '',
    gatewayId: file.gatewayId || '',
    gatewayKey: file.gatewayKey || '',
    gatewayIp: file.gatewayIp || '',
    gatewayVersion: file.gatewayVersion || '3.4',
    accessId: file.accessId || process.env.TUYA_ACCESS_ID || cli.apiKey || '',
    accessSecret: file.accessSecret || process.env.TUYA_ACCESS_SECRET || cli.apiSecret || '',
    region: file.region || process.env.TUYA_REGION || cli.apiRegion || 'us',
  };
}

const cloudReady = () => !!(cfg.accessId && cfg.accessSecret && cfg.lockId);
const lanReady = () => !!(cfg.gatewayId && cfg.gatewayKey && cfg.lockCid);

// ═══ NUVEM ═══════════════════════════════════════════════════════════════════

const host = () => `openapi.tuya${cfg.region}.com`;
const agent = new https.Agent({ keepAlive: true, maxSockets: 2 });

function httpsJson(method, path, headers = {}, body = '') {
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: host(), path, method, headers, agent }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(raw || '{}')); } catch { resolve({ status: res.statusCode }); }
      });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('a Tuya não respondeu em 10s')));
    if (body) req.write(body);
    req.end();
  });
}

const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const sign = (s) =>
  crypto.createHmac('sha256', cfg.accessSecret).update(s, 'utf8').digest('hex').toUpperCase();

const ERRORS = {
  2001: 'Gateway offline — ligue o gateway Bluetooth.',
  2327: 'Bilhete recusado pela Tuya (vencido ou já usado).',
  1010: 'Token da Tuya inválido — confira accessId/accessSecret.',
  1011: 'Token da Tuya inválido — confira accessId/accessSecret.',
  28841101: 'Smart Lock Open Service não assinado (ou o trial venceu) em iot.tuya.com.',
  28841106: 'Smart Lock Open Service não assinado (ou o trial venceu) em iot.tuya.com.',
};

async function api(method, path, body, { auth = true } = {}) {
  const t = Date.now().toString();
  const bodyStr = body ? JSON.stringify(body) : '';
  const access = auth ? await accessToken() : '';
  const headers = {
    client_id: cfg.accessId,
    sign: sign(cfg.accessId + access + t + `${method}\n${sha256(bodyStr)}\n\n${path}`),
    t,
    sign_method: 'HMAC-SHA256',
    'Content-Type': 'application/json',
  };
  if (access) headers.access_token = access;
  if (bodyStr) headers['Content-Length'] = Buffer.byteLength(bodyStr);

  const data = await httpsJson(method, path, headers, bodyStr);
  if (!data.success) {
    const err = new Error(ERRORS[data.code] || data.msg || `erro ${data.code} da Tuya`);
    err.code = data.code;
    throw err;
  }
  return data.result;
}

// A Tuya devolve o MESMO token (e o mesmo bilhete) enquanto ele vale, com
// expire_time = segundos que SOBRAM. Para trocar antes de vencer, só pelo
// refresh_token.
let token = { value: null, refresh: null, expiresAt: 0 };
let tokenPending = null;

function accessToken({ renew = false } = {}) {
  if (!renew && token.value && Date.now() < token.expiresAt) return token.value;
  const path = renew && token.refresh ? `/v1.0/token/${token.refresh}` : '/v1.0/token?grant_type=1';
  // Uma renovação por vez: o bilhete e o clique podem pedir juntos.
  tokenPending ??= api('GET', path, null, { auth: false })
    .then((r) => {
      token = {
        value: r.access_token,
        refresh: r.refresh_token,
        expiresAt: Date.now() + ((r.expire_time || 7200) - 60) * 1000,
      };
      return token.value;
    })
    .finally(() => { tokenPending = null; });
  return tokenPending;
}

// Bilhete de abertura: uso único, ~360s. Folga de 5s: o open-door leva ~240ms.
let ticket = { id: null, expiresAt: 0, realExpiresAt: 0 };
let ticketPending = null;
const ticketReady = () => !!ticket.id && Date.now() < ticket.expiresAt;
const dropTicket = () => { ticket = { id: null, expiresAt: 0, realExpiresAt: ticket.realExpiresAt }; };

function fetchTicket() {
  ticketPending ??= api('POST', `/v1.0/devices/${cfg.lockId}/door-lock/password-ticket`)
    .then((r) => {
      const real = Date.now() + (r.expire_time || 360) * 1000;
      ticket = { id: r.ticket_id, expiresAt: real - 5000, realExpiresAt: real };
      return ticket.id;
    })
    .finally(() => { ticketPending = null; });
  return ticketPending;
}

const cloud = { ok: null, error: null };
let warmTimer = null;

// Deixa token + bilhete prontos e se reagenda. Pedir bilhete não mexe na porta.
async function keepWarm() {
  clearTimeout(warmTimer);
  let wait = 15000;   // em falha, tenta de novo em 15s
  try {
    if (!token.value) await accessToken();
    else if (token.expiresAt - Date.now() < 5 * 60000) await accessToken({ renew: true });
    if (!ticketReady()) await fetchTicket();
    cloud.ok = true;
    cloud.error = null;
    // Próximo acordar: token a 5min do fim, ou o bilhete vencer DE VERDADE
    // (antes disso a Tuya só devolveria o mesmo, quase sem prazo).
    const next = Math.min(
      token.expiresAt - 5 * 60000,
      ticketReady() ? ticket.realExpiresAt + 500 : Date.now() + 3000,
    );
    wait = Math.max(2000, next - Date.now());
  } catch (err) {
    cloud.ok = false;
    cloud.error = err.message;
    console.error('[fechadura] não deu para deixar o bilhete pronto:', err.message);
  }
  warmTimer = setTimeout(keepWarm, wait);
  warmTimer.unref?.();
}

// GET / não é assinado nem conta na cota, mas mantém o TLS aberto: sem ele a
// primeira chamada depois de um tempo parada paga ~500ms de handshake.
function keepSocket() {
  const ping = () => httpsJson('GET', '/').catch(() => {});
  ping();
  setInterval(ping, 25000).unref?.();
}

const openDoor = (id) =>
  api('POST', `/v1.0/devices/${cfg.lockId}/door-lock/password-free/open-door`, { ticket_id: id });

// ═══ LAN ═════════════════════════════════════════════════════════════════════

const lan = { connected: false, dps: {}, lastEventAt: null, error: null };
let device = null;
// Aberturas esperando a fechadura reagir na LAN, para medir o tempo real.
const waiting = [];

function connectLan() {
  device = new TuyAPI({
    id: cfg.gatewayId,
    key: cfg.gatewayKey,
    ip: cfg.gatewayIp || undefined,
    version: cfg.gatewayVersion,
    issueGetOnConnect: false,
  });

  device.on('connected', () => {
    lan.connected = true;
    lan.error = null;
    device.get({ schema: true, cid: cfg.lockCid }).catch(() => {});
  });
  device.on('disconnected', () => {
    lan.connected = false;
    setTimeout(reconnect, 3000);
  });
  device.on('error', (err) => { lan.error = err?.message || String(err); });

  const onDps = (msg) => {
    if (!msg || msg.cid !== cfg.lockCid || !msg.dps) return;
    const now = Date.now();
    lan.dps = { ...lan.dps, ...msg.dps };
    lan.lastEventAt = now;
    // Qualquer coisa que a fechadura mande depois do open-door conta como
    // "reagiu": ela não tem DP de estado da trava para conferir mais que isso.
    for (const w of waiting.splice(0)) w(now, msg.dps);
    if ('61' in msg.dps) console.log('[fechadura] dp 61 na LAN:', JSON.stringify(msg.dps['61']));
  };
  device.on('data', onDps);
  device.on('dp-refresh', onDps);

  reconnect();
}

let reconnecting = false;
async function reconnect() {
  if (reconnecting || lan.connected) return;
  reconnecting = true;
  try {
    if (!cfg.gatewayIp) await device.find({ timeout: 10 });
    await device.connect();
  } catch (err) {
    lan.error = err.message;
    // IP fixo pode ter mudado no DHCP: na próxima, procura pela LAN.
    if (cfg.gatewayIp) {
      console.warn(`[fechadura] gateway não respondeu em ${cfg.gatewayIp}, vou procurar na rede`);
      cfg.gatewayIp = '';
      device.device.ip = undefined;
    }
    setTimeout(reconnect, 5000);
  } finally {
    reconnecting = false;
  }
}

// Espera a fechadura mandar qualquer DP pela LAN (até ms). Resolve com o
// instante em que reagiu, ou null.
function waitLockEvent(ms) {
  if (!lan.connected) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (at) => { clearTimeout(t); resolve(at); };
    const t = setTimeout(() => {
      const i = waiting.indexOf(done);
      if (i >= 0) waiting.splice(i, 1);
      resolve(null);
    }, ms);
    waiting.push(done);
  });
}

// ═══ API do módulo ═══════════════════════════════════════════════════════════

export function start() {
  if (cloudReady()) {
    keepSocket();
    keepWarm();
  }
  if (lanReady()) connectLan();
  return { cloud: cloudReady(), lan: lanReady() };
}

let last = null;   // última abertura, para a tela mostrar o resultado

export function status() {
  const battery = lan.dps[DP.battery];
  return {
    name: cfg.name,
    configured: cloudReady(),
    ready: ticketReady(),
    cloud: { ok: cloud.ok, error: cloud.error },
    lan: { connected: lan.connected, error: lan.connected ? null : lan.error },
    battery: typeof battery === 'number' ? battery : null,
    autoLock: typeof lan.dps[DP.autoLock] === 'boolean' ? lan.dps[DP.autoLock] : null,
    last,
  };
}

// Abre a porta. Responde assim que a nuvem aceita o comando; o tempo até a
// fechadura reagir chega depois em status().last.reactedMs.
export async function open() {
  if (!cloudReady()) throw new Error('Fechadura sem configuração (fechadura.json / credenciais da Tuya).');
  const t0 = Date.now();
  const hadTicket = ticketReady();
  // O listener entra ANTES do comando: a reação pode chegar junto da resposta.
  const reacted = waitLockEvent(20000);

  let id = hadTicket ? ticket.id : await fetchTicket();
  dropTicket();   // uso único
  try {
    await openDoor(id);
  } catch (err) {
    if (err.code !== 2327) throw err;
    id = await fetchTicket();
    dropTicket();
    await openDoor(id);
  }
  const sentMs = Date.now() - t0;
  void keepWarm();   // já deixa o próximo bilhete pronto

  last = { at: t0, sentMs, hadTicket, reactedMs: null };
  const mine = last;
  reacted.then((at) => {
    if (at) mine.reactedMs = at - t0;
    console.log(`[fechadura] aberta: nuvem ${sentMs}ms` +
      (at ? `, fechadura reagiu em ${at - t0}ms` : ', sem reação na LAN em 20s') +
      (hadTicket ? '' : ' (sem bilhete pronto)'));
  });

  return { ok: true, sentMs, hadTicket };
}
