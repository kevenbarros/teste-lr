// ────────────────────────────────────────────────────────────────────────────
//  soundPlayer — toca sons SOMENTE nas caixas configuradas (1..N ao mesmo tempo).
//
//  Reproduz qualquer arquivo de sounds/ (wav/mp3) direto nos endpoints WASAPI
//  dos dispositivos escolhidos, sem trocar o dispositivo padrão: o fone continua
//  tocando e as caixas não espelham o áudio do sistema — só o que este módulo manda.
//
//  Dois níveis de volume, independentes e multiplicativos:
//   - volume POR CAIXA  → volume do endpoint (MasterVolumeLevelScalar) no ps1
//   - volume POR SOM    → ganho do stream (AudioFileReader.Volume), -Gain no ps1
//  Volume que se ouve ≈ (volume da caixa) × (volume do som).
//
//  Dois CANAIS independentes, cada um com suas próprias caixas e sua própria
//  reprodução (os dois podem tocar ao mesmo tempo, em caixas diferentes):
//   - 'main'  → "Sons na caixa" da aba Porão (e o som do "Iniciar piscar")
//   - 'phone' → "Som no telefone" da aba Quarto
//  Os sons são exclusivos de um canal: telefone*.mp3 só aparecem no 'phone',
//  todo o resto só no 'main' (ver PHONE_RE).
//
//  API (channel omitido = 'main'):
//    listSounds(channel)                → nomes de arquivos do canal
//    listDevices()                      → Promise<string[]> saídas de áudio ativas
//    play({ file, loop, channel })      → toca nas caixas do canal, no volume do som
//    stop(channel)                      → para a reprodução do canal (não o alerta)
//    stopAlert()                        → para o som do "Iniciar piscar"
//    stopAll()                          → para tudo (todos os canais + alerta)
//    setVolume(v, deviceName?, channel) → volume da caixa AO VIVO (todas ou uma)
//    setSoundVolume(file, v)            → volume específico de um som (persiste)
//    setSoundName(file, label)          → apelido do som na tela (persiste; não renomeia o arquivo)
//    setOutputs([{name,volume}], chan)  → define as caixas do canal (persiste)
//    status(channel)                    → { playing, file, loop, outputs, soundVolumes, alertPlaying }
//    playAlert()                        → som do "Iniciar piscar" (alertSound), rastreável/parável
//
//  Config persistida em sound-config.json (gitignored):
//    { outputs:[{name,volume}], phoneOutputs:[{name,volume}],
//      soundVolumes:{ "arquivo": 0-100 }, soundNames:{ "arquivo": "apelido" }, alertSound }
//  Migra formato antigo { device, volume }. Fallbacks: env ALERT_DEVICE /
//  ALERT_VOLUME / ALERT_SOUND, depois "SoundCore 2" / 40 / trovao.mp3.
//  phoneOutputs ausente → começa igual às caixas do 'main'.
//
//  Implementação: cada reprodução é UM processo PowerShell (scripts/sound-ctl.ps1
//  + tools/NAudio.dll) que abre um WasapiOut por caixa. "Parar" = matar o processo.
// ────────────────────────────────────────────────────────────────────────────
import { spawn } from 'node:child_process';
import { dirname, join, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DLL = join(__dirname, 'tools', 'NAudio.dll');
const PS1 = join(__dirname, 'scripts', 'sound-ctl.ps1');
const SOUNDS_DIR = join(__dirname, 'sounds');
const CONFIG_PATH = join(__dirname, 'sound-config.json');

const EXTS = new Set(['.wav', '.mp3']);
const PHONE_RE = /^telefone/i; // sons exclusivos do canal 'phone' (telefone1..4)
const clampVol = (v) => Math.max(0, Math.min(100, Math.round(Number(v)) || 0));

function loadConfig() {
  try { return JSON.parse(readFileSync(CONFIG_PATH, 'utf-8')); } catch { return {}; }
}

function normOutputs(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((o) => ({ name: String(o?.name || '').trim(), volume: clampVol(o?.volume ?? 40) }))
    .filter((o) => o.name && !o.name.includes('|')); // "|" é o separador no ps1
}

const cfg = loadConfig();
let mainOutputs = normOutputs(cfg.outputs);
if (!mainOutputs.length) {
  // migra config antiga { device, volume } / env / padrão
  mainOutputs = [{
    name: cfg.device || process.env.ALERT_DEVICE || 'SoundCore 2',
    volume: clampVol(cfg.volume ?? process.env.ALERT_VOLUME ?? 40),
  }];
}
let phoneOutputs = normOutputs(cfg.phoneOutputs);
if (!phoneOutputs.length) phoneOutputs = mainOutputs.map((o) => ({ ...o }));

// Um canal = suas caixas + a reprodução dele. Independentes entre si.
const channels = {
  main: { outputs: mainOutputs, current: null },
  phone: { outputs: phoneOutputs, current: null },
};
const chan = (name) => (name === 'phone' ? channels.phone : channels.main);

let soundVolumes = (cfg.soundVolumes && typeof cfg.soundVolumes === 'object') ? { ...cfg.soundVolumes } : {};
let soundNames = (cfg.soundNames && typeof cfg.soundNames === 'object') ? { ...cfg.soundNames } : {};
let alertSound = cfg.alertSound || process.env.ALERT_SOUND || 'trovao.mp3';
// Sons ao abrir a porta (fechadura), juntos e cada um na sua caixa:
// selamento em "device", trovão em "thunderDevice". Os nomes são pedaços do
// nome da caixa — o nome completo muda quando ela é pareada de novo, e o
// "2- " do Windows é ignorado (ver findDevice).
// volume ausente = o mesmo volume que essa caixa tem nas caixas do 'main'.
const doorSound = {
  file: 'selamento.mp3',
  device: 'JBL Go 4',
  thunderFile: 'trovao.mp3',
  thunderDevice: 'Alto-falantes (High Definition Audio Device)',
  ...(cfg.doorSound && typeof cfg.doorSound === 'object' ? cfg.doorSound : {}),
};

function saveConfig() {
  try {
    const data = {
      outputs: channels.main.outputs,
      phoneOutputs: channels.phone.outputs,
      soundVolumes,
      soundNames,
      alertSound,
      doorSound,
    };
    writeFileSync(CONFIG_PATH, JSON.stringify(data, null, 2) + '\n');
  } catch (err) {
    console.warn('[som] não consegui salvar sound-config.json:', err.message);
  }
}

// reprodução de cada canal: channels[x].current = { child, file, loop, startedAt, durationMs }
let alert = null;   // som do "Iniciar piscar" { child, file, startedAt, durationMs }
let soundDurations = {}; // arquivo → duração em ms (carregado no início)

function available() {
  return process.platform === 'win32' && existsSync(DLL) && existsSync(PS1);
}

// Carrega a duração de cada som (uma vez) via NAudio, sem tocar nada.
function loadDurations() {
  if (!available()) return;
  let out = '';
  const child = spawnCtl(['-Action', 'durations', '-Dir', SOUNDS_DIR], undefined, { stdio: ['ignore', 'pipe', 'ignore'] });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { out += d; });
  child.on('exit', () => {
    for (const line of out.split(/\r?\n/)) {
      const i = line.lastIndexOf('|');
      if (i <= 0) continue;
      const name = line.slice(0, i).trim();
      const sec = parseFloat(line.slice(i + 1));
      if (name && sec > 0) soundDurations[name] = Math.round(sec * 1000);
    }
  });
  child.on('error', () => {});
}

// Resolve um nome de som para caminho seguro dentro de sounds/ (sem path traversal).
function resolveSound(file) {
  const name = basename(String(file || ''));
  if (!EXTS.has(extname(name).toLowerCase())) return null;
  const p = join(SOUNDS_DIR, name);
  return existsSync(p) ? p : null;
}

// Volume configurado para um som (0-100); padrão 100 (sem atenuação).
function gainFor(file) {
  const v = soundVolumes[basename(file)];
  return v == null ? 100 : clampVol(v);
}

// Spawn do ps1 mirando um conjunto de caixas (padrão: as do canal 'main').
function spawnCtl(extraArgs, outs = channels.main.outputs, opts = {}) {
  return spawn(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS1,
      '-Dll', DLL,
      '-Devices', outs.map((o) => o.name).join('|'),
      '-Volumes', outs.map((o) => o.volume).join('|'),
      ...extraArgs],
    { windowsHide: true, stdio: 'ignore', ...opts },
  );
}

// Inicia a reprodução de um wav (nas caixas indicadas), já com o ganho do som,
// e devolve um "entry" que cronometra o progresso a partir do marcador STARTED.
function startPlayback(wav, { loop = false, outs = channels.main.outputs } = {}) {
  const args = ['-Action', 'play', '-Wav', wav, '-Gain', String(gainFor(wav))];
  if (loop) args.push('-Loop');
  const child = spawnCtl(args, outs, { stdio: ['ignore', 'pipe', 'ignore'] });
  const entry = {
    child,
    file: basename(wav),
    loop: !!loop,
    startedAt: 0, // setado quando o áudio realmente começa (STARTED)
    durationMs: soundDurations[basename(wav)] || 0,
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => { if (!entry.startedAt && d.includes('STARTED')) entry.startedAt = Date.now(); });
  return entry;
}

// Posição/duração de uma reprodução ativa.
function progress(active) {
  if (!active) return { positionMs: 0, durationMs: 0 };
  const durationMs = active.durationMs || soundDurations[active.file] || 0;
  let positionMs = 0;
  if (active.startedAt) {
    const elapsed = Date.now() - active.startedAt;
    positionMs = active.loop && durationMs ? elapsed % durationMs : Math.min(elapsed, durationMs || elapsed);
  }
  return { positionMs, durationMs };
}

// Sons do canal: 'phone' → só telefone*, 'main' → todo o resto.
export function listSounds(channel) {
  const wantPhone = chan(channel) === channels.phone;
  try {
    return readdirSync(SOUNDS_DIR)
      .filter((f) => EXTS.has(extname(f).toLowerCase()) && PHONE_RE.test(f) === wantPhone)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

// Saídas de áudio ativas do Windows (FriendlyName dos endpoints Render).
export function listDevices() {
  return new Promise((resolve) => {
    if (!available()) return resolve([]);
    let out = '';
    const child = spawnCtl(['-Action', 'list'], undefined, { stdio: ['ignore', 'pipe', 'ignore'] });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; });
    child.on('exit', () => resolve(out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)));
    child.on('error', () => resolve([]));
    setTimeout(() => { try { child.kill(); } catch { /* já saiu */ } }, 8000);
  });
}

// Estado de um canal. O alerta do "piscar" só conta no 'main' (é lá que ele toca).
export function status(channel) {
  const c = chan(channel);
  const isMain = c === channels.main;
  return {
    channel: isMain ? 'main' : 'phone',
    playing: !!c.current,
    file: c.current?.file || null,
    loop: c.current?.loop || false,
    outputs: c.outputs.map((o) => ({ ...o })),
    soundVolumes: { ...soundVolumes },
    soundNames: { ...soundNames },
    durations: { ...soundDurations },
    alertPlaying: isMain && !!alert,
    alertSound,
    ...progress(c.current || (isMain ? alert : null)), // positionMs, durationMs
  };
}

export function stop(channel) {
  const c = chan(channel);
  if (c.current?.child) { try { c.current.child.kill(); } catch { /* já morreu */ } }
  c.current = null;
  return status(channel);
}

export function stopAlert() {
  if (alert?.child) { try { alert.child.kill(); } catch { /* já morreu */ } }
  alert = null;
  return status();
}

// Para tudo: os dois canais, o som do "Iniciar piscar" e os sons avulsos.
export function stopAll() {
  stop('main');
  stop('phone');
  stopAlert();
  for (const child of oneShots) { try { child.kill(); } catch { /* já morreu */ } }
  oneShots.clear();
  return status();
}

// Sons avulsos (playOn): tocam por cima de tudo, sem parar nenhum canal.
const oneShots = new Set();

// Acha a caixa por um pedaço do nome, sem diferenciar maiúsculas e ignorando o
// número que o Windows põe na frente ("(2- High…" vira "(High…"): ele muda
// quando o aparelho é reinstalado ou pareado de novo.
const normDev = (s) => String(s || '').toLowerCase().replace(/\(\d+-\s*/g, '(').trim();
function findDevice(devices, deviceMatch) {
  const want = normDev(deviceMatch);
  if (!want) return null;
  return devices.find((d) => d === deviceMatch)
    || devices.find((d) => normDev(d).includes(want))
    || null;
}

// Volume da caixa: o mesmo que ela já usa nos canais. O volume é do aparelho, e
// dois valores diferentes ao mesmo tempo brigariam.
function deviceVolume(name, volume) {
  if (volume != null) return clampVol(volume);
  const known = [...channels.main.outputs, ...channels.phone.outputs].find((o) => o.name === name);
  return known ? known.volume : 50;
}

// Toca um som UMA vez numa caixa específica, achada por um pedaço do nome.
// Não mexe nos canais: o trovão e a música continuam. Devolve a caixa usada,
// ou lança erro se ela não estiver ligada. devices = lista já obtida (opcional).
export async function playOn(file, deviceMatch, volume, devices) {
  if (!available()) throw new Error('player de som indisponível');
  const wav = resolveSound(file);
  if (!wav) throw new Error(`som não encontrado: ${file}`);
  const name = findDevice(devices || await listDevices(), deviceMatch);
  if (!name) throw new Error(`caixa "${deviceMatch}" não está conectada`);
  const vol = deviceVolume(name, volume);
  const child = spawnCtl(['-Action', 'play', '-Wav', wav, '-Gain', String(gainFor(wav))], [{ name, volume: vol }]);
  oneShots.add(child);
  const done = () => oneShots.delete(child);
  child.on('exit', done);
  child.on('error', done);
  return { device: name, file: basename(wav), volume: vol };
}

// Sons da abertura da porta, AO MESMO TEMPO e cada um na sua caixa:
//   selamento → doorSound.device        (JBL Go 4)
//   trovão    → doorSound.thunderDevice (alto-falantes do PC), rastreado como
//               o alerta, para o "Parar" cortar.
// As caixas são listadas uma vez só e os dois processos saem juntos.
// Devolve { selamento, trovao }: cada um com a caixa usada ou o erro.
export async function playDoorSounds() {
  if (!available()) throw new Error('player de som indisponível');
  const devices = await listDevices();
  const result = {};

  const thunderWav = resolveSound(doorSound.thunderFile);
  const thunderName = findDevice(devices, doorSound.thunderDevice);
  if (!thunderWav) result.trovao = { error: `som não encontrado: ${doorSound.thunderFile}` };
  else if (!thunderName) result.trovao = { error: `caixa "${doorSound.thunderDevice}" não está conectada` };
  else {
    stopAlert();
    const entry = startPlayback(thunderWav, {
      outs: [{ name: thunderName, volume: deviceVolume(thunderName, doorSound.thunderVolume) }],
    });
    alert = entry;
    entry.child.on('exit', () => { if (alert === entry) alert = null; });
    entry.child.on('error', () => { if (alert === entry) alert = null; });
    result.trovao = { device: thunderName };
  }

  try {
    result.selamento = await playOn(doorSound.file, doorSound.device, doorSound.volume, devices);
  } catch (err) {
    result.selamento = { error: err.message };
  }
  return result;
}

export function play({ file, loop = false, channel } = {}) {
  if (!available()) throw new Error('reprodução de som indisponível (requer Windows + tools/NAudio.dll)');
  const wav = resolveSound(file);
  if (!wav) throw new Error(`som "${file}" não encontrado em sounds/`);

  const c = chan(channel);
  stop(channel); // uma reprodução por canal

  const entry = startPlayback(wav, { loop, outs: c.outputs });
  c.current = entry;
  entry.child.on('exit', () => { if (c.current === entry) c.current = null; });
  entry.child.on('error', (err) => { if (c.current === entry) c.current = null; console.warn('[som] falhou:', err.message); });
  return status(channel);
}

// Volume da CAIXA ao vivo (não interrompe a reprodução). Com deviceName, só aquela.
export function setVolume(vol, deviceName, channel) {
  const c = chan(channel);
  const v = clampVol(vol);
  const name = String(deviceName || '').trim();
  let changed;
  if (name) {
    if (!c.outputs.some((o) => o.name === name)) throw new Error(`caixa "${name}" não está nas saídas configuradas`);
    c.outputs = c.outputs.map((o) => (o.name === name ? { ...o, volume: v } : o));
    changed = [{ name, volume: v }];
  } else {
    c.outputs = c.outputs.map((o) => ({ ...o, volume: v }));
    changed = c.outputs;
  }
  saveConfig();
  if (available()) {
    try { spawnCtl(['-Action', 'volume'], changed).on('error', () => {}); } catch { /* ignora */ }
  }
  return status(channel);
}

// Volume específico de um som (0-100). Vale na PRÓXIMA vez que o som tocar.
export function setSoundVolume(file, vol) {
  const name = basename(String(file || ''));
  if (!resolveSound(name)) throw new Error(`som "${file}" não encontrado em sounds/`);
  soundVolumes[name] = clampVol(vol);
  saveConfig();
  return status();
}

// Apelido de exibição de um som. O ARQUIVO não muda de nome — o que muda é só o
// rótulo na tela; assim scenes.json, alertSound e o canal de cada som (que sai do
// prefixo "telefone") continuam valendo. Vazio → volta ao nome do arquivo.
export function setSoundName(file, label) {
  const name = basename(String(file || ''));
  if (!resolveSound(name)) throw new Error(`som "${file}" não encontrado em sounds/`);
  const clean = String(label ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (clean) soundNames[name] = clean;
  else delete soundNames[name];
  saveConfig();
  return status();
}

// Define as caixas de saída do canal (persiste). Se a lista de caixas mudou e algo
// estava tocando, reinicia o mesmo som nas caixas novas para a troca valer na hora.
export function setOutputs(list, channel) {
  const c = chan(channel);
  const next = normOutputs(list);
  if (!next.length) throw new Error('selecione pelo menos uma caixa de saída');
  const namesChanged =
    next.map((o) => o.name).join('|') !== c.outputs.map((o) => o.name).join('|');
  c.outputs = next;
  saveConfig();
  if (namesChanged && c.current) {
    const { file, loop } = c.current;
    play({ file, loop, channel });
  }
  return status(channel);
}

// Som do "Iniciar piscar" — toca nas caixas do canal 'main', no volume do próprio
// som, e fica rastreado em alert para poder ser parado (stopAlert/stopAll).
export function playAlert(file = alertSound) {
  if (!available()) return;
  const wav = resolveSound(file);
  if (!wav) return;
  stopAlert(); // um alerta por vez
  try {
    const entry = startPlayback(wav, { loop: false, outs: channels.main.outputs });
    alert = entry;
    entry.child.on('exit', () => { if (alert === entry) alert = null; });
    entry.child.on('error', () => { if (alert === entry) alert = null; });
  } catch { /* silencioso: nunca atrapalha o piscar */ }
}

loadDurations(); // pré-carrega as durações dos sons ao subir
