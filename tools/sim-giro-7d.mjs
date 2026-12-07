// Simulador de giro sobre candles reais dos últimos 7 dias.
//
// Pergunta: o giro (duas pernas opostas, com redistribuição de lotes) tem
// vantagem sobre o modelo unidirecional? Mede nos mesmos candles, mesma janela
// e com a taxa da corretora dentro, em R.
//
// Modelos:
//   A simples     uma perna no sentido do sinal, stop 1R, alvo 2R.
//   B espelhado   compra e venda no mesmo preço, 50/50, stop 1R e alvo 2R cada.
//                 Se o preço sai 2R num lado: +2R na vencedora e -1R na morta.
//                 Se o preço lateraliza e bate os dois stops: -2R.
//   C giro        igual ao espelhado, mas quando uma perna chega a +1R ela
//                 realiza metade e essa metade abre uma perna nova do lado
//                 oposto naquele preço (o "dar um head" na posição contrária).
//                 Limite de 2 redistribuições por ciclo.
//   D contrato    a mentalidade atual do robô, rodada no motor de verdade:
//                 atlas-ui/robo-ciclos.js com DOM falso, um contrato por vez,
//                 unidirecional pela EMA 200 (1m + 5m + o tempo do painel),
//                 stop 1 ATR, corte na invalidação da perna do fibo e alvo no
//                 fibo automático. Sem escada de travas.
//                 A/B/C são reimplementações deste arquivo; D é o próprio robô.
//
// Entrada: cruzamento EMA8 x EMA16 com RSI (>55 compra, <45 venda) — a regra
// documentada no robô. Uma posição por vez no modelo A; no B/C o ciclo fecha
// quando todas as pernas fecharam.
//
// Ciclo que não fechou até o fim da série é marcado como ABERTO e fica fora da
// estatística: marcá-lo a mercado era o que fazia o 4h oscilar entre 0% e 100%.
//
// Uso: node tools/sim-giro-7d.mjs [dias] [taxaPctPorLado]

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const DIAS = Number(process.argv[2] || 7);
const TAXA = Number(process.argv[3] || 0.1) / 100;   // 0,1% por lado (taker)
const TFS = ['5m', '15m', '1h', '4h'];
const PONTE = process.env.PONTE || 'https://vectra-velas.onrender.com';
const SYM = process.env.SYM || 'BTCUSDT';
const CACHE = join(process.cwd(), '.cache-velas');
const CACHE_MS = 10 * 60 * 1000;

// ── indicadores ──────────────────────────────────────────────────────────
function ema(src, len) {
  const k = 2 / (len + 1), out = new Array(src.length).fill(null);
  let prev = null;
  for (let i = 0; i < src.length; i++) {
    if (!isFinite(src[i])) continue;
    prev = prev == null ? src[i] : src[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}
function rsi(src, len = 14) {
  const out = new Array(src.length).fill(null);
  let g = 0, p = 0;
  for (let i = 1; i < src.length; i++) {
    const d = src[i] - src[i - 1];
    const up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= len) { g += up; p += dn; if (i === len) { g /= len; p /= len; out[i] = 100 - 100 / (1 + g / (p || 1e-12)); } continue; }
    g = (g * (len - 1) + up) / len;
    p = (p * (len - 1) + dn) / len;
    out[i] = 100 - 100 / (1 + g / (p || 1e-12));
  }
  return out;
}
function atr(v, len = 14) {
  const n = v.length, tr = new Array(n).fill(null), out = new Array(n).fill(null);
  for (let i = 1; i < n; i++) {
    tr[i] = Math.max(v[i].h - v[i].l, Math.abs(v[i].h - v[i - 1].c), Math.abs(v[i].l - v[i - 1].c));
  }
  let prev = null;
  for (let i = 1; i < n; i++) {
    if (tr[i] == null || i < len) continue;
    if (prev == null) {
      let s = 0; for (let j = i - len + 1; j <= i; j++) s += tr[j] || 0;
      prev = s / len;
    } else prev = (prev * (len - 1) + tr[i]) / len;
    out[i] = prev;
  }
  return out;
}

// ── dados (com cache em disco) ───────────────────────────────────────────
async function lerCache(tf) {
  try {
    const arq = join(CACHE, `${SYM}-${tf}.json`);
    const st = await import('node:fs').then(fs => fs.promises.stat(arq));
    if (Date.now() - st.mtimeMs > CACHE_MS) return null;
    return JSON.parse(await readFile(arq, 'utf8'));
  } catch (e) { return null; }
}
async function gravarCache(tf, v) {
  try { await mkdir(CACHE, { recursive: true }); await writeFile(join(CACHE, `${SYM}-${tf}.json`), JSON.stringify(v)); } catch (e) {}
}
async function velas(tf) {
  const cache = await lerCache(tf);
  if (cache) return cache;
  // /velas costuma travar em alguns tempos; /pacote é o espelho que responde
  const rotas = [`${PONTE}/velas?sym=${SYM}&tf=${tf}&alvo=1400`, `${PONTE}/pacote?sym=${SYM}&tf=${tf}&alvo=1400`];
  let j = null, ultimo = null;
  for (const url of rotas) {
    for (let tent = 1; tent <= 2 && !j; tent++) {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(75000) });
        if (r.ok) { j = await r.json(); break; }
        ultimo = new Error('HTTP ' + r.status);
      } catch (e) { ultimo = e; }
      await new Promise(s => setTimeout(s, 1500 * tent));
    }
    if (j) break;
  }
  if (!j) throw ultimo || new Error('sem resposta');
  const arr = Array.isArray(j) ? j : j.velas || [];
  const v = arr.map(c => Array.isArray(c)
    ? { t: Number(c[0]), o: Number(c[1]), c: Number(c[2]), h: Number(c[3]), l: Number(c[4]), v: Number(c[5] || 0) }
    : { t: Number(c.time), o: Number(c.open), c: Number(c.close), h: Number(c.high), l: Number(c.low), v: Number(c.volume || 0) })
    .filter(x => isFinite(x.t) && isFinite(x.c) && x.h >= x.l)
    .sort((a, b) => a.t - b.t);
  await gravarCache(tf, v);
  return v;
}

// 4h: a fonte trava nesse tempo. Deriva de 4 velas de 1h (OHLCV agregado).
function agregar(v, fator) {
  const out = [];
  for (let i = 0; i + fator <= v.length; i += fator) {
    const g = v.slice(i, i + fator);
    out.push({
      t: g[0].t, o: g[0].o,
      c: g[g.length - 1].c,
      h: Math.max(...g.map(x => x.h)),
      l: Math.min(...g.map(x => x.l)),
      v: g.reduce((s, x) => s + x.v, 0)
    });
  }
  return out;
}

// ── motores ──────────────────────────────────────────────────────────────
function cicloSimples(v, i, lado, R, taxaR) {
  const ent = v[i].c;
  const stop = ent - lado * R;
  const alvo = ent + lado * 2 * R;
  for (let j = i + 1; j < v.length; j++) {
    const bateuStop = lado === 1 ? v[j].l <= stop : v[j].h >= stop;
    const bateuAlvo = lado === 1 ? v[j].h >= alvo : v[j].l <= alvo;
    // ordem conservadora: stop antes do alvo quando os dois cabem na vela
    if (bateuStop) return { r: -1 - taxaR * 2, j, fechado: true };
    if (bateuAlvo) return { r: 2 - taxaR * 2, j, fechado: true };
  }
  return { r: 0, j: v.length - 1, fechado: false };
}

function cicloEspelhado(v, i, R, taxaR) {
  const ent = v[i].c;
  const legs = [
    { lado: 1, tam: 0.5, stop: ent - R, alvo: ent + 2 * R, r: 0, aberta: true },
    { lado: -1, tam: 0.5, stop: ent + R, alvo: ent - 2 * R, r: 0, aberta: true }
  ];
  let fim = i, fechado = false;
  for (let j = i + 1; j < v.length; j++) {
    fim = j;
    for (const L of legs) {
      if (!L.aberta) continue;
      const stop = L.lado === 1 ? v[j].l <= L.stop : v[j].h >= L.stop;
      const alvo = L.lado === 1 ? v[j].h >= L.alvo : v[j].l <= L.alvo;
      if (stop) { L.r += L.tam * (-1 - taxaR * 2); L.aberta = false; }
      else if (alvo) { L.r += L.tam * (2 - taxaR * 2); L.aberta = false; }
    }
    if (legs.every(L => !L.aberta)) { fechado = true; break; }
  }
  return { r: legs.reduce((s, L) => s + L.r, 0), j: fim, fechado };
}

function cicloGiro(v, i, R, taxaR, maxHead) {
  const ent = v[i].c;
  let nHead = 0, fim = i, fechado = false;
  const legs = [
    { lado: 1, tam: 0.5, stop: ent - R, alvo: ent + 2 * R, r: 0, aberta: true, head: false },
    { lado: -1, tam: 0.5, stop: ent + R, alvo: ent - 2 * R, r: 0, aberta: true, head: false }
  ];
  for (let j = i + 1; j < v.length; j++) {
    fim = j;
    const novas = [];
    for (const L of legs) {
      if (!L.aberta) continue;
      const precoHead = L.lado === 1 ? L.alvo - R : L.alvo + R;   // +1R
      const bateuStop = L.lado === 1 ? v[j].l <= L.stop : v[j].h >= L.stop;
      const bateuAlvo = L.lado === 1 ? v[j].h >= L.alvo : v[j].l <= L.alvo;
      const bateuHead = L.lado === 1 ? v[j].h >= precoHead : v[j].l <= precoHead;
      if (bateuStop) { L.r += L.tam * (-1 - taxaR * 2); L.aberta = false; continue; }
      if (bateuAlvo) { L.r += L.tam * (2 - taxaR * 2); L.aberta = false; continue; }
      if (bateuHead && !L.head && nHead < maxHead) {
        // realiza metade no +1R e joga essa metade numa perna nova do lado oposto
        const metade = L.tam / 2;
        L.r += metade * (1 - taxaR * 2);
        L.tam -= metade;
        L.head = true;
        nHead++;
        const p = precoHead;
        novas.push({ lado: -L.lado, tam: metade, stop: p + L.lado * R, alvo: p - L.lado * 2 * R, r: 0, aberta: true, head: false });
      }
    }
    legs.push(...novas);
    if (legs.every(L => !L.aberta)) { fechado = true; break; }
  }
  return { r: legs.reduce((s, L) => s + L.r, 0), j: fim, fechado, head: nHead };
}

// ── modelo D: o contrato do robô, no motor de verdade ────────────────────
// Carrega atlas-ui/robo-ciclos.js no Node com DOM falso e roda a série vela a
// vela, como a aba Ciclos. Os alvos e o corte vêm de atlas-ui/core/fibonacci.js
// (injetado em estado.fiboMod, porque o import dinâmico não resolve fora do
// navegador). Os tempos do regime EMA 200 saem do cache em disco, sem rede.
function noFalso() {
  const alvo = function () {};
  return new Proxy(alvo, {
    get(_, p) {
      if (p === 'style') return new Proxy({}, { get: () => '', set: () => true });
      if (p === 'classList') return { add() {}, remove() {}, toggle() {}, contains: () => false };
      if (p === 'dataset') return {};
      if (p === Symbol.toPrimitive) return () => '';
      if (p === 'value' || p === 'textContent' || p === 'innerHTML') return '';
      return alvo.proxy || (alvo.proxy = noFalso());
    },
    set() { return true; },
    apply() { return alvo.proxy || (alvo.proxy = noFalso()); }
  });
}
const docFalso = {
  readyState: 'complete', addEventListener() {},
  getElementById: id => (id === 'robo-ciclos-card' ? null : noFalso()),
  querySelector: () => noFalso(), querySelectorAll: () => [],
  createElement: () => noFalso(), head: { appendChild() {} }, body: { appendChild() {} }
};
const winFalso = { document: docFalso, setTimeout, setInterval, clearInterval, clearTimeout, fetch: (...a) => fetch(...a) };
const series = {};   // tf -> velas no formato do motor
winFalso.fetchCandles = async (sym, tf) => series[tf] || [];
const comoMotor = lista => (lista || []).map(x => ({
  time: Number(x.t), open: Number(x.o), high: Number(x.h), low: Number(x.l),
  close: Number(x.c), volume: Number(x.v || 0)
}));

let motorPromessa = null;
function carregarMotor() {
  if (motorPromessa) return motorPromessa;
  motorPromessa = (async () => {
    const src = await readFile(join(process.cwd(), 'atlas-ui/robo-ciclos.js'), 'utf8');
    new Function('window', 'document', 'localStorage', 'LightweightCharts', 'fetch', src)(
      winFalso, docFalso, undefined, undefined, (...a) => fetch(...a));
    const R = winFalso.RoboCiclos;
    await new Promise(r => setTimeout(r, 150));
    // padrão do papel: um contrato, sem escada e sem contra-ordem. As pernas
    // continuam no motor e voltam por env, como no sim-halving — é assim que
    // se compara a escada com o contrato único sem mexer no padrão.
    Object.assign(R.config, {
      ativo: SYM, lote: 0.01, sinal: 'emasmtf', filtro: 'base',
      direcao: process.env.DIRECAO || 'unidirecional', alvos: 'fibo', cortePerda: 'auto',
      travaModo: process.env.TRAVA || 'nenhuma',
      hedge: process.env.PROTECAO || 'nada',
      rearmarTravas: Number(process.env.REARME || 0),
      alvoTrava: Number(process.env.ALVO_TRAVA || 0.75),
      consenso: process.env.CONSENSO || 'maioria'
    });
    try { R.estado.fiboMod = await import('../atlas-ui/core/fibonacci.js'); } catch (e) { /* alvo cai no ATR */ }
    return R;
  })();
  return motorPromessa;
}

async function contratoDaJanela(v, corteGlobal, tf) {
  let R;
  try { R = await carregarMotor(); } catch (e) { return null; }
  R.config.tf = tf;
  series[tf] = comoMotor(v);
  // outros tempos: só o que já está em disco (o regime não espera rede)
  for (const outro of ['1m', '5m', '15m', '1h', '4h']) {
    if (outro === tf) continue;
    let c = null;
    try { c = await lerCache(outro); } catch (e) { c = null; }
    series[outro] = Array.isArray(c) ? comoMotor(c) : [];
  }
  await R.preparar(comoMotor(v));
  const total = R.estado.velas.length;
  for (let i = 0; i < total; i++) R.passo(true);

  const ciclos = R.estado.teste.ciclos.filter(c => R.estado.velas[c.i].time >= corteGlobal);
  const rs = [];
  let liquidoR = 0;
  const motivos = {};
  for (const c of ciclos) {
    const riscoLote = c.risco * c.tamanho;
    if (!(riscoLote > 0)) continue;
    rs.push({ r: c.total / riscoLote, fechado: true, j: c.saida });
    liquidoR += (c.total - R.custoCiclo(c)) / riscoLote;
    motivos[c.motivo] = (motivos[c.motivo] || 0) + 1;
  }
  const st = stats(rs);
  // posição viva no fim da série: marcada como aberta, fora da estatística
  st.abertos = R.estado.teste.pos ? 1 : 0;
  const txt = Object.keys(motivos).map(k => k + ' ' + motivos[k]).join(' · ') || 'nenhum';
  return { stats: st, liquidoR: +liquidoR.toFixed(2), motivos: txt,
           tempos: R.estado.regime ? R.estado.regime.tempos : 0 };
}

// ── execução por timeframe ───────────────────────────────────────────────
function rodar(v, corte) {
  const cl = v.map(x => x.c);
  const e8 = ema(cl, 8), e16 = ema(cl, 16), r = rsi(cl, 14), a = atr(v, 14);
  const res = { simples: [], espelhado: [], giro: [] };
  let i = Math.max(20, Math.max(0, v.findIndex(x => x.t >= corte)));
  while (i < v.length - 2) {
    if (e8[i] == null || e16[i] == null || r[i] == null || a[i] == null || e8[i - 1] == null) { i++; continue; }
    const cruzouAlta = e8[i - 1] <= e16[i - 1] && e8[i] > e16[i];
    const cruzouBaixa = e8[i - 1] >= e16[i - 1] && e8[i] < e16[i];
    const lado = cruzouAlta && r[i] > 55 ? 1 : cruzouBaixa && r[i] < 45 ? -1 : 0;
    if (!lado) { i++; continue; }
    const R = a[i];
    const taxaR = R > 0 ? (TAXA * v[i].c) / R : 0;   // taxa de um lado, em R
    const s = cicloSimples(v, i, lado, R, taxaR);
    const e = cicloEspelhado(v, i, R, taxaR);
    const g = cicloGiro(v, i, R, taxaR, 2);
    res.simples.push(s); res.espelhado.push(e); res.giro.push(g);
    i = Math.max(s.j, e.j, g.j) + 1;   // não sobrepõe ciclos
  }
  return res;
}

function stats(rs) {
  const arr = rs.filter(x => x.fechado).map(x => x.r);
  const abertos = rs.length - arr.length;
  if (!arr.length) return { n: 0, abertos };
  const soma = arr.reduce((s, x) => s + x, 0);
  const acertos = arr.filter(x => x > 0).length;
  let pico = 0, eq = 0, dd = 0;
  for (const x of arr) { eq += x; if (eq > pico) pico = eq; if (pico - eq > dd) dd = pico - eq; }
  return {
    n: arr.length, abertos,
    acerto: +(acertos / arr.length * 100).toFixed(1),
    somaR: +soma.toFixed(2),
    evR: +(soma / arr.length).toFixed(3),
    ddR: +dd.toFixed(2),
    pior: +Math.min(...arr).toFixed(2),
    melhor: +Math.max(...arr).toFixed(2)
  };
}

const fmt = (o) => o.n
  ? `${String(o.n).padStart(3)} ciclos · acerto ${String(o.acerto).padStart(5)}% · soma ${String(o.somaR).padStart(7)}R · EV ${String(o.evR).padStart(6)}R · DD ${String(o.ddR).padStart(5)}R` +
    (o.abertos ? `  (+${o.abertos} aberto no fim)` : '')
  : 'sem ciclos fechados' + (o.abertos ? ` (${o.abertos} aberto)` : '');

console.log(`\nGIRO · ${SYM} · janela de ${DIAS} dias · taxa ${(TAXA * 100).toFixed(2)}% por lado\n`);
const corteGlobal = Math.floor(Date.now() / 1000) - DIAS * 86400;
const linhas = [];

for (const tf of TFS) {
  let v, origem = tf;
  try { v = await velas(tf); }
  catch (e) {
    if (tf === '4h') {
      try { const base = await velas('1h'); v = agregar(base, 4); origem = '1h×4'; }
      catch (e2) { console.log(`${tf}: falha ao ler velas (${e.message})`); continue; }
    } else { console.log(`${tf}: falha ao ler velas (${e.message})`); continue; }
  }
  if (!v || v.length < 60) { console.log(`${tf}: série curta (${v ? v.length : 0})`); continue; }
  const dentro = v.filter(x => x.t >= corteGlobal);
  if (dentro.length < 10) { console.log(`${tf}: só ${dentro.length} velas dentro da janela — insuficiente`); continue; }
  const res = rodar(v, corteGlobal);
  const janela = {
    de: new Date(dentro[0].t * 1000).toISOString().slice(0, 16).replace('T', ' '),
    ate: new Date(dentro[dentro.length - 1].t * 1000).toISOString().slice(0, 16).replace('T', ' '),
    velas: dentro.length
  };
  console.log(`${tf}${origem !== tf ? ' (' + origem + ')' : ''}  (${janela.velas} velas · ${janela.de} → ${janela.ate})`);
  const S = stats(res.simples), E = stats(res.espelhado), G = stats(res.giro);
  console.log('  A simples    ' + fmt(S));
  console.log('  B espelhado  ' + fmt(E));
  console.log('  C giro       ' + fmt(G));
  const D = await contratoDaJanela(v, corteGlobal, tf);
  if (D) {
    console.log('  D contrato   ' + fmt(D.stats) + (D.tempos ? '  · EMA 200 em ' + D.tempos + ' tempos' : ''));
    console.log('               motivos: ' + D.motivos + '  · líquido ' + D.liquidoR + 'R (com taxa)');
  } else {
    console.log('  D contrato   motor indisponível');
  }
  console.log('');
  linhas.push({ tf, janela, simples: S, espelhado: E, giro: G, contrato: D ? D.stats : null });
}

// projeção Monte Carlo com o acerto medido (core/giro.js), só com amostra mínima
try {
  const { simular } = await import('../atlas-ui/core/giro.js');
  console.log('PROJEÇÃO — 100 ciclos, risco 2% do equity, spread 0,05R (mediana do equity final, base 100)');
  for (const L of linhas) {
    if (L.simples.n < 8) { console.log(`  ${L.tf}: amostra pequena (${L.simples.n}) — sem projeção`); continue; }
    const p1 = simular({ equity: 100, riscoPct: 2, alvoR: 2, acerto: L.simples.acerto / 100, ciclos: 100, spreadR: 0.05, modo: 'simples', semente: 11 });
    const p2 = simular({ equity: 100, riscoPct: 2, alvoR: 2, acerto: L.espelhado.acerto / 100, ciclos: 100, spreadR: 0.05, modo: 'espelhado', semente: 11 });
    console.log(`  ${L.tf}: simples ${p1.mediana} (ruína ${p1.ruinaPct}%) · espelhado ${p2.mediana} (ruína ${p2.ruinaPct}%)`);
  }
} catch (e) { console.log('projeção indisponível: ' + e.message); }

console.log('\nObs.: 4h em 7 dias tem ~42 velas; o indicador usa o histórico anterior, mas o número de ciclos é pequeno.');
console.log('D contrato: o regime EMA 200 lê só os tempos que estão em .cache-velas (sem rede); "1 tempos" = só o tempo do painel votou.');
console.log('Ciclo que não fechou até a última vela fica fora da estatística (marcado como aberto).\n');
