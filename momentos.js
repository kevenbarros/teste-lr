// ────────────────────────────────────────────────────────────────────────────
//  momentos — "Melhores momentos" do jogo, gravados das câmeras IP.
//
//  As câmeras não gravam nada (não têm cartão): este módulo puxa o vídeo ao
//  vivo de cada uma (RTSP, igual ao VMS) e mantém um BUFFER CIRCULAR no disco
//  — pedaços de ~2s, só o último minuto. Quando apertam o botão "Momento",
//  junta os pedaços dos últimos N segundos (+ alguns depois) num clipe.
//
//  Fluxo:
//    capture()    botão Momento → um clipe por câmera, no "jogo atual" (pendente)
//    assign()     Finalizar jogo → os clipes pendentes passam para a equipe
//    render(id)   junta abertura (nome da equipe, data, tempo) + clipes num MP4
//    remove(id)   botão Apagar → some com a pasta da equipe (ou o pendente)
//
//  Pasta (storageDir, padrão ./momentos):
//    buffer/<camera>/AAAAMMDD_HHMMSS.ts   buffer circular (apaga sozinho)
//    jogos/pendente/                      clipes do jogo em andamento
//    jogos/<data>_<hora>_<equipe>_<id>/   meta.json, clips/, video.mp4
//
//  Gravar sem recodificar (-c:v copy) quase não usa CPU, mas o corte só cai
//  em keyframe: deixe o "intervalo de I-frame" das câmeras em 1–2s. A precisão
//  final vem na montagem, que recodifica e corta no segundo exato.
//
//  Config em momentos-config.json (gitignored, tem senha das câmeras) — ver
//  momentos-config.example.json e docs/MELHORES-MOMENTOS.md.
// ────────────────────────────────────────────────────────────────────────────
import { spawn, execFileSync } from 'node:child_process';
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync,
  rmSync, renameSync, unlinkSync,
} from 'node:fs';
import { dirname, join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cfgPath = join(__dirname, 'momentos-config.json');

const DEFAULTS = {
  storageDir: './momentos',
  ffmpegPath: '',          // vazio = o ffmpeg que vem no pacote ffmpeg-static
  segmentSeconds: 2,       // tamanho de cada pedaço do buffer
  bufferSeconds: 60,       // quanto do passado fica guardado
  preSeconds: 15,          // quanto antes do botão entra no clipe
  postSeconds: 5,          // quanto depois do botão entra no clipe
  retentionDays: 30,       // apaga vídeos de equipe mais velhos que isso (0 = nunca)
  title: 'Melhores momentos',
  fontFile: 'C:/Windows/Fonts/arialbd.ttf',
  width: 1920,
  height: 1080,
  fps: 30,
  introSeconds: 4,
  cameras: [],             // [{ id, name, url, enabled?, audio?, transcode?, inputArgs? }]
};

const PENDING = 'pendente';
const SEG_RE = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.ts$/;
const ID_RE = /^[\w-]+$/;

// ─── Config ─────────────────────────────────────────────────────────────────

let cfg = null;

function loadCfg() {
  if (!existsSync(cfgPath)) return null;
  try {
    const raw = JSON.parse(readFileSync(cfgPath, 'utf-8'));
    return { ...DEFAULTS, ...raw, cameras: Array.isArray(raw.cameras) ? raw.cameras : [] };
  } catch (err) {
    console.error('[momentos] momentos-config.json inválido:', err.message);
    return null;
  }
}

export function configured() {
  return !!cfg;
}

const ffmpegBin = () => cfg?.ffmpegPath || ffmpegStatic;
const root = () => (isAbsolute(cfg.storageDir) ? cfg.storageDir : join(__dirname, cfg.storageDir));
const bufferDir = (camId) => join(root(), 'buffer', camId);
const gamesDir = () => join(root(), 'jogos');
const gameDir = (id) => join(gamesDir(), id);

// ─── ffmpeg ─────────────────────────────────────────────────────────────────

// Roda o ffmpeg até o fim. Rejeita com as últimas linhas do stderr.
function runFfmpeg(args, { cwd } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegBin(), ['-hide_banner', '-nostdin', '-y', ...args], { cwd, windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    p.on('error', reject);
    p.on('close', (code) => {
      if (code === 0) resolve(err);
      else reject(new Error(lastLines(err) || `ffmpeg saiu com código ${code}`));
    });
  });
}

const lastLines = (s, n = 3) => s.trim().split(/\r?\n/).slice(-n).join(' | ');

// Sem ffprobe: o "ffmpeg -i arquivo" imprime duração e streams no stderr.
async function probe(file) {
  const out = await new Promise((resolve) => {
    const p = spawn(ffmpegBin(), ['-hide_banner', '-i', file], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', () => resolve(err));
    p.on('error', () => resolve(''));
  });
  const m = out.match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  return {
    duration: m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0,
    hasAudio: /Stream #[^\n]*Audio:/.test(out),
    videoCodec: (out.match(/Stream #[^\n]*Video: (\w+)/) || [])[1] || '',
  };
}

// ─── Buffer circular por câmera ─────────────────────────────────────────────

const cams = new Map();   // id → { cam, proc, startedAt, backoff, timer, lastError, restarts }
let cleanupTimer = null;
let retentionTimer = null;

function pidFile(camId) {
  return join(bufferDir(camId), 'ffmpeg.pid');
}

// No Windows, matar o node (o --watch reinicia assim) NÃO mata o ffmpeg filho:
// ele ficaria gravando sozinho e ocupando uma das poucas conexões RTSP que a
// câmera aceita. Por isso cada câmera guarda o PID e, na subida, o órfão é
// derrubado — só se o node que o criou já morreu (senão é de outra instância
// do servidor rodando ao mesmo tempo) e se aquele PID ainda for mesmo um ffmpeg.
function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

function killOrphan(camId) {
  const f = pidFile(camId);
  if (!existsSync(f)) return;
  const [pid, owner] = readFileSync(f, 'utf-8').split(':').map(Number);
  if (!pid) return;
  if (owner && owner !== process.pid && isAlive(owner)) {
    console.warn(`[momentos] ${camId}: já gravada por outro servidor rodando (PID ${owner}) — dois ao mesmo tempo disputam a câmera`);
    return;
  }
  try { unlinkSync(f); } catch { /* ignore */ }
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/NH'], { encoding: 'utf-8', windowsHide: true });
      if (!/ffmpeg/i.test(out)) return;
    }
    process.kill(pid);
    console.log(`[momentos] ${camId}: ffmpeg órfão (PID ${pid}) encerrado`);
  } catch { /* já tinha morrido */ }
}

function bufferArgs(cam, dir) {
  const seg = cfg.segmentSeconds;
  const args = ['-hide_banner', '-nostdin', '-loglevel', 'error'];
  if (Array.isArray(cam.inputArgs) && cam.inputArgs.length) {
    args.push(...cam.inputArgs);
  } else {
    if (/^rtsps?:/i.test(cam.url)) args.push('-rtsp_transport', 'tcp', '-timeout', '10000000');
    args.push('-i', cam.url);
  }
  args.push('-map', '0:v:0');
  if (cam.audio !== false) args.push('-map', '0:a:0?');
  if (cam.transcode) {
    // Para câmera com codec estranho (MJPEG etc.) ou fonte de teste: recodifica
    // e força keyframe a cada pedaço. Gasta CPU — evite se puder copiar.
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
      '-force_key_frames', `expr:gte(t,n_forced*${seg})`);
  } else {
    args.push('-c:v', 'copy');
  }
  // Áudio de câmera costuma ser G.711, que não cabe em MPEG-TS: vira AAC (barato).
  args.push('-c:a', 'aac', '-b:a', '96k', '-ar', '48000');
  args.push('-f', 'segment', '-segment_time', String(seg), '-segment_format', 'mpegts',
    '-reset_timestamps', '1', '-strftime', '1', join(dir, '%Y%m%d_%H%M%S.ts'));
  return args;
}

function startCamera(cam) {
  const dir = bufferDir(cam.id);
  mkdirSync(dir, { recursive: true });
  const entry = cams.get(cam.id) || { cam, proc: null, backoff: 5000, timer: null, lastError: '', restarts: 0 };
  entry.cam = cam;
  cams.set(cam.id, entry);

  const proc = spawn(ffmpegBin(), bufferArgs(cam, dir), { windowsHide: true });
  entry.proc = proc;
  entry.startedAt = Date.now();
  if (proc.pid) writeFileSync(pidFile(cam.id), `${proc.pid}:${process.pid}`);

  proc.stderr.on('data', (d) => { entry.lastError = lastLines(String(d), 2); });
  proc.on('error', (err) => { entry.lastError = err.message; });
  proc.on('close', (code) => {
    if (entry.proc !== proc) return;
    entry.proc = null;
    try { unlinkSync(pidFile(cam.id)); } catch { /* ignore */ }
    if (entry.stopped) return;
    // Rodou bem por um tempo → a queda é pontual, volta rápido.
    if (Date.now() - entry.startedAt > 60000) entry.backoff = 5000;
    console.warn(`[momentos] ${cam.name || cam.id}: ffmpeg caiu (código ${code}${entry.lastError ? ` — ${entry.lastError}` : ''}), tentando de novo em ${entry.backoff / 1000}s`);
    entry.restarts++;
    entry.timer = setTimeout(() => startCamera(entry.cam), entry.backoff);
    entry.backoff = Math.min(entry.backoff * 2, 60000);
  });
}

function listSegments(camId) {
  const dir = bufferDir(camId);
  if (!existsSync(dir)) return [];
  const segs = [];
  for (const file of readdirSync(dir)) {
    const m = file.match(SEG_RE);
    if (!m) continue;
    const start = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
    segs.push({ file: join(dir, file), start });
  }
  return segs.sort((a, b) => a.start - b.start);
}

// Capturas em andamento seguram os pedaços que vão usar.
const holds = new Set();

function cleanupBuffers() {
  const keepFrom = Math.min(
    Date.now() - (cfg.bufferSeconds + cfg.segmentSeconds * 2) * 1000,
    ...[...holds].map((h) => h - cfg.segmentSeconds * 2000),
  );
  for (const id of cams.keys()) {
    for (const s of listSegments(id)) {
      if (s.start >= keepFrom) break;
      try { unlinkSync(s.file); } catch { /* sendo escrito: fica para a próxima */ }
    }
  }
}

function cameraStatus(entry) {
  const segs = listSegments(entry.cam.id);
  const last = segs.length ? segs[segs.length - 1] : null;
  let lastWrite = 0;
  if (last) { try { lastWrite = statSync(last.file).mtimeMs; } catch { /* ignore */ } }
  const fresh = lastWrite && Date.now() - lastWrite < (cfg.segmentSeconds * 3 + 5) * 1000;
  const buffered = segs.length > 1 ? Math.round((Date.now() - segs[0].start) / 1000) : 0;
  return {
    id: entry.cam.id,
    name: entry.cam.name || entry.cam.id,
    state: fresh ? 'gravando' : entry.proc ? 'conectando' : 'offline',
    bufferedSeconds: Math.min(buffered, cfg.bufferSeconds),
    restarts: entry.restarts,
    lastError: fresh ? '' : entry.lastError,
  };
}

export function start() {
  cfg = loadCfg();
  if (!cfg) return { configured: false, cameras: 0 };
  mkdirSync(gameDir(PENDING), { recursive: true });
  const list = cfg.cameras.filter((c) => c && c.enabled !== false && ID_RE.test(c.id || '') && (c.url || c.inputArgs));
  for (const cam of list) {
    killOrphan(cam.id);
    startCamera(cam);
  }
  cleanupTimer = setInterval(cleanupBuffers, 5000);
  applyRetention();
  retentionTimer = setInterval(applyRetention, 6 * 3600 * 1000);
  process.once('exit', stop);
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => { stop(); process.exit(0); });
  }
  return { configured: true, cameras: list.length };
}

export function stop() {
  clearInterval(cleanupTimer);
  clearInterval(retentionTimer);
  for (const entry of cams.values()) {
    entry.stopped = true;
    clearTimeout(entry.timer);
    try { entry.proc?.kill(); } catch { /* ignore */ }
    try { unlinkSync(pidFile(entry.cam.id)); } catch { /* ignore */ }
  }
}

// ─── Jogos (pendente + equipes) ─────────────────────────────────────────────

function readMeta(id) {
  const f = join(gameDir(id), 'meta.json');
  if (!existsSync(f)) {
    if (id === PENDING) return { id: PENDING, teamName: '', clips: [], createdAt: Date.now(), video: { state: 'none' } };
    return null;
  }
  return JSON.parse(readFileSync(f, 'utf-8'));
}

function writeMeta(meta) {
  const dir = gameDir(meta.id);
  mkdirSync(join(dir, 'clips'), { recursive: true });
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
}

function assertId(id) {
  if (!ID_RE.test(id || '') || !existsSync(gameDir(id))) throw new Error('Jogo não encontrado.');
}

function publicGame(meta) {
  const videoFile = join(gameDir(meta.id), 'video.mp4');
  let size = 0;
  if (meta.video?.state === 'ready' && existsSync(videoFile)) size = statSync(videoFile).size;
  return { ...meta, video: { ...meta.video, size } };
}

// ─── Captura (botão Momento) ────────────────────────────────────────────────

const inflight = new Set();
let lastPressAt = 0;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Câmeras que o botão Momento grava. Fica no servidor (e no disco) para todas
// as telas da rede verem a mesma escolha. As não selecionadas continuam no
// buffer: marcar uma no meio do jogo já pega o passado dela.
const selectionFile = () => join(root(), 'selecao.json');
let selected = null;   // Set de ids; null = ainda não lido

function getSelected() {
  if (selected) return selected;
  const all = [...cams.keys()];
  try {
    const ids = JSON.parse(readFileSync(selectionFile(), 'utf-8'));
    selected = new Set(ids.filter((id) => cams.has(id)));
  } catch {
    selected = new Set(all);   // primeira vez: todas
  }
  return selected;
}

export function setSelected(ids) {
  if (!cfg) throw new Error('Melhores momentos não configurado.');
  if (!Array.isArray(ids)) throw new Error('Envie a lista de câmeras.');
  selected = new Set(ids.filter((id) => cams.has(id)));
  writeFileSync(selectionFile(), JSON.stringify([...selected]));
  return { selected: [...selected] };
}

export function capture({ cameras: only } = {}) {
  if (!cfg) throw new Error('Melhores momentos não configurado (momentos-config.json).');
  const wanted = Array.isArray(only) && only.length ? new Set(only) : getSelected();
  if (!wanted.size) throw new Error('Nenhuma câmera selecionada.');
  const live = [...cams.values()].filter((e) => wanted.has(e.cam.id) && cameraStatus(e).state === 'gravando');
  if (!live.length) throw new Error('Nenhuma das câmeras selecionadas está gravando agora.');
  const pressAt = Date.now();
  // Clique duplo não vira dois clipes iguais.
  if (pressAt - lastPressAt < 3000) return { ignored: true, pressAt: lastPressAt };
  lastPressAt = pressAt;

  for (const e of live) {
    const job = captureCamera(e.cam, pressAt)
      .catch((err) => console.error(`[momentos] ${e.cam.name || e.cam.id}: clipe falhou —`, err.message))
      .finally(() => inflight.delete(job));
    inflight.add(job);
  }
  console.log(`[momentos] Momento! ${live.length} câmera(s), clipe sai em ~${cfg.postSeconds + cfg.segmentSeconds}s`);
  return { ok: true, pressAt, cameras: live.length, readyInSeconds: cfg.postSeconds + cfg.segmentSeconds + 1 };
}

async function captureCamera(cam, pressAt) {
  const from = pressAt - cfg.preSeconds * 1000;
  const to = pressAt + cfg.postSeconds * 1000;
  holds.add(from);
  try {
    // Espera fechar o pedaço que contém o fim do clipe: ele está fechado quando
    // já existe um pedaço mais novo depois dele.
    const deadline = to + Math.max(20, cfg.segmentSeconds * 5) * 1000;
    let segs = [];
    for (;;) {
      segs = listSegments(cam.id);
      if (segs.some((s) => s.start > to) || Date.now() > deadline) break;
      await wait(500);
    }
    const closed = segs.slice(0, -1);   // o último ainda está sendo escrito
    const chosen = closed.filter((s, i) => {
      const end = (closed[i + 1] || segs[segs.length - 1]).start;
      return s.start <= to && end > from;
    });
    if (!chosen.length) throw new Error('nenhum pedaço do buffer cobre esse momento');

    const id = `${pressAt}-${cam.id}`;
    const dir = join(gameDir(PENDING), 'clips');
    mkdirSync(dir, { recursive: true });
    const list = join(dir, `${id}.txt`);
    writeFileSync(list, chosen.map((s) => `file '${s.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'));
    const file = `${id}.mp4`;
    // H.265 só toca no iPhone/Safari com a etiqueta hvc1 (o padrão é hev1).
    const { videoCodec } = await probe(chosen[0].file);
    const tag = videoCodec === 'hevc' ? ['-tag:v', 'hvc1'] : [];
    try {
      await runFfmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', ...tag, '-movflags', '+faststart', join(dir, file)]);
    } finally {
      try { unlinkSync(list); } catch { /* ignore */ }
    }

    // Lê/escreve o meta sem await no meio: capturas paralelas não se atropelam.
    const meta = readMeta(PENDING);
    meta.clips.push({
      id,
      camId: cam.id,
      camName: cam.name || cam.id,
      pressAt,
      file,
      offset: Math.max(0, (from - chosen[0].start) / 1000),   // onde o trecho começa dentro do arquivo
      duration: (to - from) / 1000,
    });
    meta.clips.sort((a, b) => a.pressAt - b.pressAt || a.camId.localeCompare(b.camId));
    writeMeta(meta);
  } finally {
    holds.delete(from);
  }
}

// ─── Atribuir à equipe (Finalizar jogo) ─────────────────────────────────────

const slug = (s) => String(s || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'equipe';

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function assign({ sessionId, teamName, date, startTime, roomName, timeSeconds } = {}) {
  if (!cfg) throw new Error('Melhores momentos não configurado.');
  // Um Momento apertado logo antes do Finalizar ainda está virando clipe.
  await Promise.all([...inflight]);
  const pending = readMeta(PENDING);
  if (!pending.clips.length) return { moved: 0 };

  // A mesma equipe finalizada de novo cai na mesma pasta.
  let meta = sessionId ? listGameMetas().find((g) => g.sessionId === sessionId) : null;
  if (!meta) {
    const d = date || todayISO();
    const hh = (startTime || '').replace(':', 'h');
    const tail = sessionId ? slug(sessionId).slice(0, 8) : Date.now().toString(36);
    meta = {
      id: [d, hh, slug(teamName), tail].filter(Boolean).join('_'),
      sessionId: sessionId || null,
      createdAt: Date.now(),
      clips: [],
      video: { state: 'none' },
    };
  }
  Object.assign(meta, {
    teamName: teamName || meta.teamName || 'Equipe',
    date: date || meta.date || todayISO(),
    startTime: startTime || meta.startTime || '',
    roomName: roomName || meta.roomName || '',
    timeSeconds: Number.isFinite(timeSeconds) ? timeSeconds : meta.timeSeconds ?? null,
  });
  mkdirSync(join(gameDir(meta.id), 'clips'), { recursive: true });
  for (const c of pending.clips) {
    renameSync(join(gameDir(PENDING), 'clips', c.file), join(gameDir(meta.id), 'clips', c.file));
    meta.clips.push(c);
  }
  meta.clips.sort((a, b) => a.pressAt - b.pressAt || a.camId.localeCompare(b.camId));
  if (meta.video?.state === 'ready') meta.video.outdated = true;
  writeMeta(meta);
  const moved = pending.clips.length;
  pending.clips = [];
  writeMeta(pending);
  console.log(`[momentos] ${moved} clipe(s) passaram para "${meta.teamName}" (${meta.id}, total ${meta.clips.length})`);
  return { moved, total: meta.clips.length, id: meta.id };
}

// ─── Montagem do vídeo ──────────────────────────────────────────────────────

let renderQueue = Promise.resolve();

export function render(id) {
  assertId(id);
  if (id === PENDING) throw new Error('Atribua os clipes a uma equipe antes de gerar o vídeo.');
  const meta = readMeta(id);
  if (!meta.clips.length) throw new Error('Essa equipe não tem nenhum clipe.');
  if (['queued', 'rendering'].includes(meta.video?.state)) return { state: meta.video.state };
  meta.video = { state: 'queued' };
  writeMeta(meta);
  renderQueue = renderQueue.then(() => doRender(id)).catch(() => {});
  return { state: 'queued' };
}

function setVideo(id, patch) {
  const meta = readMeta(id);
  if (!meta) return;
  meta.video = { ...meta.video, ...patch };
  writeMeta(meta);
}

// "C:/x" dentro de um filtro do ffmpeg precisa virar 'C\:/x'.
const filterPath = (p) => `'${p.replace(/\\/g, '/').replace(/:/g, '\\:')}'`;

function introFilter(meta, tmp) {
  const { width: W, height: H, introSeconds: D } = cfg;
  const lines = [
    { text: cfg.title, size: Math.round(H * 0.045), color: '0x81D332', y: 0.36 },
    { text: meta.teamName || 'Equipe', size: Math.round(H * 0.09), color: 'white', y: 0.47 },
    {
      text: [fmtDate(meta.date), meta.roomName, Number.isFinite(meta.timeSeconds) ? `Tempo ${fmtTime(meta.timeSeconds)}` : '']
        .filter(Boolean).join('   ·   '),
      size: Math.round(H * 0.04), color: '0xaab4c8', y: 0.6,
    },
  ];
  const font = cfg.fontFile && existsSync(cfg.fontFile) ? `fontfile=${filterPath(cfg.fontFile)}:` : '';
  // Texto em arquivo: nome de equipe com ':' ou aspas não quebra o filtro.
  const draws = lines.filter((l) => l.text).map((l, i) => {
    const f = join(tmp, `linha${i}.txt`);
    writeFileSync(f, l.text);
    return `drawtext=${font}textfile=${filterPath(f)}:fontsize=${l.size}:fontcolor=${l.color}:x=(w-text_w)/2:y=h*${l.y}-text_h/2`;
  });
  return [...draws, `fade=t=in:st=0:d=0.6`, `fade=t=out:st=${D - 0.6}:d=0.6`, 'format=yuv420p'].join(',');
}

const ENCODE = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2'];

async function doRender(id) {
  const dir = gameDir(id);
  const tmp = join(dir, 'render_tmp');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const meta = readMeta(id);
  const { width: W, height: H, fps } = cfg;
  const total = meta.clips.length + 2;
  let step = 0;
  const progress = () => setVideo(id, { state: 'rendering', progress: Math.round((++step / total) * 100) / 100 });

  try {
    setVideo(id, { state: 'rendering', progress: 0, error: null });
    const parts = [];

    // 1) Abertura: nome da equipe, data, sala e tempo.
    const intro = join(tmp, 'p000.mp4');
    const D = cfg.introSeconds;
    try {
      await runFfmpeg([
        '-f', 'lavfi', '-i', `color=c=0x0d0d1a:s=${W}x${H}:r=${fps}:d=${D}`,
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
        '-vf', introFilter(meta, tmp), '-t', String(D), ...ENCODE, '-shortest', intro,
      ]);
      parts.push(intro);
    } catch (err) {
      console.warn('[momentos] abertura falhou, vídeo vai sem ela:', err.message);
    }
    progress();

    // 2) Cada clipe no mesmo formato (resolução, fps, áudio), cortado no segundo exato.
    const fit = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}`;
    for (const [i, c] of meta.clips.entries()) {
      const src = join(dir, 'clips', c.file);
      if (!existsSync(src)) { progress(); continue; }
      const info = await probe(src);
      const len = Math.min(c.duration, Math.max(0, info.duration - c.offset));
      if (len < 1) { progress(); continue; }
      const out = join(tmp, `p${String(i + 1).padStart(3, '0')}.mp4`);
      const fade = `fade=t=in:st=0:d=0.3,fade=t=out:st=${Math.max(0, len - 0.3).toFixed(2)}:d=0.3`;
      const args = ['-ss', c.offset.toFixed(2), '-t', len.toFixed(2), '-i', src];
      if (info.hasAudio) {
        args.push('-vf', `${fit},${fade},format=yuv420p`,
          '-af', `aresample=48000,aformat=channel_layouts=stereo,afade=t=in:d=0.3,afade=t=out:st=${Math.max(0, len - 0.3).toFixed(2)}:d=0.3`);
      } else {
        args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
          '-map', '0:v:0', '-map', '1:a:0', '-vf', `${fit},${fade},format=yuv420p`, '-shortest');
      }
      await runFfmpeg([...args, ...ENCODE, out]);
      parts.push(out);
      progress();
    }
    if (!parts.length) throw new Error('nenhum clipe utilizável');

    // 3) Tudo no mesmo formato → junta sem recodificar.
    const list = join(tmp, 'lista.txt');
    writeFileSync(list, parts.map((p) => `file '${p.replace(/\\/g, '/')}'`).join('\n'));
    const out = join(tmp, 'video.mp4');
    await runFfmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out]);
    renameSync(out, join(dir, 'video.mp4'));
    progress();
    setVideo(id, { state: 'ready', progress: 1, renderedAt: Date.now(), outdated: false, error: null });
    console.log(`[momentos] vídeo pronto: ${id}`);
  } catch (err) {
    console.error(`[momentos] montagem falhou (${id}):`, err.message);
    setVideo(id, { state: 'error', error: err.message });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
const fmtDate = (iso) => {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso || '';
};

// ─── Listar / apagar ────────────────────────────────────────────────────────

function listGameMetas() {
  if (!existsSync(gamesDir())) return [];
  return readdirSync(gamesDir())
    .filter((d) => d !== PENDING && ID_RE.test(d))
    .map((d) => { try { return readMeta(d); } catch { return null; } })
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function status() {
  if (!cfg) return { configured: false, cameras: [], pending: null, games: [] };
  return {
    configured: true,
    preSeconds: cfg.preSeconds,
    postSeconds: cfg.postSeconds,
    retentionDays: cfg.retentionDays,
    capturing: inflight.size,
    cameras: [...cams.values()].map((e) => ({ ...cameraStatus(e), selected: getSelected().has(e.cam.id) })),
    pending: readMeta(PENDING),
    games: listGameMetas().map(publicGame),
  };
}

export function remove(id) {
  assertId(id);
  if (id === PENDING) {
    rmSync(join(gameDir(PENDING), 'clips'), { recursive: true, force: true });
    writeMeta({ ...readMeta(PENDING), clips: [] });
    return { ok: true };
  }
  const meta = readMeta(id);
  if (['queued', 'rendering'].includes(meta?.video?.state)) throw new Error('O vídeo está sendo montado; espere terminar.');
  rmSync(gameDir(id), { recursive: true, force: true });
  console.log(`[momentos] apagado: ${id}`);
  return { ok: true };
}

export function removeClip(id, clipId) {
  assertId(id);
  const meta = readMeta(id);
  const clip = meta.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error('Clipe não encontrado.');
  try { unlinkSync(join(gameDir(id), 'clips', clip.file)); } catch { /* ignore */ }
  meta.clips = meta.clips.filter((c) => c.id !== clipId);
  if (meta.video?.state === 'ready') meta.video.outdated = true;
  writeMeta(meta);
  return { ok: true };
}

const safeName = (s) => s.replace(/[<>:"/\\|?*]/g, '');

// Caminho no disco para servir pela rede (assistir/baixar) + nome amigável.
export function clipPath(id, clipId) {
  assertId(id);
  const meta = readMeta(id);
  const clip = meta.clips.find((c) => c.id === clipId);
  if (!clip) throw new Error('Clipe não encontrado.');
  const n = [...new Set(meta.clips.map((c) => c.pressAt))].indexOf(clip.pressAt) + 1;
  return {
    file: join(gameDir(id), 'clips', clip.file),
    name: safeName(`${meta.teamName || 'Momento'} - momento ${n} - ${clip.camName}.mp4`),
  };
}

// Uma equipe, só leitura — para a página do QR code (celular do cliente).
export function game(id) {
  assertId(id);
  if (id === PENDING) throw new Error('Jogo não encontrado.');
  const meta = publicGame(readMeta(id));
  return {
    id: meta.id,
    teamName: meta.teamName,
    date: meta.date,
    startTime: meta.startTime,
    roomName: meta.roomName,
    timeSeconds: meta.timeSeconds,
    clips: meta.clips,
    video: meta.video,
    title: cfg.title,
  };
}

export function videoPath(id) {
  assertId(id);
  const meta = readMeta(id);
  const file = join(gameDir(id), 'video.mp4');
  if (meta.video?.state !== 'ready' || !existsSync(file)) throw new Error('O vídeo ainda não foi gerado.');
  return { file, name: safeName(`${cfg.title} - ${meta.teamName} - ${fmtDate(meta.date).replace(/\//g, '-')}.mp4`) };
}

function applyRetention() {
  if (!cfg?.retentionDays) return;
  const limit = Date.now() - cfg.retentionDays * 86400000;
  for (const g of listGameMetas()) {
    if (g.createdAt < limit && !['queued', 'rendering'].includes(g.video?.state)) {
      rmSync(gameDir(g.id), { recursive: true, force: true });
      console.log(`[momentos] retenção de ${cfg.retentionDays} dias: apagado ${g.id}`);
    }
  }
}
