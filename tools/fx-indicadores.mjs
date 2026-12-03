// QUAL INDICADOR DA LISTA fx AJUDA O ROBÔ? (medição, não palpite)
//
//   node tools/fx-indicadores.mjs [tf]
//
// Roda o motor com a config eleita na validação fora da amostra (base a favor,
// stop vira trava, EMAs MTF) e, para cada ciclo, pergunta a cada indicador da
// lista do painel qual lado ele apontava na entrada. Depois compara o líquido
// dos ciclos em que ele CONFIRMA o lado do robô com o líquido de todos.
// 2024-2025 é a amostra; 2026 é o teste — nada é ajustado em 2026.
//
// Os indicadores são os mesmos da lista fx (INDICATORS_REGISTRY do main.js):
// médias base, Ribbon de 8 EMAs, RSI, StochRSI, MACD, Bollinger, DI+/DI-,
// SuperTrend 2 e 3, Imperial, Neon Rainbow (KAMA 100 + DEMA 21), Golden/Death
// Cross (SMA 50/200), Trampolim (EMA 200 + MA 89), Squeeze (rompimento das
// Bollinger), Liquidez (FVG aberto), Esforço (agressão do volume) e a
// confluência dos 9 votos. Os itens que só desenham (Gradient Candles, alvos
// dinâmicos, desenhos, fibonacci manual, Gann, Elliott, bolhas, scanner RSI)
// não têm lado por vela e ficam de fora por definição — não são voto.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ema, sma, rsi, ribbon, ribbonAlinhamento, kama } from '../atlas-ui/core/indicators.js';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HALVING = Date.UTC(2024, 3, 20) / 1000;
const TF = process.argv[2] || '15m';
const SYM = (process.argv[3] || 'BTCUSDT').toUpperCase();
const LIMIAR = { '15m': 0.5, '1h': 0.6, '4h': 0.7 }[TF] || 0.6;

/* ── DOM falso para o motor carregar fora do navegador ─────────────────── */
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
const doc = {
  readyState: 'complete', addEventListener() {},
  getElementById: id => (id === 'robo-ciclos-card' ? null : noFalso()),
  querySelector: () => noFalso(), querySelectorAll: () => [],
  createElement: () => noFalso(), head: { appendChild() {} }, body: { appendChild() {} }
};
const win = { document: doc, setTimeout, setInterval, clearInterval, clearTimeout, fetch: (...a) => fetch(...a) };

/* ── velas com volume e agressão (o norm do motor descarta as colunas) ─── */
const normaliza = lista => lista.map(c => Array.isArray(c)
  ? { time: Math.floor(Number(c[0]) / 1000), open: +c[1], high: +c[2], low: +c[3], close: +c[4], volume: +c[5], taker: +c[9] }
  : { time: Math.floor(Number(c.time) / 1000), open: +c.open, high: +c.high, low: +c.low, close: +c.close, volume: +(c.volume || 0), taker: +(c.taker || 0) });

async function paginaRede(tf, desde) {
  const fontes = [
    t => `https://fapi.binance.com/fapi/v1/klines?symbol=${SYM}&interval=${tf}&limit=1000&startTime=${t * 1000}`,
    t => `https://vectra-velas.onrender.com/binance?p=%2Ffapi%2Fv1%2Fklines&symbol=${SYM}&interval=${tf}&limit=1000&startTime=${t * 1000}`
  ];
  for (const url of fontes) {
    try {
      const teste = await fetch(url(desde), { cache: 'no-store' });
      if (!teste.ok) continue;
      const j = await teste.json();
      const lista = Array.isArray(j) ? j : (j.velas || null);
      if (!Array.isArray(lista) || !lista.length) continue;
      let todas = normaliza(lista), guarda = 0;
      while (todas.length && guarda++ < 300) {
        const ultima = todas[todas.length - 1].time;
        const r = await fetch(url(ultima + 1), { cache: 'no-store' });
        if (!r.ok) break;
        const d = await r.json();
        const mais = normaliza(Array.isArray(d) ? d : (d.velas || []));
        if (!mais.length || mais[mais.length - 1].time <= ultima) break;
        todas = todas.concat(mais);
      }
      return todas;
    } catch (e) { /* tenta a próxima fonte */ }
  }
  throw new Error('nenhuma fonte de velas respondeu');
}

// cache próprio: os outros testes não guardam volume nem agressão
async function pagina(tf, desde) {
  const arquivo = join(tmpdir(), `vectra-fx-${SYM}-${tf}-${desde}.json`);
  try {
    const salvo = JSON.parse(await readFile(arquivo, 'utf8'));
    if (Array.isArray(salvo) && salvo.length) return salvo;
  } catch (e) { /* sem cache ainda */ }
  const baixado = await paginaRede(tf, desde);
  try { await mkdir(dirname(arquivo), { recursive: true }); await writeFile(arquivo, JSON.stringify(baixado)); } catch (e) {}
  return baixado;
}

const cache = new Map();
win.fetchCandles = async (sym, tf, alvo) => {
  const key = `${sym}-${tf}`;
  if (!cache.has(key)) cache.set(key, await pagina(tf, HALVING));
  const l = cache.get(key);
  return l.slice(Math.max(0, l.length - (alvo || 1500)));
};

/* ── indicadores da lista, nas fórmulas do painel ─────────────────────── */
const atrSimples = (v, p) => {
  const tr = v.map((c, i) => i === 0 ? c.high - c.low
    : Math.max(c.high - c.low, Math.abs(c.high - v[i - 1].close), Math.abs(c.low - v[i - 1].close)));
  return ema(tr, p);
};
const stochCalc = (r, p) => r.map((_, i) => {
  if (i < p - 1 || r[i] == null) return null;
  let ll = Infinity, hh = -Infinity;
  for (let j = 0; j < p; j++) { const v = r[i - j]; if (v == null) return null; if (v < ll) ll = v; if (v > hh) hh = v; }
  return hh === ll ? 50 : (r[i] - ll) / (hh - ll) * 100;
});
const supertrendDir = (v, len, mult) => {
  const atr = atrSimples(v, len), dir = new Array(v.length).fill(0);
  let trend = 1, upper = null, lower = null;
  for (let i = 0; i < v.length; i++) {
    if (atr[i] == null) { dir[i] = 0; continue; }
    const hl2 = (v[i].high + v[i].low) / 2, banda = mult * atr[i];
    const ub = hl2 + banda, lb = hl2 - banda;
    if (trend === 1) { lower = lower == null ? lb : Math.max(lb, lower); upper = ub; }
    else { upper = upper == null ? ub : Math.min(ub, upper); lower = lb; }
    if (trend === 1 && v[i].close < lower) { trend = -1; upper = ub; }
    else if (trend === -1 && v[i].close > upper) { trend = 1; lower = lb; }
    dir[i] = trend;
  }
  return dir;
};
const diSeries = (v, len) => {
  const k = 1 / len, diP = new Array(v.length).fill(0), diM = new Array(v.length).fill(0);
  let sp = 0, sm = 0, tr = 0;
  for (let i = 1; i < v.length; i++) {
    const up = v[i].high - v[i - 1].high, dn = v[i - 1].low - v[i].low;
    const dm = up > dn && up > 0 ? up : 0, dd = dn > up && dn > 0 ? dn : 0;
    const trv = Math.max(v[i].high - v[i].low, Math.abs(v[i].high - v[i - 1].close), Math.abs(v[i].low - v[i - 1].close));
    sp = sp * (1 - k) + dm * k; sm = sm * (1 - k) + dd * k; tr = tr * (1 - k) + trv * k;
    diP[i] = tr > 0 ? sp / tr * 100 : 0; diM[i] = tr > 0 ? sm / tr * 100 : 0;
  }
  return { diP, diM };
};
const bbPctB = (cl, len, mult) => {
  const mid = sma(cl, len), out = new Array(cl.length).fill(null);
  for (let i = len - 1; i < cl.length; i++) {
    if (mid[i] == null) continue;
    let acc = 0;
    for (let j = 0; j < len; j++) { const d = cl[i - j] - mid[i]; acc += d * d; }
    const dp = Math.sqrt(acc / len) * mult, sup = mid[i] + dp, inf = mid[i] - dp;
    out[i] = sup > inf ? (cl[i] - inf) / (sup - inf) : 0.5;
  }
  return out;
};
const dema = (src, len) => { const a = ema(src, len), b = ema(a.map(x => x == null ? 0 : x), len); return a.map((x, i) => x - (b[i] - x)); };
// FVG: o último gap aberto e ainda não preenchido dá o lado da liquidez
const fvgDir = v => {
  const dir = new Array(v.length).fill(0);
  let aberto = null;
  for (let i = 2; i < v.length; i++) {
    if (v[i].low > v[i - 2].high) aberto = { lado: 1, piso: v[i - 2].high, teto: v[i].low };
    else if (v[i].high < v[i - 2].low) aberto = { lado: -1, piso: v[i].high, teto: v[i - 2].low };
    if (aberto && ((aberto.lado === 1 && v[i].close < aberto.piso) || (aberto.lado === -1 && v[i].close > aberto.teto))) aberto = null;
    dir[i] = aberto ? aberto.lado : 0;
  }
  return dir;
};

/* ── motor ────────────────────────────────────────────────────────────── */
const src = await readFile(resolve(RAIZ, 'atlas-ui/robo-ciclos.js'), 'utf8');
new Function('window', 'document', 'localStorage', 'LightweightCharts', 'fetch', src)(
  win, doc, undefined, undefined, (...a) => fetch(...a));
const R = win.RoboCiclos;
await new Promise(r => setTimeout(r, 150));
Object.assign(R.config, {
  ativo: SYM, tf: TF, alvos: 'atr', filtro: 'base', hedge: 'auto', sinal: 'emasmtf',
  lote: 0.01, rearmes: 4, limiar: LIMIAR, alvoTrava: 0.75, corte: 0
});

const velas = (await pagina(TF, HALVING)).filter(c => c.time >= HALVING);
await R.preparar(velas);
const n = R.estado.velas.length;
for (let i = 0; i < n; i++) R.passo(true);
const ciclos = R.estado.teste.ciclos;
const ind = R.estado.ind;

const cl = velas.map(c => c.close);
const e8 = ema(cl, 8), e16 = ema(cl, 16), e55 = ema(cl, 55), e200 = ema(cl, 200);
const m56 = sma(cl, 56), m89 = sma(cl, 89), e98 = ema(cl, 98);
const r14 = rsi(cl, 14);
const stoch = stochCalc(r14, 14);
const kLinha = sma(stoch.map(v => v == null ? 50 : v), 3), dLinha = sma(kLinha.map(v => v == null ? 50 : v), 3);
const e12 = ema(cl, 12), e26 = ema(cl, 26);
const macd = cl.map((_, i) => e12[i] - e26[i]), macdSig = ema(macd, 9);
const bb = bbPctB(cl, 20, 2);
const di = diSeries(velas, 14);
const st2 = supertrendDir(velas, 14, 2), st3 = supertrendDir(velas, 14, 3);
const kama100 = kama(cl, 100), dema21 = dema(cl, 21);
const m50 = sma(cl, 50), m20 = sma(cl, 20);
const atr14 = atrSimples(velas, 14);
const fvg = fvgDir(velas);

/* ── CVD INSTITUCIONAL: fluxo agressor acumulado e sua divergência ────── */
// delta da vela = volume comprador agressor - vendedor (taker x 2 - volume,
// a mesma conta de "Esforço" da lista fx); o CVD é a soma corrida. O valor
// absoluto não diz nada: valem a inclinação e a divergência contra o preço.
const delta = velas.map(c => (c.volume && c.taker) ? c.taker * 2 - c.volume : 0);
const cvd = (() => { let a = 0; return delta.map(d => (a += d)); })();
const mediaMovel = (a, n) => {
  const o = new Array(a.length).fill(null); let s = 0;
  for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) o[i] = s / n; }
  return o;
};
const desvioMovel = (a, n, med) => a.map((_, i) => {
  if (i < n - 1 || med[i] == null) return null;
  let acc = 0;
  for (let j = 0; j < n; j++) { const d = a[i - j] - med[i]; acc += d * d; }
  return Math.sqrt(acc / n);
});
const deltaMedia = mediaMovel(delta, 20), deltaDesvio = desvioMovel(delta, 20, deltaMedia);

/* ── EFFORT OSCILLATOR (o real do painel): eff = volume/volMa20, res = range/atr14,
   osc = dir*eff*res. Clímax quando |osc|>=mult; absorção quando eff>=a && res<=b. ── */
const volMa20 = mediaMovel(velas.map(c => c.volume || 0), 20);
const effArr = velas.map((c, i) => (volMa20[i] && volMa20[i] > 0) ? (c.volume || 0) / volMa20[i] : 1);
const resArr = velas.map((c, i) => (atr14[i] && atr14[i] > 0) ? (c.high - c.low) / atr14[i] : 1);
const oscArr = velas.map((c, i) => (c.close >= c.open ? 1 : -1) * effArr[i] * resArr[i]);

let dirImperial = null;
try {
  const mod = await import(pathToFileURL(resolve(RAIZ, 'atlas-ui/core/imperial.js')).href);
  const r = mod.imperial(velas);
  dirImperial = r && r.series && Array.isArray(r.series.dir) ? r.series.dir : null;
} catch (e) { dirImperial = null; }

// votos da lista fx, vela por vela (+1 compra, -1 venda, 0 sem lado)
const votos = [
  ['Médias base (pilha 8/16/55/56/89/98/200)', i => ribbonAlinhamento([e8, e16, e55, m56, m89, e98, e200], i)],
  ['Ribbon 8 EMAs (8..233)', i => ribbonAlinhamento(ribbon(cl), i)],
  ['RSI 14 (55/45)', i => r14[i] == null ? 0 : r14[i] > 55 ? 1 : r14[i] < 45 ? -1 : 0],
  ['StochRSI (K x D)', i => kLinha[i] == null || dLinha[i] == null ? 0 : kLinha[i] > dLinha[i] ? 1 : -1],
  ['MACD (12/26/9)', i => macd[i] > macdSig[i] ? 1 : macd[i] < macdSig[i] ? -1 : 0],
  ['Bollinger %B (20,2)', i => bb[i] == null ? 0 : bb[i] > 0.55 ? 1 : bb[i] < 0.45 ? -1 : 0],
  ['DI+ / DI- (14)', i => di.diP[i] > di.diM[i] ? 1 : di.diP[i] < di.diM[i] ? -1 : 0],
  ['SuperTrend ATR 14x2', i => st2[i]],
  ['SuperTrend ATR 14x3', i => st3[i]],
  ['Imperial (ZEMA 14 + KAMA 21)', i => dirImperial && dirImperial[i] ? dirImperial[i] : 0],
  ['Neon Rainbow (KAMA 100 x DEMA 21)', i => kama100[i] == null || dema21[i] == null ? 0 : kama100[i] > dema21[i] ? 1 : -1],
  ['Golden/Death Cross (SMA 50/200)', i => m50[i] == null || e200[i] == null ? 0 : m50[i] > e200[i] ? 1 : -1],
  ['Trampolim (EMA 200 + MA 89)', i => e200[i] == null || m89[i] == null ? 0 : cl[i] > e200[i] && cl[i] > m89[i] ? 1 : cl[i] < e200[i] && cl[i] < m89[i] ? -1 : 0],
  ['Squeeze (rompimento Bollinger)', i => {
    if (m20[i] == null || atr14[i] == null) return 0;
    let acc = 0;
    for (let j = 0; j < 20; j++) { const d = cl[i - j] - m20[i]; acc += d * d; }
    const dp = Math.sqrt(acc / 20) * 2;
    if (dp * 2 > 1.5 * atr14[i] * 1.2) return 0;   // sem compressão, sem sinal
    return cl[i] > m20[i] + dp ? 1 : cl[i] < m20[i] - dp ? -1 : 0;
  }],
  ['Liquidez (FVG aberto)', i => fvg[i]],
  ['Esforço (agressão do volume)', i => {
    const v = velas[i];
    if (!v.volume || !v.taker) return 0;
    const delta = (v.taker * 2 - v.volume) / v.volume;
    return delta > 0.05 ? 1 : delta < -0.05 ? -1 : 0;
  }],
  ['Effort Osc — Clímax |osc|>=2.0', i => Math.abs(oscArr[i]) >= 2.0 ? (oscArr[i] > 0 ? 1 : -1) : 0],
  ['Effort Osc — Clímax |osc|>=2.5', i => Math.abs(oscArr[i]) >= 2.5 ? (oscArr[i] > 0 ? 1 : -1) : 0],
  ['Effort Osc — Clímax |osc|>=3.0', i => Math.abs(oscArr[i]) >= 3.0 ? (oscArr[i] > 0 ? 1 : -1) : 0],
  ['Effort Osc — Clímax |osc|>=3.5', i => Math.abs(oscArr[i]) >= 3.5 ? (oscArr[i] > 0 ? 1 : -1) : 0],
  ['Effort Osc — Clímax |osc|>=4.0', i => Math.abs(oscArr[i]) >= 4.0 ? (oscArr[i] > 0 ? 1 : -1) : 0],
  ['Effort Osc — Direção (osc>0)', i => oscArr[i] > 0 ? 1 : oscArr[i] < 0 ? -1 : 0],
  ['Effort Osc — Absorção eff>=1.5 res<=0.8', i => (effArr[i] >= 1.5 && resArr[i] <= 0.8) ? (velas[i].close >= velas[i].open ? -1 : 1) : 0],
  ['Effort Osc — Absorção eff>=1.8 res<=0.8', i => (effArr[i] >= 1.8 && resArr[i] <= 0.8) ? (velas[i].close >= velas[i].open ? -1 : 1) : 0],
  ['Effort Osc — Absorção eff>=2.0 res<=0.8', i => (effArr[i] >= 2.0 && resArr[i] <= 0.8) ? (velas[i].close >= velas[i].open ? -1 : 1) : 0],
  ['Effort Osc — Absorção eff>=1.8 res<=0.6', i => (effArr[i] >= 1.8 && resArr[i] <= 0.6) ? (velas[i].close >= velas[i].open ? -1 : 1) : 0],
  ['ADX >= 20 com lado do DI', i => {
    const a = ind.adx ? ind.adx[i] : null;
    if (a == null || a < 20) return 0;
    return ind.dmais[i] > ind.dmenos[i] ? 1 : ind.dmais[i] < ind.dmenos[i] ? -1 : 0;
  }],
  ['CVD institucional (inclinação de 20 velas)', i => {
    if (i < 20 || !velas[i].volume) return 0;
    const d = cvd[i] - cvd[i - 20];
    return d > 0 ? 1 : d < 0 ? -1 : 0;
  }],
  ['CVD inclinação 10v', i => {
    if (i < 10 || !velas[i].volume) return 0;
    const d = cvd[i] - cvd[i - 10];
    return d > 0 ? 1 : d < 0 ? -1 : 0;
  }],
  ['CVD inclinação 30v', i => {
    if (i < 30 || !velas[i].volume) return 0;
    const d = cvd[i] - cvd[i - 30];
    return d > 0 ? 1 : d < 0 ? -1 : 0;
  }],
  ['CVD inclinação 40v', i => {
    if (i < 40 || !velas[i].volume) return 0;
    const d = cvd[i] - cvd[i - 40];
    return d > 0 ? 1 : d < 0 ? -1 : 0;
  }],
  ['CVD inclinação 60v', i => {
    if (i < 60 || !velas[i].volume) return 0;
    const d = cvd[i] - cvd[i - 60];
    return d > 0 ? 1 : d < 0 ? -1 : 0;
  }],
  ['CVD divergência (preço x fluxo, 60 velas)', i => {
    // mesma leitura do painel: metade recente contra a metade anterior
    const nJan = 60; if (i < nJan) return 0;
    const de = i - nJan, meio = de + nJan / 2;
    let maxP1 = -Infinity, maxP2 = -Infinity, minP1 = Infinity, minP2 = Infinity;
    let maxC1 = -Infinity, maxC2 = -Infinity, minC1 = Infinity, minC2 = Infinity;
    for (let j = de; j < i; j++) {
      const a = j < meio;
      if (velas[j].high > (a ? maxP1 : maxP2)) { if (a) maxP1 = velas[j].high; else maxP2 = velas[j].high; }
      if (velas[j].low < (a ? minP1 : minP2)) { if (a) minP1 = velas[j].low; else minP2 = velas[j].low; }
      if (cvd[j] > (a ? maxC1 : maxC2)) { if (a) maxC1 = cvd[j]; else maxC2 = cvd[j]; }
      if (cvd[j] < (a ? minC1 : minC2)) { if (a) minC1 = cvd[j]; else minC2 = cvd[j]; }
    }
    if (maxP2 > maxP1 && maxC2 < maxC1) return -1;   // topo mais alto sem fluxo
    if (minP2 < minP1 && minC2 > minC1) return 1;    // fundo mais baixo com fluxo
    return 0;
  }],
  ['CVD absorção (delta 1,5 desvios + RSI extremo)', i => {
    if (i < 20 || deltaDesvio[i] == null || !deltaDesvio[i] || r14[i] == null) return 0;
    const z = (delta[i] - deltaMedia[i]) / deltaDesvio[i];
    if (z < -1.0 && r14[i] >= 60) return -1;   // distribuição no topo (afrouxado)
    if (z > 1.0 && r14[i] <= 40) return 1;     // acumulação no fundo (afrouxado)
    return 0;
  }],
  ['EMA 200 inclinada (20 velas)', i => {
    if (i < 20 || e200[i] == null || e200[i - 20] == null) return 0;
    return e200[i] > e200[i - 20] ? 1 : e200[i] < e200[i - 20] ? -1 : 0;
  }],
  ['Pilha de EMAs aberta (largura >= 1,5 ATR)', i => {
    if (atr14[i] == null || !atr14[i] || e8[i] == null || e200[i] == null) return 0;
    const vals = [e8[i], e16[i], e55[i], m56[i], m89[i], e98[i], e200[i]].filter(x => x != null);
    if (vals.length < 7) return 0;
    const largura = (Math.max(...vals) - Math.min(...vals)) / atr14[i];
    if (largura < 1.5) return 0;               // comprimida: sem lado
    return vals[0] > vals[6] ? 1 : -1;
  }],
  ['Preço longe da EMA 200 (3 ATR)', i => {
    if (atr14[i] == null || !atr14[i] || e200[i] == null) return 0;
    const d = (cl[i] - e200[i]) / atr14[i];
    return d > 3 ? 1 : d < -3 ? -1 : 0;
  }],
  ['Confluência (9 votos, nível 3)', i => {
    let s = 0;
    s += e8[i] > e16[i] ? 1 : e8[i] < e16[i] ? -1 : 0;
    s += r14[i] == null ? 0 : r14[i] > 55 ? 1 : r14[i] < 45 ? -1 : 0;
    s += kLinha[i] == null || dLinha[i] == null ? 0 : kLinha[i] > dLinha[i] ? 1 : -1;
    s += macd[i] > macdSig[i] ? 1 : macd[i] < macdSig[i] ? -1 : 0;
    s += bb[i] == null ? 0 : bb[i] > 0.55 ? 1 : bb[i] < 0.45 ? -1 : 0;
    s += di.diP[i] > di.diM[i] ? 1 : di.diP[i] < di.diM[i] ? -1 : 0;
    s += st2[i] + st3[i];
    s += dirImperial && dirImperial[i] ? dirImperial[i] : 0;
    return s >= 3 ? 1 : s <= -3 ? -1 : 0;
  }]
];

/* ── resultado: com o indicador confirmando x base ────────────────────── */
const porTempo = new Map(velas.map((c, k) => [c.time, k]));
const novo = () => ({ ciclos: 0, ganhos: 0, liquido: 0 });
const soma = (o, q, l) => { o.ciclos++; o.liquido += l; if (q.total > 0) o.ganhos++; };
const fecha = o => ({ ciclos: o.ciclos, acerto: +(o.ganhos / (o.ciclos || 1) * 100).toFixed(1), liquido: +o.liquido.toFixed(2) });

const amostra = {}, teste = {};
const base = { amostra: novo(), teste: novo() };
// registra, por ciclo, quais indicadores confirmaram o lado — usado no estudo
// de combinação (qual conjunto de indicadores maximiza o resultado por ciclo).
const cicloRegs = [];
for (const q of ciclos) {
  const k = porTempo.get(R.estado.velas[q.i].time);
  const l = q.total - R.custoCiclo(q);
  const ano = new Date(R.estado.velas[Math.min(q.saida, n - 1)].time * 1000).getUTCFullYear();
  const alvo = ano >= 2026 ? teste : amostra;
  soma(ano >= 2026 ? base.teste : base.amostra, q, l);
  const reg = { q, ano, l, confirma: [] };
  if (k != null) {
    for (const [nome, f] of votos) {
      const a = alvo[nome] || (alvo[nome] = { confirma: novo(), contra: novo(), neutro: novo() });
      let v = 0;
      try { v = f(k) || 0; } catch (e) { v = 0; }
      soma(v === 0 ? a.neutro : v === q.lado ? a.confirma : a.contra, q, l);
      if (v === q.lado) reg.confirma.push(nome);
    }
  }
  cicloRegs.push(reg);
}

// por ciclo é a comparação justa: filtrar sempre corta ciclos, então o que
// importa é se o que fica paga melhor e se o que sai (contra) era ruim.
const pc = o => o.ciclos ? +(o.liquido / o.ciclos).toFixed(2) : 0;
const linhas = votos.map(([nome]) => {
  const a = amostra[nome], t = teste[nome];
  return {
    indicador: nome,
    amostra: { confirma: fecha(a.confirma), contra: fecha(a.contra), neutro: fecha(a.neutro) },
    teste: { confirma: fecha(t.confirma), contra: fecha(t.contra), neutro: fecha(t.neutro) }
  };
}).map(x => ({
  ...x,
  retem: +(x.teste.confirma.ciclos / (base.teste.ciclos || 1) * 100).toFixed(0),
  ganhoCiclo2026: +(pc(x.teste.confirma) - pc(base.teste)).toFixed(2)
})).sort((a, b) => b.ganhoCiclo2026 - a.ganhoCiclo2026);

const sinal = v => (v >= 0 ? '+' : '') + v.toFixed(2).replace('.', ',');
console.log(`== ${TF} · confirmação de cada indicador da lista fx · limiar ${LIMIAR.toFixed(1)} ==`);
console.log(`base 2024-25 ${sinal(base.amostra.liquido)} em ${base.amostra.ciclos}c (${sinal(pc(base.amostra))}/c)   |   base 2026 ${sinal(base.teste.liquido)} em ${base.teste.ciclos}c (${sinal(pc(base.teste))}/c)\n`);
console.log('indicador'.padEnd(42) + '2026 confirma'.padStart(20) + '2026 contra'.padStart(19) + '  retém   ganho/ciclo');
for (const l of linhas) {
  console.log(
    l.indicador.padEnd(42) +
    `${sinal(l.teste.confirma.liquido)} (${l.teste.confirma.ciclos}c · ${sinal(pc(l.teste.confirma))})`.padStart(20) +
    `${sinal(l.teste.contra.liquido)} (${l.teste.contra.ciclos}c)`.padStart(19) +
    `${String(l.retem) + '%'}`.padStart(8) +
    `${l.ganhoCiclo2026 >= 0 ? '+' : ''}${l.ganhoCiclo2026.toFixed(2)}`.padStart(10)
  );
}
console.log('\ndetalhe por indicador em 2026 (confirma / contra / neutro):');
for (const l of linhas) {
  console.log(`${l.indicador}: ${JSON.stringify(l.teste)}`);
}

// ── estudo de combinação: qual conjunto de indicadores maximiza o resultado ──
// um ciclo passa no combo se TODOS os indicadores do conjunto confirmarem o
// lado da operação. Mede retenção, resultado por ciclo e se o que foi filtrado
// (contra) era realmente ruim — essa segunda parte é a que decide se o filtro
// vale a pena.
const combos = [
  ['RSI 14 (55/45)'],
  ['DI+ / DI- (14)'],
  ['Confluência (9 votos, nível 3)'],
  ['CVD institucional (inclinação de 20 velas)'],
  ['ADX >= 20 com lado do DI'],
  ['Bollinger %B (20,2)'],
  ['RSI 14 (55/45)', 'DI+ / DI- (14)'],
  ['RSI 14 (55/45)', 'DI+ / DI- (14)', 'Confluência (9 votos, nível 3)'],
  ['RSI 14 (55/45)', 'DI+ / DI- (14)', 'Confluência (9 votos, nível 3)', 'CVD institucional (inclinação de 20 velas)'],
  ['RSI 14 (55/45)', 'DI+ / DI- (14)', 'Confluência (9 votos, nível 3)', 'ADX >= 20 com lado do DI'],
  ['RSI 14 (55/45)', 'DI+ / DI- (14)', 'Confluência (9 votos, nível 3)', 'Bollinger %B (20,2)'],
  ['RSI 14 (55/45)', 'DI+ / DI- (14)', 'Confluência (9 votos, nível 3)', 'CVD institucional (inclinação de 20 velas)', 'ADX >= 20 com lado do DI'],
];
const pc2 = o => o.n ? +(o.liq / o.n).toFixed(2) : 0;
const rows = combos.map(combo => {
  const conf = cicloRegs.filter(r => r.ano >= 2026 && combo.every(c => r.confirma.includes(c)));
  const contra = cicloRegs.filter(r => r.ano >= 2026 && combo.some(c => r.confirma.includes(c)) === false && combo.some(c => r.confirma.includes(c)) === true);
  // contra = ciclos em que PELO MENOS um confirmou mas nem todos (incompleto)
  const inc = cicloRegs.filter(r => r.ano >= 2026 && combo.some(c => r.confirma.includes(c)) && !combo.every(c => r.confirma.includes(c)));
  const liq = conf.reduce((s, r) => s + r.l, 0);
  const liqInc = inc.reduce((s, r) => s + r.l, 0);
  const liqBase = base.teste.liquido;
  const nBase = base.teste.ciclos;
  return {
    combo: combo.join(' + ').replace('RSI 14 (55/45)', 'RSI').replace('DI+ / DI- (14)', 'DI').replace('Confluência (9 votos, nível 3)', 'Conf').replace('CVD institucional (inclinação de 20 velas)', 'CVD').replace('ADX >= 20 com lado do DI', 'ADX').replace('Bollinger %B (20,2)', 'BB'),
    n: conf.length, ret: +(conf.length / (nBase || 1) * 100).toFixed(0),
    liq: +liq.toFixed(2), porCiclo: pc2({ n: conf.length, liq }),
    ganho: +(pc2({ n: conf.length, liq }) - pc(base.teste)).toFixed(2),
    incN: inc.length, incLiq: +liqInc.toFixed(2),
  };
}).sort((a, b) => b.porCiclo - a.porCiclo);
console.log('\n== estudo de combinação (2026) — filtro por conjunto de indicadores ==');
console.log('combo'.padEnd(46) + 'ciclos'.padStart(8) + 'retém'.padStart(8) + 'líquido'.padStart(11) + '/ciclo'.padStart(9) + 'ganho/c'.padStart(9) + '  incompletos (n·líq)');
for (const r of rows) {
  console.log(
    r.combo.padEnd(46) +
    String(r.n).padStart(8) +
    (r.ret + '%').padStart(8) +
    (r.liq >= 0 ? '+' : '') + r.liq.toFixed(2).padStart(10) +
    (r.porCiclo >= 0 ? '+' : '') + r.porCiclo.toFixed(2).padStart(9) +
    (r.ganho >= 0 ? '+' : '') + r.ganho.toFixed(2).padStart(9) +
    `  ${r.incN}c · ${r.incLiq >= 0 ? '+' : ''}${r.incLiq.toFixed(2)}`
  );
}
console.log(`\nbase 2026: ${base.teste.ciclos}c · +${base.teste.liquido.toFixed(2)} · ${pc(base.teste).toFixed(2)}/c`);
