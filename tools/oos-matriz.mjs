// Validação fora da amostra, com o custo por fill do próprio motor.
//
//   node tools/oos-matriz.mjs
//
// Para cada tempo gráfico: escolhe o limiar das EMAs MTF em 2024-2025 e mede
// 2026 separado (sem reajustar). Depois faz o mesmo com o alvo da trava
// (0,5 R contra 1,0 R), sempre com o limiar já escolhido no bloco anterior.
//
// O resultado de cada ano é o líquido: bruto menos `R.custoCiclo(q)`, a mesma
// função que o painel e o PDF usam.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HALVING = Date.UTC(2024, 3, 20) / 1000;
const TF = ['15m', '1h', '4h'];
const LIMIARES = [0.5, 0.6, 0.7];
const ALVOS = [0.5, 0.75, 1];
// corte da trava: acompanha o padrão novo do motor (2,0R). Antes a matriz
// rodava tudo em 0,5R, que a varredura mostrou ser o pior ponto.
const CORTE = Number(process.env.CORTE || 2.0);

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

/* ── velas (mesmo cache em disco do sim-halving) ───────────────────────── */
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
      while (todas.length && guarda++ < 200) {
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

async function pagina(tf, desde) {
  const arquivo = join(tmpdir(), `vectra-velas-${tf}-${desde}.json`);
  try {
    const salvo = JSON.parse(await readFile(arquivo, 'utf8'));
    if (Array.isArray(salvo) && salvo.length) return salvo;
  } catch (e) { /* sem cache ainda */ }
  const baixado = await paginaRede(tf, desde);
  try { await mkdir(dirname(arquivo), { recursive: true }); await writeFile(arquivo, JSON.stringify(baixado)); } catch (e) {}
  return baixado;
}

const cacheVelas = new Map();
win.fetchCandles = async (sym, tf, alvo) => {
  if (!cacheVelas.has(tf)) cacheVelas.set(tf, await pagina(tf, HALVING));
  const l = cacheVelas.get(tf);
  return l.slice(Math.max(0, l.length - (alvo || 1500)));
};

const src = await readFile(resolve(RAIZ, 'atlas-ui/robo-ciclos.js'), 'utf8');
new Function('window', 'document', 'localStorage', 'LightweightCharts', 'fetch', src)(
  win, doc, undefined, undefined, (...a) => fetch(...a));
const R = win.RoboCiclos;
await new Promise(r => setTimeout(r, 150));

const porAno = (ciclos, velas) => {
  const o = {};
  ciclos.forEach(q => {
    const ano = new Date(velas[Math.min(q.saida, velas.length - 1)].time * 1000).getUTCFullYear();
    const a = o[ano] || (o[ano] = { ciclos: 0, ganhos: 0, bruto: 0, custos: 0 });
    a.ciclos++; a.bruto += q.total; a.custos += R.custoCiclo(q);
    if (q.total > 0) a.ganhos++;
  });
  return o;
};

const soma = (x, anos) => {
  let ciclos = 0, ganhos = 0, bruto = 0, custos = 0;
  anos.forEach(a => {
    const y = x[a]; if (!y) return;
    ciclos += y.ciclos; ganhos += y.ganhos; bruto += y.bruto; custos += y.custos;
  });
  return {
    ciclos, acerto: +(ganhos / (ciclos || 1) * 100).toFixed(1),
    bruto: +bruto.toFixed(2), custos: +custos.toFixed(2), liquido: +(bruto - custos).toFixed(2)
  };
};

const IS = ['2024', '2025'], OOS = ['2026'];

// uma rodada do motor inteiro: preparar fixa o sinal (limiar) e passo avança
// vela por vela; o teste é refeito a cada preparar.
async function rodada(velas, cfg) {
  Object.assign(R.config, cfg);
  await R.preparar(velas);
  const n = R.estado.velas.length;
  for (let i = 0; i < n; i++) R.passo(true);
  const ciclos = R.estado.teste.ciclos;
  const x = porAno(ciclos, R.estado.velas);
  return { anos: x, dentro: soma(x, IS), fora: soma(x, OOS), total: soma(x, IS.concat(OOS)) };
}

const saida = { escolhaLimiar: {}, alvoTrava: {} };

for (const tf of TF) {
  const velas = (await pagina(tf, HALVING)).filter(c => c.time >= HALVING);
  // referência: o gatilho 8×16 antigo, que não usa limiar
  const ref = await rodada(velas, { tf, sinal: 'ciclos', filtro: 'base', hedge: 'auto', rearmes: 4,
    limiar: 0.6, alvoTrava: 0.5, corte: CORTE });
  const linhas = [];
  for (const limiar of LIMIARES) {
    const r = await rodada(velas, { tf, sinal: 'emasmtf', filtro: 'base', hedge: 'auto', rearmes: 4,
      limiar, alvoTrava: 0.5, corte: CORTE });
    linhas.push({ limiar, ...r });
  }
  const escolhido = linhas.slice().sort((a, b) => b.dentro.liquido - a.dentro.liquido)[0].limiar;
  saida.escolhaLimiar[tf] = { ref8x16: ref, linhas, escolhido };

  const alvos = [];
  for (const alvoTrava of ALVOS) {
    const r = await rodada(velas, { tf, sinal: 'emasmtf', filtro: 'base', hedge: 'auto', rearmes: 4,
      limiar: escolhido, alvoTrava, corte: CORTE });
    alvos.push({ alvoTrava, ...r });
  }
  const melhorAlvo = alvos.slice().sort((a, b) => b.dentro.liquido - a.dentro.liquido)[0].alvoTrava;
  saida.alvoTrava[tf] = { limiar: escolhido, linhas: alvos, escolhido: melhorAlvo };
  process.stderr.write(`${tf} ok\n`);
}

const n = x => (x >= 0 ? '+' : '') + x.toFixed(2);
const linha = (rot, r) => `${rot.padEnd(26)} 2024-25 ${String(r.dentro.ciclos).padStart(4)}c ${String(r.dentro.acerto + '%').padStart(6)} ${n(r.dentro.liquido).padStart(10)}   | 2026 ${String(r.fora.ciclos).padStart(4)}c ${String(r.fora.acerto + '%').padStart(6)} ${n(r.fora.liquido).padStart(10)}`;

for (const tf of TF) {
  const e = saida.escolhaLimiar[tf];
  console.log(`\n== ${tf} · limiar das EMAs MTF (escolha em 2024-2025) ==`);
  console.log(linha('8x16 (sem limiar)', e.ref8x16));
  e.linhas.forEach(l => console.log(linha('limiar ' + l.limiar.toFixed(1), l) + (l.limiar === e.escolhido ? '  < escolhido' : '')));
  const a = saida.alvoTrava[tf];
  console.log(`-- ${tf} · alvo da trava (limiar ${a.limiar.toFixed(1)} escolhido em 2024-2025) --`);
  a.linhas.forEach(l => console.log(linha('trava alvo ' + l.alvoTrava + 'R', l) + (l.alvoTrava === a.escolhido ? '  < escolhido' : '')));
}

console.log('\nJSON\n' + JSON.stringify(saida, null, 1));
