// O TRIÂNGULO EXISTE? (pernada -> volta ao ponto nulo/quebra ~1R -> retomada)
//
//   node tools/fx-triangulo.mjs [tf ...]     (padrão: 15m 1h 4h)
//
// Para cada pernada (trecho entre dois cruzamentos EMA 8x16, o gatilho do
// robô) mede:
//   · o tamanho da pernada em R (1R = 1 ATR na entrada) — é o que decide se
//     "25% da pernada" vale ~1R (só vale quando a pernada passa de 4R);
//   · a primeira puxada de 0,75R ou mais DEPOIS de a pernada já ter andado
//     1R, 2R, 3R e 4R, em R e em % do tamanho da perna — o "ponto nulo" é
//     100% (volta à origem) e a "quebra" é a volta de ~25%;
//   · se, depois dessa puxada, o preço retoma e passa do extremo anterior
//     (a retomada a favor da base) e quanto anda;
//   · o giro: entra no fechamento da vela da puxada, stop logo abaixo da
//     quebra (fundo da puxada), alvos 1/2/3/6R do risco real, saindo no
//     alvo, no stop ou no cruzamento oposto — com o custo do motor.
// 2024-2025 é a amostra, 2026 é o teste: nada é escolhido olhando 2026.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { ema } from '../atlas-ui/core/indicators.js';

const HALVING = Date.UTC(2024, 3, 20) / 1000;   // 20/04/2024 00:00 UTC
const TFS = process.argv.slice(2).length ? process.argv.slice(2) : ['15m', '1h', '4h'];
const PULL_R = 0.75;                 // puxada mínima para valer como "volta"
const PISOS = [1, 2, 3, 4];          // progresso mínimo da pernada antes da puxada
const LOTE = 0.01;
const TAXA = 0.0004, FIXO = 0.01;
const ALVOS = [1, 2, 3, 6];

const fill = (preco, tam) => TAXA * preco * tam + FIXO * tam;
const mediana = a => {
  if (!a.length) return null;
  const s = a.slice().sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const arred = (x, c = 2) => x == null || !isFinite(x) ? null : +x.toFixed(c);
const pct = (a, b) => b ? +(a / b * 100).toFixed(1) : null;
const anoDe = t => new Date(t * 1000).getUTCFullYear();

/* ── velas: reaproveita o cache do sim-halving quando existir ──────────── */
const normaliza = lista => lista.map(c => Array.isArray(c)
  ? { time: Math.floor(Number(c[0]) / 1000), open: +c[1], high: +c[2], low: +c[3], close: +c[4] }
  : { time: Math.floor(Number(c.time) / 1000), open: +c.open, high: +c.high, low: +c.low, close: +c.close });

async function paginaRede(tf, desde) {
  const fontes = [
    t => `https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=${tf}&limit=1000&startTime=${t * 1000}`,
    t => `https://vectra-velas.onrender.com/binance?p=%2Ffapi%2Fv1%2Fklines&symbol=BTCUSDT&interval=${tf}&limit=1000&startTime=${t * 1000}`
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

const arquivo = (nome, tf) => join(tmpdir(), `vectra-${nome}-${tf}-${HALVING}.json`);
async function pagina(tf) {
  for (const nome of ['velas', 'tri']) {          // o sim-halving já baixou
    try {
      const salvo = JSON.parse(await readFile(arquivo(nome, tf), 'utf8'));
      if (Array.isArray(salvo) && salvo.length > 100) return salvo;
    } catch (e) { /* sem cache ainda */ }
  }
  const baixado = await paginaRede(tf, HALVING);
  try { await mkdir(dirname(arquivo('tri', tf)), { recursive: true }); await writeFile(arquivo('tri', tf), JSON.stringify(baixado)); } catch (e) {}
  return baixado;
}

// mesmo ATR do motor (robo-ciclos.js), para o R ser o mesmo R
function atrCalc(v, p) {
  const tr = [0], o = new Array(v.length).fill(null);
  for (let i = 1; i < v.length; i++) tr[i] = Math.max(v[i].high - v[i].low, Math.abs(v[i].high - v[i - 1].close), Math.abs(v[i].low - v[i - 1].close));
  let s = null;
  for (let j = p; j < v.length; j++) {
    if (s === null) { let q = 0; for (let k = j - p + 1; k <= j; k++) q += tr[k]; s = q / p; }
    else s = (s * (p - 1) + tr[j]) / p;
    o[j] = s;
  }
  return o;
}

/* ── o giro: entrada no fechamento da vela da puxada, stop na quebra ───── */
function giro(v, dir, q, fim, alvoR, stop) {
  const risco = Math.abs(q.preco - stop);
  if (!(risco > 0)) return null;
  const alvo = q.preco + dir * alvoR * risco;
  for (let j = q.i + 1; j <= fim; j++) {
    const c = v[j];
    if (dir === 1 ? c.low <= stop : c.high >= stop) return { motivo: 'stop', preco: stop, risco };
    if (dir === 1 ? c.high >= alvo : c.low <= alvo) return { motivo: 'alvo', preco: alvo, risco };
  }
  return { motivo: 'cruzamento', preco: v[fim].close, risco };
}

function avaliar(lista) {
  const porAno = sel => {
    const bruto = sel.reduce((s, g) => s + g.bruto, 0);
    const custo = sel.reduce((s, g) => s + g.custo, 0);
    return { n: sel.length, alvo: pct(sel.filter(g => g.motivo === 'alvo').length, sel.length),
      bruto: arred(bruto), custo: arred(custo), liquido: arred(bruto - custo),
      custoMedioR: sel.length ? arred(custo / sel.reduce((s, g) => s + g.riscoUsd, 0)) : null };
  };
  return { tudo: porAno(lista), amostra: porAno(lista.filter(g => g.ano <= 2025)), teste: porAno(lista.filter(g => g.ano === 2026)) };
}

function estudar(tf, v) {
  const cl = v.map(c => c.close);
  const e8 = ema(cl, 8), e16 = ema(cl, 16), atr = atrCalc(v, 14), e200 = ema(cl, 200);
  const cruzes = [];
  for (let i = 1; i < cl.length; i++) {
    if (e8[i - 1] <= e16[i - 1] && e8[i] > e16[i]) cruzes.push({ i, dir: 1 });
    else if (e8[i - 1] >= e16[i - 1] && e8[i] < e16[i]) cruzes.push({ i, dir: -1 });
  }
  const pernas = [], amostras = [];   // amostras: {piso, perna, q, giros}
  for (let k = 0; k < cruzes.length - 1; k++) {
    const ini = cruzes[k].i, fim = cruzes[k + 1].i - 1, dir = cruzes[k].dir;
    if (ini < 25 || atr[ini] == null || !(atr[ini] > 0) || fim <= ini) continue;
    const entrada = cl[ini], risco = atr[ini];
    let ext = dir === 1 ? v[ini].high : v[ini].low;
    let bestR = 0, pullR = 0, pullPct = 0;
    const quals = PISOS.map(() => null);
    for (let i = ini + 1; i <= fim; i++) {
      const c = v[i];
      if (dir === 1 ? c.high > ext : c.low < ext) ext = dir === 1 ? c.high : c.low;
      bestR = (ext - entrada) * dir / risco;
      // puxada em preço; em R (preço/risco) e em % do tamanho da perna
      const puxada = dir === 1 ? ext - c.low : c.high - ext;
      if (puxada > 0) {
        const puxR = puxada / risco;
        if (puxR > pullR) pullR = puxR;
        const p = puxada / Math.max(1e-9, Math.abs(ext - entrada));
        if (p > pullPct) pullPct = p;
      }
      for (let t = 0; t < PISOS.length; t++) {
        if (quals[t] || bestR < PISOS[t] || puxada / risco < PULL_R) continue;
        quals[t] = { i, preco: c.close, risco: atr[i] || risco, extremo: dir === 1 ? c.low : c.high, extAntes: ext, piso: PISOS[t] };
      }
    }
    const perna = { tf, ini, fim, dir, entrada, risco, bestR: arred(bestR),
      pullR: arred(pullR), pullPct: arred(pullPct * 100, 1),
      base: e200[ini] == null ? null : (dir === 1 ? cl[ini] >= e200[ini] : cl[ini] <= e200[ini]),
      t: v[ini].time, ano: anoDe(v[ini].time) };
    // cada piso vira uma amostra independente: puxada, retomada e giro
    quals.forEach(q => {
      if (!q) return;
      let novo = q.extAntes;
      for (let i = q.i + 1; i <= fim; i++) {
        if (dir === 1 ? v[i].high > novo : v[i].low < novo) novo = dir === 1 ? v[i].high : v[i].low;
      }
      const extraR = (novo - q.extAntes) * dir / risco;
      // "quebra": fundo da puxada, com 10% de 1R de folga
      const stop = q.extremo - dir * 0.1 * risco;
      const riscoQ = Math.abs(q.preco - stop);
      const giros = riscoQ > 0.05 * risco && riscoQ <= 2 * risco ? ALVOS.map(R => {
        const g = giro(v, dir, q, fim, R, stop);
        if (!g) return null;
        const bruto = (g.preco - q.preco) * dir * LOTE;
        const custo = fill(q.preco, LOTE) + fill(g.preco, LOTE);
        return { R, motivo: g.motivo, bruto, custo, riscoUsd: g.risco * LOTE, ano: anoDe(v[q.i].time) };
      }).filter(Boolean) : [];
      amostras.push({ piso: q.piso, perna, q, retomou: extraR > 0, extraR: arred(extraR), riscoQ: arred(riscoQ / risco), giros });
    });
    pernas.push(perna);
  }
  return { pernas, amostras };
}

const saida = [];
for (const tf of TFS) {
  let v;
  try { v = await pagina(tf); } catch (e) { saida.push({ tf, erro: String(e.message || e) }); continue; }
  const { pernas, amostras } = estudar(tf, v);
  const tamanho = { '<1R': 0, '1-2R': 0, '2-4R': 0, '4-8R': 0, '>=8R': 0 };
  pernas.forEach(p => {
    const x = p.bestR;
    if (x < 1) tamanho['<1R']++;
    else if (x < 2) tamanho['1-2R']++;
    else if (x < 4) tamanho['2-4R']++;
    else if (x < 8) tamanho['4-8R']++;
    else tamanho['>=8R']++;
  });
  const faixa = p => p.bestR < 2 ? '1-2R' : p.bestR < 4 ? '2-4R' : '>=4R';
  const porFaixa = {}, porAno = {};
  amostras.forEach(a => {
    const f = porFaixa[faixa(a.perna)] || (porFaixa[faixa(a.perna)] = { n: 0, retomou: 0 });
    f.n++; if (a.retomou) f.retomou++;
    const y = porAno[a.perna.ano] || (porAno[a.perna.ano] = { n: 0, retomou: 0 });
    y.n++; if (a.retomou) y.retomou++;
  });
  const fecha = o => {
    const r = {};
    Object.keys(o).forEach(k => r[k] = { n: o[k].n, retomou: pct(o[k].retomou, o[k].n) });
    return r;
  };
  saida.push({
    tf,
    velas: v.length,
    de: new Date(v[0].time * 1000).toISOString().slice(0, 10),
    ate: new Date(v[v.length - 1].time * 1000).toISOString().slice(0, 10),
    pernadas: pernas.length,
    pernadaMedianaR: arred(mediana(pernas.map(p => p.bestR))),
    puxadaMedianaR: arred(mediana(pernas.map(p => p.pullR))),
    pernadasPorTamanho: tamanho,
    retomadaPorTamanho: fecha(porFaixa),
    retomadaPorAno: fecha(porAno),
    porPiso: PISOS.map(piso => {
      const sel = amostras.filter(a => a.piso === piso);
      const gs = sel.flatMap(a => a.giros);
      return {
        piso,
        n: sel.length,
        retomou: pct(sel.filter(a => a.retomou).length, sel.length),
        extraRMediano: arred(mediana(sel.filter(a => a.retomou).map(a => a.extraR))),
        riscoQuebraMediano: arred(mediana(sel.map(a => a.riscoQ))),
        alvos: ALVOS.map(R => ({ alvoR: R, ...avaliar(gs.filter(g => g.R === R)) }))
      };
    })
  });
}
console.log(JSON.stringify(saida, null, 1));
