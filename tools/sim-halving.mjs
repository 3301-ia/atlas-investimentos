// Simula o robô de ciclos desde o halving anterior (20/04/2024) e estuda as
// entradas que fecharam negativas.
//
// Uso: node tools/sim-halving.mjs [tf] [filtro] [protecao]
//   tf: 1d (padrão) | 4h | 1h ...
//
// Roda o mesmo motor da aba Ciclos (atlas-ui/robo-ciclos.js) com DOM falso.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TF = process.argv[2] || '1d';
const FILTRO = process.argv[3] || 'base';
const PROTECAO = process.argv[4] || 'auto';
const SINAL = process.argv[5] || 'ciclos';
const REARMES = Number(process.argv[6] || 4);
const LIMIAR = Number(process.argv[7] || 0.6);
const ALVO_TRAVA = Number(process.argv[8] || 0.75);   // padrão do motor
// 9º argumento: stop da trava. Ausente = sem stop (null); 0 = zero a zero no
// preço da própria trava; >0 = tantos R acima/abaixo do nível.
const CORTE_TRAVA = process.argv[9] === undefined || process.argv[9] === '' ? null : Number(process.argv[9]);
// VETO=di|rsi: o lado só passa se o indicador não apontar ao contrário
const VETO = process.env.VETO || '';
// TRAVA=parcial: cada nível realiza parte da principal (1 fill, sem posição
// contrária). Sem a variável, a trava é a contrária do relatório de 20/11.
const TRAVA = process.env.TRAVA || 'contraria';
// ALVO em R: 2 padrão; o exemplo do dono (1R de stop, 6R de alvo) usa 6
const ALVO_R = Number(process.env.ALVO || 2);
// FATOR: tamanho de cada trava em fração do lote. São 5 níveis, então 0,6 dá
// 3x o principal em posições contrárias; 0,2 dá exatamente 1x — o livro
// equilibrado do exemplo do dono (0,02 comprado contra 0,02 vendido).
const FATOR = process.env.FATOR ? Number(process.env.FATOR) : null;
// REARME: quantas pernas da escada podem voltar por ciclo e de que modo
// (mesmo | degrau | atual). Sem a variável, o nível vale uma vez.
const REARME = process.env.REARME ? Number(process.env.REARME) : null;
const REARME_MODO = process.env.REARME_MODO || null;
// PROTEGE=X: leva a trava ao zero a zero depois de X R de lucro (stop movel)
const PROTEGE = process.env.PROTEGE ? Number(process.env.PROTEGE) : null;
const HALVING = Date.UTC(2024, 3, 20) / 1000;   // 20/04/2024 00:00 UTC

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

/* ── velas desde o halving ─────────────────────────────────────────────── */
const normaliza = lista => lista.map(c => Array.isArray(c)
  ? { time: Math.floor(Number(c[0]) / 1000), open: +c[1], high: +c[2], low: +c[3], close: +c[4], volume: +c[5], taker: +c[9] }
  : { time: Math.floor(Number(c.time) / 1000), open: +c.open, high: +c.high, low: +c.low, close: +c.close, volume: +(c.volume || c[5] || 0), taker: +(c.taker || c[9] || 0) });

async function pagina(tf, desde) {
  // cache em disco por tempo: rodar a matriz de testes não repagina a série
  const arquivo = join(tmpdir(), `vectra-velas-${tf}-${desde}.json`);
  try {
    const salvo = JSON.parse(await readFile(arquivo, 'utf8'));
    if (Array.isArray(salvo) && salvo.length) return salvo;
  } catch (e) { /* sem cache ainda */ }
  const baixado = await paginaRede(tf, desde);
  try { await mkdir(dirname(arquivo), { recursive: true }); await writeFile(arquivo, JSON.stringify(baixado)); } catch (e) {}
  return baixado;
}

async function paginaRede(tf, desde) {
  // a API devolve no máximo 1000 velas por chamada: anda pelo startTime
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

/* ── motor ────────────────────────────────────────────────────────────── */
const SAIDA = process.env.SAIDA || 'neon+cvd';
const CFG = { ativo: 'BTCUSDT', tf: TF, alvos: 'atr', filtro: FILTRO, hedge: PROTECAO, sinal: SINAL, lote: 0.01, rearmes: REARMES, limiar: LIMIAR,
  alvoTrava: ALVO_TRAVA, corte: CORTE_TRAVA, veto: VETO, travaModo: TRAVA, alvo: ALVO_R,
  reversao: SAIDA
  };
// sem REARME no ambiente vale o padrão do motor
// o motor pede os tempos maiores por window.fetchCandles; no Node isso é a
// mesma paginação, guardada por tempo para não repetir as chamadas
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
Object.assign(R.config, CFG);
if (FATOR != null) R.config.fator = FATOR;
if (REARME != null) R.config.rearmarTravas = REARME;
if (REARME_MODO) R.config.rearmeModo = REARME_MODO;
if (PROTEGE != null) R.config.protegeDepois = PROTEGE;

const todas = await pagina(TF, HALVING);
const velas = todas.filter(c => c.time >= HALVING);
await R.preparar(velas);
const n = R.estado.velas.length;
for (let i = 0; i < n; i++) R.passo(true);
const ciclos = R.estado.teste.ciclos;
const ind = R.estado.ind;

// o custo vem do próprio motor (uma só fonte): antes havia aqui uma cópia que
// cobrava cada fill da escada ao lote inteiro e escondia o custo real.
const custoCiclo = q => R.custoCiclo(q);

const bruto = ciclos.reduce((s, q) => s + q.total, 0);
const custos = ciclos.reduce((s, q) => s + custoCiclo(q), 0);
const ganhos = ciclos.filter(q => q.total > 0).length;
const dias = (R.estado.velas[n - 1].time - R.estado.velas[0].time) / 86400;

// os primeiros 500 ciclos: é o "ciclo de 500 períodos" pedido
const p500 = ciclos.slice(0, 500);
// quebra por ano de SAÍDA: o limiar tem de ser escolhido em 2024-2025 e
// testado em 2026, sem olhar para o que 2026 fez.
const porAno = {};
ciclos.forEach(q => {
  const ano = new Date(velas[Math.min(q.saida, velas.length - 1)].time * 1000).getUTCFullYear();
  const a = porAno[ano] || (porAno[ano] = { ciclos: 0, ganhos: 0, bruto: 0, custos: 0 });
  a.ciclos++;
  a.bruto += q.total;
  a.custos += custoCiclo(q);
  if (q.total > 0) a.ganhos++;
});
Object.keys(porAno).forEach(a => {
  const x = porAno[a];
  x.acerto = +(x.ganhos / (x.ciclos || 1) * 100).toFixed(1);
  x.bruto = +x.bruto.toFixed(2);
  x.custos = +x.custos.toFixed(2);
  x.liquido = +(x.bruto - x.custos).toFixed(2);
  x.perdas = x.ciclos - x.ganhos;
  delete x.ganhos;
});

const r500 = {
  ciclos: p500.length,
  acerto: +(p500.filter(q => q.total > 0).length / (p500.length || 1) * 100).toFixed(1),
  bruto: +p500.reduce((s, q) => s + q.total, 0).toFixed(2),
  custos: +p500.reduce((s, q) => s + custoCiclo(q), 0).toFixed(2)
};
r500.liquido = +(r500.bruto - r500.custos).toFixed(2);

// posição viva no fim da série: sem isto um ciclo aberto some do resultado
const ultima = R.estado.velas[n - 1];
let aberto = 0;
const viva = R.estado.teste.pos;
if (viva) {
  aberto = (ultima.close - viva.entrada) * viva.lado * viva.tamanho;
  viva.travas.forEach(t => { if (t.estado === 'aberta') aberto += (ultima.close - t.preco) * t.lado * t.tamanho; });
}
const custoAberto = viva ? custoCiclo({ tamanho: viva.tamanho, entrada: viva.entrada, precoSaida: ultima.close, reentradas: viva.reentradas, lista: viva.travas, motivo: 'zero' }) : 0;

const resumo = {
  tf: TF, sinal: SINAL, filtro: FILTRO, protecao: PROTECAO, veto: VETO || 'nenhum',
  de: new Date(R.estado.velas[0].time * 1000).toISOString().slice(0, 10),
  ate: new Date(R.estado.velas[n - 1].time * 1000).toISOString().slice(0, 10),
  velas: n, dias: +dias.toFixed(0), ciclos: ciclos.length,
  acerto: +(ganhos / ciclos.length * 100).toFixed(1),
  bruto: +bruto.toFixed(2), custos: +custos.toFixed(2), liquido: +(bruto - custos).toFixed(2),
  porCiclo: +(bruto / ciclos.length).toFixed(2),
  aberto: +aberto.toFixed(2),
  custoAberto: +custoAberto.toFixed(2),
  liquidoComAberto: +(bruto - custos + aberto - custoAberto).toFixed(2),
  porAno: porAno,
  primeiros500: r500
};

/* ── features de cada entrada, para comparar ganhos e perdas ───────────── */
const pos = q => (q.lado === 1 ? 'compra' : 'venda');
const feat = q => {
  const i = q.i;
  const rsi = ind.rsi[i], ma55 = ind.ma55[i], ma200 = ind.ma200[i], atr = ind.atr[i];
  const d = (t) => {
    // hora/dia no fuso de Brasília
    const dt = new Date(t * 1000);
    return { h: dt.getUTCHours() - 3, wd: dt.getUTCDay() };
  };
  const t = R.estado.velas[i].time;
  const { h, wd } = d(t);
  return {
    rsi: rsi == null ? null : +rsi.toFixed(1),
    acima200: ma200 == null ? null : +(((q.entrada - ma200) / ma200) * 100).toFixed(2),
    base: ma55 != null && ma200 != null ? (ma55 >= ma200 ? 'alta' : 'baixa') : null,
    atrPct: atr == null ? null : +((atr / q.entrada) * 100).toFixed(2),
    hora: h, dia: wd, lado: pos(q), rearmes: q.reentradas || 0
  };
};

const perdas = ciclos.filter(q => q.total <= 0).map(q => ({ ...feat(q), total: q.total, motivo: q.motivo, r: +q.r.toFixed(2) }));
const vitorias = ciclos.filter(q => q.total > 0).map(q => ({ ...feat(q), total: q.total, motivo: q.motivo, r: +q.r.toFixed(2) }));
const media = (arr, k) => {
  const v = arr.map(x => x[k]).filter(x => typeof x === 'number');
  return v.length ? +(v.reduce((s, x) => s + x, 0) / v.length).toFixed(2) : null;
};
const comparativo = {
  perdas: { n: perdas.length, rsi: media(perdas, 'rsi'), acima200: media(perdas, 'acima200'), atrPct: media(perdas, 'atrPct'), compra: perdas.filter(p => p.lado === 'compra').length },
  vitorias: { n: vitorias.length, rsi: media(vitorias, 'rsi'), acima200: media(vitorias, 'acima200'), atrPct: media(vitorias, 'atrPct'), compra: vitorias.filter(p => p.lado === 'compra').length }
};

// por hora e por dia da semana, nas perdas
const agrupa = (lista, k) => {
  const o = {};
  lista.forEach(x => { const key = x[k]; o[key] = o[key] || { n: 0, total: 0 }; o[key].n++; o[key].total += x.total; });
  return Object.fromEntries(Object.entries(o).sort((a, b) => a[0] - b[0]).map(([k2, v]) => [k2, { n: v.n, total: +v.total.toFixed(2) }]));
};

/* ── filtros candidatos: o que aconteceria sem as piores entradas ──────── */
const filtros = [
  ['RSI extremo (compra só acima de 60, venda só abaixo de 40)', q => q.lado === 'compra' ? ind.rsi[q.i] > 60 : ind.rsi[q.i] < 40],
  ['não comprar mais de 8% acima da EMA 200', q => !(q.lado === 'compra' && ind.ma200[q.i] && (q.entrada - ind.ma200[q.i]) / ind.ma200[q.i] > 0.08)],
  ['não vender mais de 8% abaixo da EMA 200', q => !(q.lado === -1 && ind.ma200[q.i] && (ind.ma200[q.i] - q.entrada) / ind.ma200[q.i] > 0.08)],
  ['só operar a favor da base (já é o filtro base)', q => ind.ma55[q.i] != null && ind.ma200[q.i] != null && (q.lado === 1 ? ind.ma55[q.i] >= ind.ma200[q.i] : ind.ma55[q.i] <= ind.ma200[q.i])],
  ['ATR acima de 1,5% (volatilidade mínima)', q => ind.atr[q.i] / q.entrada > 0.015]
];
const efeitos = filtros.map(([nome, f]) => {
  const ficam = ciclos.filter(f);
  const b = ficam.reduce((s, q) => s + q.total, 0);
  return { nome, ciclos: ficam.length, bruto: +b.toFixed(2), cortadas: ciclos.length - ficam.length };
});

// RAIO-X DAS TRAVAS: separa a escada (alvo/corte) da contra-ordem do stop,
// com o custo de 2 fills por trava, para ver de onde vem o negativo.
if (process.env.DIAG) {
  const escada = { total: 0, alvo: 0, alvoBruto: 0, corte: 0, corteBruto: 0, custo: 0 };
  const porNivel = {};
  let hedgeBruto = 0, hedgeCiclos = 0, principalTotal = 0, comRearme = { n: 0, total: 0, ganhos: 0 };
  const comEscadaNeg = { n: 0, total: 0 };
  const rPorRearme = {};
  ciclos.forEach(q => {
    principalTotal += q.principal + (q.hedge || 0);
    if (q.hedge) { hedgeBruto += q.hedge; hedgeCiclos++; }
    (q.lista || []).forEach(t => {
      escada.total++;
      escada.bruto = (escada.bruto || 0) + t.resultado;
      const custo = 2 * (0.0004 * t.preco * t.tamanho + 0.01 * t.tamanho);
      escada.custo += custo;
      const niv = porNivel[t.nivel] || (porNivel[t.nivel] = { n: 0, alvo: 0, corte: 0, bruto: 0, custo: 0 });
      niv.n++; niv.bruto += t.resultado; niv.custo += custo;
      if (t.estado === 'alvo') { escada.alvo++; escada.alvoBruto += t.resultado; niv.alvo++; }
      else if (t.estado === 'corte') { escada.corte++; escada.corteBruto += t.resultado; niv.corte++; }
    });
    if ((q.travas || 0) < 0) { comEscadaNeg.n++; comEscadaNeg.total += q.travas; }
    if (q.reentradas) {
      comRearme.n++; comRearme.total += q.total; if (q.total > 0) comRearme.ganhos++;
      const k = q.reentradas;
      const a = rPorRearme[k] || (rPorRearme[k] = { n: 0, total: 0 });
      a.n++; a.total += q.total;
    }
  });
  const arred = x => +x.toFixed(2);
  console.log(JSON.stringify({
    resumo: resumo, escada: {
      travas: escada.total, bruto: arred(escada.bruto || 0), custo: arred(escada.custo),
      liquido: arred((escada.bruto || 0) - escada.custo),
      alvo: { n: escada.alvo, bruto: arred(escada.alvoBruto) },
      corte: { n: escada.corte, bruto: arred(escada.corteBruto) },
      mediaPorTrava: arred((escada.bruto || 0) / (escada.total || 1)),
      custoPorTrava: arred(escada.custo / (escada.total || 1))
    },
    porNivel: Object.keys(porNivel).sort((a, b) => a - b).map(k => ({ nivel: +k, ...porNivel[k], bruto: arred(porNivel[k].bruto), custo: arred(porNivel[k].custo) })),
    contraOrdem: { ciclos: hedgeCiclos, bruto: arred(hedgeBruto) },
    ciclosComEscadaNegativa: { n: comEscadaNeg.n, total: arred(comEscadaNeg.total) },
    principal: arred(principalTotal),
    rearmes: { n: comRearme.n, total: arred(comRearme.total), ganhos: comRearme.ganhos,
      porNumero: Object.keys(rPorRearme).sort((a, b) => a - b).map(k => ({ rearmes: +k, n: rPorRearme[k].n, total: arred(rPorRearme[k].total) })) }
  }, null, 1));
  process.exit(0);
}

if (process.env.RESUME) {
  console.log([TF, SINAL, 'rearmes=' + REARMES,     'limiar=' + LIMIAR, 'alvoTrava=' + ALVO_TRAVA, 'corte=' + CORTE_TRAVA, 'ciclos=' + resumo.ciclos, 'acerto=' + resumo.acerto + '%',
    'bruto=' + resumo.bruto, 'custos=' + resumo.custos, 'liquido=' + resumo.liquido,
    'perdas=' + comparativo.perdas.n, 'aberto=' + resumo.aberto,
    'com_aberto=' + resumo.liquidoComAberto,
    'anos=' + JSON.stringify(porAno)].join(' | '));
  process.exit(0);
}

console.log(JSON.stringify({
  resumo,
  comparativo,
  perdas_por_motivo: agrupa(ciclos.filter(q => q.total <= 0), 'motivo'),
  perdas_por_lado: agrupa(ciclos.filter(q => q.total <= 0), 'lado'),
  perdas_por_hora: agrupa(perdas, 'hora'),
  perdas_por_dia: agrupa(perdas, 'dia'),
  efeitos,
  piores: perdas.slice().sort((a, b) => a.total - b.total).slice(0, 10),
  melhores: vitorias.slice().sort((a, b) => b.total - a.total).slice(0, 5)
}, null, 1));
