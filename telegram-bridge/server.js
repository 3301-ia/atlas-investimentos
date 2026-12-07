/**
 * Ponte Telegram ↔ ATLAS
 *
 * - POST /alert          : recebe alerta (TradingView webhook ou robô web) e envia ao Telegram.
 * - POST /telegram/webhook: recebe updates do Telegram (bot) e responde a comandos.
 * - GET  /config         : devolve a config atual (o robô web lê ao carregar).
 * - POST /config         : atualiza a config (usado pelo bot via /set).
 * - GET  /health         : ok.
 *
 * Variáveis de ambiente:
 *   TELEGRAM_BOT_TOKEN  (obrigatório para enviar/responder)
 *   TELEGRAM_CHAT_ID    (chat/grupo/canal de destino dos alertas)
 *   PORT                (padrão 8799)
 *   CONFIG_FILE         (padrão ./config.json)
 *   WEBHOOK_SECRET      (opcional: protege /alert e /config com header x-atlas-secret)
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const PORT = Number(process.env.PORT || 8799);
const CONFIG_FILE = process.env.CONFIG_FILE || path.join(__dir, 'config.json');
const SECRET = process.env.WEBHOOK_SECRET || '';

const DEFAULT_CONFIG = {
  ativo: 'BTCUSDT', tf: '15m', lote: 0.01, limiar: 0.5, sinal: 'emasmtf',
  alvos: 'fibo', filtro: 'base', hedge: 'nada', travaModo: 'nenhuma', modo: 'simples',
  climaxFiltro: true, confluenciaFiltro: true, fvgFiltro: true,
  sniperFiltro: true, matrix200Filtro: true, quantumFiltro: true,
  gannFiltro: false, btcdFiltro: false, telegramAlerts: true,
  direcao: 'unidirecional', cortePerda: 'auto', consenso: 'maioria'
};

function lerConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
      return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
    }
  } catch (e) { console.error('[bridge] erro lendo config:', e.message); }
  return { ...DEFAULT_CONFIG };
}

function salvarConfig(cfg) {
  try { fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2)); }
  catch (e) { console.error('[bridge] erro salvando config:', e.message); }
}

let CONFIG = lerConfig();
let LAST_ALERT = null;

const log = (...a) => console.log('[bridge]', ...a);

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}

function lerBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { resolve({ raw: b }); } });
  });
}

async function tgSend(text) {
  if (!TOKEN || !CHAT_ID) { log('sem token/chat_id, mensagem não enviada:', text); return { ok: false, reason: 'no_token' }; }
  try {
    const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: CHAT_ID, text, parse_mode: 'HTML', disable_web_page_preview: true })
    });
    const j = await r.json();
    if (!j.ok) log('telegram erro:', j.description);
    return j;
  } catch (e) { log('telegram fetch erro:', e.message); return { ok: false, reason: e.message }; }
}

function autorizado(req) {
  if (!SECRET) return true;
  return req.headers['x-atlas-secret'] === SECRET;
}

function formatarAlerta(p) {
  const sym = p.symbol || CONFIG.ativo || 'ATLAS';
  const tf = p.tf || CONFIG.tf || '';
  const lado = p.side === 1 || p.side === 'compra' || p.side === 'long' ? 'COMPRA' : 'VENDA';
  const emoji = lado === 'COMPRA' ? '🟢' : '🔴';
  if (p.type === 'entry') {
    return `${emoji} <b>${lado}</b> ${sym} ${tf}\nPreço: ${p.price}\nOrigem: ${p.source || 'robo'}\nGradiente: ${p.gradient || '--'}`;
  }
  if (p.type === 'close') {
    const res = Number(p.total || 0).toFixed(2);
    const r = Number(p.r || 0).toFixed(2);
    const icon = Number(p.total) >= 0 ? '✅' : '❌';
    return `${icon} <b>FECHOU ${lado}</b> ${sym} ${tf}\nMotivo: ${p.motivo || '--'}\nEntrada: ${p.entry} → Saída: ${p.exit}\nResultado: ${res} pts (${r}R)`;
  }
  if (p.text) return String(p.text);
  return `📡 ${sym} ${tf}: ${JSON.stringify(p)}`;
}

const COMANDOS = {
  '/start': () => '🤖 <b>ATLAS Telegram Bridge</b>\nComandos:\n/status — config e último alerta\n/config — config completa\n/set &lt;chave&gt; &lt;valor&gt; — altera config\n/help — esta ajuda',
  '/help': () => COMANDOS['/start'](),
  '/status': () => {
    const la = LAST_ALERT ? `\nÚltimo alerta: ${LAST_ALERT.type} ${LAST_ALERT.side === 1 ? 'COMPRA' : 'VENDA'} ${LAST_ALERT.symbol || ''} @ ${LAST_ALERT.price || LAST_ALERT.exit || ''}` : '\nSem alertas ainda.';
    return `⚙️ <b>Config</b>\nativo=${CONFIG.ativo} tf=${CONFIG.tf} sinal=${CONFIG.sinal} limiar=${CONFIG.limiar}\nmodo=${CONFIG.modo} alvos=${CONFIG.alvos} hedge=${CONFIG.hedge}\nalertas=${CONFIG.telegramAlerts}${la}`;
  },
  '/config': () => '📋 <b>Config completa</b>\n<pre>' + JSON.stringify(CONFIG, null, 2) + '</pre>'
};

function handleSet(args) {
  if (args.length < 2) return 'Uso: /set &lt;chave&gt; &lt;valor&gt;\nEx: /set tf 15m  |  /set sinal quantum  |  /set telegramAlerts false';
  const key = args[0];
  const raw = args.slice(1).join(' ');
  if (!(key in CONFIG)) return `Chave desconhecida: ${key}\nUse /config para ver as chaves.`;
  let val = raw;
  if (raw === 'true') val = true;
  else if (raw === 'false') val = false;
  else if (!isNaN(Number(raw)) && raw.trim() !== '') val = Number(raw);
  CONFIG[key] = val;
  salvarConfig(CONFIG);
  return `✅ ${key} = ${JSON.stringify(val)}\n(robô web sincroniza ao recarregar ou no próximo /sync)`;
}

async function handleTelegramUpdate(upd) {
  const msg = upd.message || upd.edited_message;
  if (!msg || !msg.text) return;
  const text = msg.text.trim();
  const parts = text.split(/\s+/);
  const cmd = parts[0].split('@')[0].toLowerCase();
  let reply;
  if (cmd === '/set') reply = handleSet(parts.slice(1));
  else if (COMANDOS[cmd]) reply = COMANDOS[cmd]();
  else reply = 'Não entendi. Use /help para ver os comandos.\nDica: /set &lt;chave&gt; &lt;valor&gt; para editar config.';
  await tgSend(reply);
}

const server = http.createServer(async (req, res) => {
  // CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,x-atlas-secret' });
    return res.end();
  }
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, ts: Date.now() });

  if (req.method === 'GET' && url.pathname === '/config') {
    if (!autorizado(req)) return json(res, 401, { ok: false, error: 'unauthorized' });
    return json(res, 200, { ok: true, config: CONFIG });
  }

  if (req.method === 'POST' && url.pathname === '/config') {
    if (!autorizado(req)) return json(res, 401, { ok: false, error: 'unauthorized' });
    const body = await lerBody(req);
    if (body && typeof body === 'object' && !body.raw) {
      CONFIG = { ...CONFIG, ...body };
      salvarConfig(CONFIG);
      return json(res, 200, { ok: true, config: CONFIG });
    }
    return json(res, 400, { ok: false, error: 'invalid body' });
  }

  if (req.method === 'POST' && url.pathname === '/alert') {
    if (!autorizado(req)) return json(res, 401, { ok: false, error: 'unauthorized' });
    const body = await lerBody(req);
    LAST_ALERT = body;
    const text = formatarAlerta(body || {});
    log('alerta:', text.replace(/\n/g, ' | '));
    const r = await tgSend(text);
    return json(res, 200, { ok: true, telegram: r });
  }

  if (req.method === 'POST' && (url.pathname === '/telegram/webhook' || url.pathname === '/webhook')) {
    const body = await lerBody(req);
    // Telegram envia { update_id, message: {...} }
    if (body && body.update_id) await handleTelegramUpdate(body);
    return json(res, 200, { ok: true });
  }

  // 404
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
});

server.listen(PORT, () => log(`rodando em http://127.0.0.1:${PORT}`));
log('token:', TOKEN ? 'configurado' : 'AUSENTE (defina TELEGRAM_BOT_TOKEN)');
log('chat_id:', CHAT_ID || 'AUSENTE (defina TELEGRAM_CHAT_ID)');
log('config:', CONFIG_FILE);
