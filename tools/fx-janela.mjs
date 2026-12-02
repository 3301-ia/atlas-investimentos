// MEDE UMA JANELA DO GRÁFICO EM PONTOS (a pernada, a volta e o stop de 1R)
//
//   node tools/fx-janela.mjs 2026-12-02 14:00 16:00 [limiar]
//
// Horas em UTC (o cTrader mostra UTC-3). Baixa as velas de 1 minuto da janela,
// desenha o zigue-zague (topos e fundos com deslocamento mínimo em pontos) e
// mede cada pernada:
//   · tamanho em pontos, em % e em múltiplos de 1 ATR (o 1R do robô);
//   · a volta (puxada) de cada pernada, em pontos e em % da pernada;
//   · os níveis de 25/50/75/100% da volta, para comparar com o desenho do dono;
//   · se um stop de 1 ATR a partir do topo/fundo da pernada teria pegado.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';

const [DATA, H1, H2] = process.argv.slice(2);
const LIMIAR = Number(process.argv[5] || 20);   // pontos para virar o zigue-zague
if (!DATA || !H1 || !H2) {
  console.error('uso: node tools/fx-janela.mjs 2026-12-02 14:00 16:00 [limiar]');
  process.exit(1);
}
const t = s => Math.floor(Date.parse(`${DATA}T${s}:00Z`) / 1000);
const DE = t(H1), ATE = t(H2);

const normaliza = lista => lista.map(c => Array.isArray(c)
  ? { time: Math.floor(Number(c[0]) / 1000), open: +c[1], high: +c[2], low: +c[3], close: +c[4] }
  : { time: Math.floor(Number(c.time) / 1000), open: +c.open, high: +c.high, low: +c.low, close: +c.close });

const arquivo = join(tmpdir(), `vectra-janela-${DE}-${ATE}.json`);
let velas = null;
try { velas = JSON.parse(await readFile(arquivo, 'utf8')); } catch (e) { velas = null; }
if (!Array.isArray(velas) || !velas.length) {
  const url = `https://fapi.binance.com/fapi/v1/klines?symbol=BTCUSDT&interval=1m&limit=1000&startTime=${DE * 1000}`;
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error('fonte de velas respondeu ' + r.status);
  velas = normaliza(await r.json()).filter(c => c.time >= DE && c.time <= ATE + 3600);
  await writeFile(arquivo, JSON.stringify(velas));
}
const v = velas.filter(c => c.time >= DE && c.time <= ATE);
if (!v.length) throw new Error('sem velas na janela');

// ATR(14) de 1 minuto, na fórmula do motor (RMA)
function atrCalc(lista, p) {
  const tr = [0], o = new Array(lista.length).fill(null);
  for (let i = 1; i < lista.length; i++) tr[i] = Math.max(lista[i].high - lista[i].low,
    Math.abs(lista[i].high - lista[i - 1].close), Math.abs(lista[i].low - lista[i - 1].close));
  let s = null;
  for (let j = p; j < lista.length; j++) {
    if (s === null) { let q = 0; for (let k = j - p + 1; k <= j; k++) q += tr[k]; s = q / p; }
    else s = (s * (p - 1) + tr[j]) / p;
    o[j] = s;
  }
  return o;
}
const atr = atrCalc(v, 14);
const hhmm = x => new Date((x - 3 * 3600) * 1000).toISOString().slice(11, 16);   // UTC-3
const r2 = x => +x.toFixed(2);

// ZIGUE-ZAGUE: só marca a ponta quando o preço anda LIMIAR pontos ao contrário
const pontas = [];
let dir = 0, ext = v[0].close, iExt = 0;
for (let i = 1; i < v.length; i++) {
  const c = v[i];
  if (dir >= 0) {
    if (c.high > ext) { ext = c.high; iExt = i; dir = 1; }
    else if (ext - c.low >= LIMIAR) { pontas.push({ i: iExt, preco: ext, tipo: 'topo' }); dir = -1; ext = c.low; iExt = i; }
  }
  if (dir <= 0) {
    if (c.low < ext) { ext = c.low; iExt = i; dir = -1; }
    else if (c.high - ext >= LIMIAR) { pontas.push({ i: iExt, preco: ext, tipo: 'fundo' }); dir = 1; ext = c.high; iExt = i; }
  }
}
pontas.push({ i: iExt, preco: ext, tipo: dir >= 0 ? 'topo' : 'fundo' });

const max = v.reduce((a, c) => c.high > a.high ? c : a, v[0]);
const min = v.reduce((a, c) => c.low < a.low ? c : a, v[0]);
console.log(`janela ${DATA} ${hhmm(v[0].time)}–${hhmm(v[v.length - 1].time)} (UTC-3)  ${v.length} velas de 1m`);
console.log(`topo ${r2(max.high)} às ${hhmm(max.time)} | fundo ${r2(min.low)} às ${hhmm(min.time)} | ATR(14) médio ${r2(atr.filter(x => x).reduce((s, x) => s + x, 0) / atr.filter(x => x).length)} pts`);
console.log('zigue-zague (limiar ' + LIMIAR + ' pts):');
pontas.forEach(p => console.log(`  ${hhmm(v[p.i].time)}  ${p.tipo.padEnd(5)}  ${r2(p.preco)}   ATR na hora ${r2(atr[p.i] || 0)} pts`));
console.log('pernadas:');
for (let k = 1; k < pontas.length; k++) {
  const a = pontas[k - 1], b = pontas[k];
  const pts = Math.abs(b.preco - a.preco);
  const a1 = atr[b.i] || atr[a.i] || 1;
  const volta = pontas[k + 1] ? Math.abs(pontas[k + 1].preco - b.preco) : null;
  console.log(`  ${a.tipo} ${r2(a.preco)} (${hhmm(v[a.i].time)}) -> ${b.tipo} ${r2(b.preco)} (${hhmm(v[b.i].time)}): ` +
    `${r2(pts)} pts = ${r2(pts / a1)} ATR = ${r2((pts / a.preco) * 100)}%` +
    (volta == null ? '' : ` | volta ${r2(volta)} pts = ${r2((volta / pts) * 100)}% da pernada`));
}
// níveis de volta da MAIOR pernada da janela
let maior = null;
for (let k = 1; k < pontas.length; k++) {
  const pts = Math.abs(pontas[k].preco - pontas[k - 1].preco);
  if (!maior || pts > maior.pts) maior = { a: pontas[k - 1], b: pontas[k], pts };
}
if (maior) {
  const dirMaior = maior.b.preco > maior.a.preco ? 1 : -1;
  console.log(`maior pernada: ${r2(maior.pts)} pts (${hhmm(v[maior.a.i].time)} -> ${hhmm(v[maior.b.i].time)})`);
  [0.25, 0.5, 0.75, 1].forEach(pct => {
    console.log(`  volta de ${pct * 100}% = ${r2(maior.pts * pct)} pts -> ${r2(maior.b.preco - dirMaior * maior.pts * pct)}`);
  });
  const umR = atr[maior.b.i] || atr[maior.a.i];
  console.log(`  stop de 1R (1 ATR de 1m) a partir da ponta = ${r2(umR)} pts -> ${r2(maior.b.preco - dirMaior * umR)}`);
}
