/* ── Vectra: um canto de estado só ────────────────────────────────────────
   Antes cada módulo abria o seu cartão fixo no canto e eles se cobriam:
   Imperial e Consenso ocupavam o mesmo retângulo, o Deriv entrava por cima
   da barra, o Vigia encostava na tabela de alvos. Aqui existe UM dock com
   abas: os cartões são adotados (o DOM deles é preservado, com os eventos),
   perdem a moldura própria e aparecem um por vez, na mesma linguagem visual. */

(function () {
  if (window.__vxLayout) return;
  window.__vxLayout = true;

  /* Um jogo unico de icones de linha: a barra misturava emoji (🛡 ⚔ 🤖 🗄)
     com glifos geometricos (◉ ◈ ◇ ●), cada um de um peso e de um tamanho, e
     era isso que deixava as abas com cara de colagem. */
  var IC = {
    mercado: '<path d="M3 17l5-6 4 4 4-7 5 6"/><path d="M3 21h18"/>',
    vigia: '<path d="M12 3l7 3v6c0 4.2-3 7.5-7 9-4-1.5-7-4.8-7-9V6l7-3z"/><path d="M9 12l2 2 4-4"/>',
    imperial: '<path d="M5 4l3 6h8l3-6"/><path d="M5 4v5a7 7 0 0 0 14 0V4"/><path d="M12 16v5"/><path d="M8 21h8"/>',
    consenso: '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
    deriv: '<path d="M3 17l6-6 4 4 8-8"/><path d="M21 7v5h-5"/>',
    rsi: '<path d="M4 4v16h16"/><path d="M7 15l3-4 3 2 4-6"/>',
    ciclos: '<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 3v6h-6"/>',
    vivo: '<path d="M4.9 19.1a10 10 0 0 1 0-14.2"/><path d="M7.8 16.2a6 6 0 0 1 0-8.4"/><circle cx="12" cy="12" r="1.8"/><path d="M16.2 7.8a6 6 0 0 1 0 8.4"/><path d="M19.1 4.9a10 10 0 0 1 0 14.2"/>',
    dados: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>'
  };
  function iconeTab(chave) {
    return '<svg class="vx-aba-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (IC[chave] || '') + '</svg>';
  }

  var CARTOES = [
    { id: 'vg-card', aba: 'Vigia', icone: 'vigia' },
    { id: 'imperial-card', aba: 'Imperial', icone: 'imperial' },
    { id: 'consenso-card', aba: 'Consenso', icone: 'consenso' },
    { id: 'deriv-card', aba: 'Deriv', icone: 'deriv' },
    { id: 'rsi-matrix-card', aba: 'RSI Matrix', icone: 'rsi' },
    { id: 'robo-ciclos-card', aba: 'Ciclos', icone: 'ciclos' },
    { id: 'robo-vivo-card', aba: 'Ao vivo', icone: 'vivo' },
    { id: 'impressor-card', aba: 'Dados', icone: 'dados' }
  ];
  var PRIMARIOS = ['inicio', 'codigo', 'vigia', 'estudos', 'imperial', 'consenso', 'rsi matrix', 'analise', 'alertas'];

  // Cartões que não cabem na coluna de 352px: em vez de espremer na gaveta,
  // eles abrem numa mesa de tela cheia (histórico e livro legíveis).
  var LARGOS = ['robo-ciclos-card', 'robo-vivo-card'];

  var dock, corpo, abas, idadeEl, abaAtiva = 'mercado';
  var mesa, corpoMesa, mesaCard = null;
  var adotados = {};      // id do cartão -> elemento
  var painelMercado = null;

  function fmt(v, casas) { return (typeof v === 'number' && isFinite(v)) ? v.toFixed(casas == null ? 2 : casas) : '--'; }
  function lerMercado() {
    try { return window.AtlasMercado ? window.AtlasMercado.ler() : null; } catch (e) { return null; }
  }

  function montarDock() {
    if (document.getElementById('vx-dock')) { dock = document.getElementById('vx-dock'); return; }
    dock = document.createElement('aside');
    dock.id = 'vx-dock';
    dock.innerHTML =
      '<div class="vx-dock-topo">' +
        '<span class="vx-marca">Estado</span>' +
        '<span class="vx-idade" id="vx-idade">--</span>' +
        '<button type="button" id="vx-dock-toggle" title="recolher o painel" aria-label="recolher o painel">⟩</button>' +
      '</div>' +
      '<div class="vx-dock-abas" role="tablist" id="vx-abas"></div>' +
      '<div class="vx-dock-corpo" id="vx-corpo"></div>';
    document.body.appendChild(dock);
    corpo = dock.querySelector('#vx-corpo');
    abas = dock.querySelector('#vx-abas');
    idadeEl = dock.querySelector('#vx-idade');

    dock.querySelector('#vx-dock-toggle').addEventListener('click', function () {
      dock.classList.toggle('recolhido');
      var r = dock.classList.contains('recolhido');
      this.textContent = r ? '⟨' : '⟩';
      this.title = r ? 'abrir o painel' : 'recolher o painel';
      try { localStorage.setItem('vxDockRecolhido', r ? '1' : '0'); } catch (e) {}
    });
    if (ehCelular()) dock.classList.add('recolhido');
    else { dock.classList.add('recolhido'); var bt = dock.querySelector('#vx-dock-toggle'); if (bt) { bt.textContent = '\u27e8'; bt.title = 'abrir o painel'; } }
    try { if (localStorage.getItem('vxDockRecolhido') === '1' && !ehCelular()) { dock.classList.add('recolhido'); dock.querySelector('#vx-dock-toggle').textContent = '⟨'; } } catch (e) {}

    montarPainelMercado();
    montarAbas();
  }

  function montarAbas() {
    var lista = [{ chave: 'mercado', rotulo: 'Mercado', icone: 'mercado' }];
    CARTOES.forEach(function (c) { lista.push({ chave: c.id, rotulo: c.aba, icone: c.icone }); });
    abas.innerHTML = lista.map(function (t) {
      return '<button type="button" class="vx-aba" role="tab" data-aba="' + t.chave + '" aria-selected="' +
        (t.chave === abaAtiva ? 'true' : 'false') + '">' + iconeTab(t.icone) + '<span>' + t.rotulo + '</span></button>';
    }).join('');
    abas.addEventListener('click', function (ev) {
      var b = ev.target.closest('.vx-aba');
      if (!b) return;
      var chave = b.getAttribute('data-aba');
      if (dock) dock.classList.remove('recolhido');   // toque do usuário abre a gaveta
      selecionar(chave);
      // o cartao do modulo so nasce quando a tela dele abre: a aba abre sozinha
      if (chave !== 'mercado' && !document.getElementById(chave)) setTimeout(function () { abrirModulo(chave); }, 30);
    });
    selecionar(abaAtiva);
  }

  function abrirDock() {
    // a coluna da mesa pode estar encolhida: cartão hospedado precisa dela aberta
    var work = document.getElementById('vx-work');
    if (work && work.classList.contains('vx-fechada')) {
      work.classList.remove('vx-fechada');
      var f = document.getElementById('vx-work-fold');
      if (f) f.textContent = '\u27e9';
      try { localStorage.setItem('vx_mesa_aberta', '1'); } catch (e) {}
    }
    if (!dock || !dock.classList.contains('recolhido')) return;
    dock.classList.remove('recolhido');
    var b = dock.querySelector('#vx-dock-toggle');
    if (b) { b.textContent = '\u27e9'; b.title = 'recolher o painel'; }
    try { localStorage.setItem('vxDockRecolhido', '0'); } catch (e) {}
  }

  // atalho fixo: com a coluna do estado recolhida as abas do dock medem 0px,
  // então o robô ficava inalcançável. Este botão abre a mesa direto.
  function criarAtalhoMesa() {
    if (document.getElementById('vx-mesa-abrir')) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.id = 'vx-mesa-abrir';
    // o cockpit (atlas-cockpit.js) adota todo flutuante solto no body e o
    // espreme na coluna; a classe vx-overlay é a lista de exceção dele e diz
    // que este atalho é de tela cheia, não um painel para empilhar
    b.className = 'vx-overlay';
    b.innerHTML = iconeTab('ciclos') + '<span>Robô em papel</span>';
    b.title = 'abrir o robô em tela cheia (histórico e livro)';
    b.addEventListener('click', function () { abrirMesa('robo-ciclos-card'); });
    document.body.appendChild(b);
  }

  function montarMesa() {
    criarAtalhoMesa();
    if (document.getElementById('vx-mesa')) {
      mesa = document.getElementById('vx-mesa');
      corpoMesa = mesa.querySelector('#vx-mesa-corpo');
      return;
    }
    mesa = document.createElement('section');
    mesa.id = 'vx-mesa';
    mesa.hidden = true;
    mesa.innerHTML =
      '<div class="vx-mesa-topo">' +
        '<span class="vx-mesa-titulo">Robô em papel</span>' +
        '<div class="vx-mesa-abas" role="tablist">' +
          '<button type="button" class="vx-aba vx-mesa-aba" role="tab" data-aba="robo-ciclos-card">' + iconeTab('ciclos') + '<span>Ciclos</span></button>' +
          '<button type="button" class="vx-aba vx-mesa-aba" role="tab" data-aba="robo-vivo-card">' + iconeTab('vivo') + '<span>Ao vivo</span></button>' +
        '</div>' +
        '<button type="button" class="vx-mesa-voltar" id="vx-mesa-voltar">‹ voltar ao gráfico</button>' +
      '</div>' +
      '<div class="vx-mesa-corpo" id="vx-mesa-corpo"></div>';
    document.body.appendChild(mesa);
    corpoMesa = mesa.querySelector('#vx-mesa-corpo');
    mesa.querySelector('.vx-mesa-abas').addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('.vx-mesa-aba') : null;
      if (!b) return;
      abrirMesa(b.getAttribute('data-aba'));
    });
    mesa.querySelector('#vx-mesa-voltar').addEventListener('click', fecharMesa);
  }

  // leva o cartão do robô para a mesa (sai da coluna estreita do estado)
  function abrirMesa(id) {
    if (LARGOS.indexOf(id) < 0) return;
    montarMesa();
    var el = adotados[id] || document.getElementById(id);
    if (!el) return;                       // o módulo ainda vai montar o cartão
    // idempotência: adotar() roda a cada mutação do DOM (o robô pinta muito),
    // e reanexar o cartão a cada uma forçava layout sem parar
    if (mesaCard === id && !mesa.hidden && el.parentElement === corpoMesa) return;
    abaAtiva = id;
    mesaCard = id;
    adotados[id] = el;
    // só o cartão da aba atual fica visível: os outros voltam para o dock
    Object.keys(adotados).forEach(function (k) { if (k !== id) adotados[k].hidden = true; });
    mesa.hidden = false;
    document.body.classList.add('vx-mesa-travada');
    el.hidden = false;
    el.style.display = 'block';
    corpoMesa.appendChild(el);
    [].forEach.call(mesa.querySelectorAll('.vx-mesa-aba'), function (b) {
      b.setAttribute('aria-selected', b.getAttribute('data-aba') === id ? 'true' : 'false');
    });
    // o gráfico nasceu estreito: depois de ganhar a tela, remede e redesenha
    setTimeout(function () {
      try { if (window.AtlasRoboCiclos && AtlasRoboCiclos.ajustar) AtlasRoboCiclos.ajustar(); } catch (e) {}
      try { if (window.AtlasRoboCiclos && AtlasRoboCiclos.desenhar) AtlasRoboCiclos.desenhar(); } catch (e) {}
      try { window.dispatchEvent(new Event('resize')); } catch (e) {}
    }, 90);
  }

  function fecharMesa() {
    if (!mesa || mesa.hidden) return;
    var el = mesaCard ? adotados[mesaCard] : null;
    if (el) { el.hidden = true; if (corpo) corpo.appendChild(el); }
    mesaCard = null;
    mesa.hidden = true;
    document.body.classList.remove('vx-mesa-travada');
    selecionar('mercado');
  }

  function selecionar(chave) {
    // Ciclos e Ao vivo não entram na gaveta: abrem a mesa de tela cheia
    if (LARGOS.indexOf(chave) >= 0) { abrirMesa(chave); return; }
    abaAtiva = chave;
    // cartão hospedado na mesa recolhida ficaria com largura zero: abre a mesa
    if (chave !== 'mercado') abrirDock();
    if (!abas) return;
    [].forEach.call(abas.querySelectorAll('.vx-aba'), function (b) {
      b.setAttribute('aria-selected', b.getAttribute('data-aba') === chave ? 'true' : 'false');
    });
    if (painelMercado) painelMercado.hidden = chave !== 'mercado';
    Object.keys(adotados).forEach(function (id) {
      var el = adotados[id];
      // visibilidade pelo atributo + CSS !important: o módulo dono do cartão
      // costuma reescrever o display dele a cada ciclo, e assim não briga
      el.hidden = id !== chave;
    });
    if (chave === 'mercado') pintarMercado();
  }

  /* ── aba Mercado: leitura única, com a idade do dado à mostra ──────── */
  function montarPainelMercado() {
    painelMercado = document.createElement('div');
    painelMercado.id = 'vx-mercado';
    painelMercado.innerHTML =
      '<div style="display:flex;align-items:baseline;gap:8px;padding:4px 2px 10px">' +
        '<span id="vx-preco" style="font:600 26px/1 var(--vx-num);color:#EAF4FB;letter-spacing:-.02em">--</span>' +
        '<span id="vx-simbolo" style="font-size:10.5px;letter-spacing:.12em;color:var(--vx-texto-fraco)"></span>' +
        '<span id="vx-fonte" style="margin-left:auto;font-size:10px;color:var(--vx-texto-fraco)"></span>' +
      '</div>' +
      lin('Gatilho 74.100', 'vx-gatilho') +
      lin('Termômetro 72.511', 'vx-termo') +
      lin('Stop do trailing', 'vx-stop') +
      lin('Distância ao stop', 'vx-dist') +
      '<div style="margin-top:10px;font-size:10.5px;line-height:1.5;color:var(--vx-texto-fraco)">' +
        'Leitura única de preço: cabeçalho, cartões e distâncias saem do mesmo instante.' +
      '</div>';
    corpo.appendChild(painelMercado);
  }
  function lin(rotulo, id) {
    return '<div style="display:flex;gap:8px;align-items:center;padding:7px 2px;border-bottom:1px solid rgba(255,255,255,.04)">' +
      '<span style="font-size:11px;color:var(--vx-texto-fraco)">' + rotulo + '</span>' +
      '<span id="' + id + '" style="margin-left:auto;font:500 12.5px var(--vx-num);color:#D6E7F3">--</span></div>';
  }

  function pintarMercado() {
    if (!painelMercado) return;
    var m = lerMercado();
    var el = function (id) { return document.getElementById(id); };
    if (m && m.preco) {
      if (el('vx-preco')) el('vx-preco').textContent = (window.VXnum ? VXnum.preco(m.preco) : '$' + fmt(m.preco));
      if (el('vx-simbolo')) el('vx-simbolo').textContent = (m.simbolo || '') + (m.tf ? ' · ' + m.tf : '');
      if (el('vx-fonte')) el('vx-fonte').textContent = m.fonte || '';
      if (el('vx-gatilho')) {
        var d = m.preco - 74100;
        el('vx-gatilho').textContent = (d >= 0 ? '+' : '') + fmt(d) + (d < 0 ? ' abaixo' : ' acima');
        el('vx-gatilho').style.color = d >= 0 ? 'var(--vx-alta)' : 'var(--vx-texto)';
      }
      if (el('vx-termo')) {
        var t = m.preco - 72511;
        el('vx-termo').textContent = (t >= 0 ? '+' : '') + fmt(t) + (t < 0 ? ' abaixo' : ' acima');
        el('vx-termo').style.color = t < 0 ? 'var(--vx-alta)' : 'var(--vx-baixa)';
      }
    }
    var e = (window.AtlasTrailing && window.AtlasTrailing.estado) ? window.AtlasTrailing.estado() : null;
    if (e) {
      if (el('vx-stop')) el('vx-stop').textContent = fmt(e.stop);
      if (el('vx-dist')) el('vx-dist').textContent = fmt(e.distancia) + ' (' + fmt(e.distanciaPercentual, 3) + '%)';
    }
    if (idadeEl && m && m.idade != null) {
      idadeEl.textContent = m.idade < 1000 ? 'agora' : Math.round(m.idade / 1000) + 's';
      idadeEl.style.color = m.idade > 15000 ? 'var(--vx-baixa)' : 'var(--vx-texto-fraco)';
    }
  }

  /* ── adoção dos cartões ─────────────────────────────────────────────── */
  function adotar() {
    CARTOES.forEach(function (c) {
      if (adotados[c.id]) return;
      var el = document.getElementById(c.id);
      if (!el) return;
      // limpa o posicionamento próprio: quem posiciona agora é o dock
      el.style.position = 'static';
      el.style.inset = 'auto';
      el.style.width = '100%';
      el.style.maxWidth = '100%';
      el.style.maxHeight = 'none';
      el.style.margin = '0';
      el.style.zIndex = 'auto';
      el.classList.add('vx-hospedado');
      el.hidden = true;
      el.style.removeProperty('display');
      corpo.appendChild(el);
      adotados[c.id] = el;
    });
    if (abaAtiva !== 'mercado' && adotados[abaAtiva]) selecionar(abaAtiva);
  }

  // abre a tela do módulo quando o cartão dela ainda não existe
  function abrirModulo(id) {
    var alvo = { 'vg-card': 'vigia', 'imperial-card': 'imperial', 'consenso-card': 'consenso', 'deriv-card': 'deriv', 'rsi-matrix-card': 'rsi matrix' }[id];
    if (!alvo) return;
    var itens = [].slice.call(document.querySelectorAll('.side-nav .nav-item'));
    for (var i = 0; i < itens.length; i++) {
      var t = (itens[i].innerText || itens[i].title || '').toLowerCase();
      if (t.indexOf(alvo) >= 0) {
        try { itens[i].click(); } catch (e) {}
        abrirDock();
        setTimeout(function () { adotar(); selecionar(id); abrirDock(); }, 260);
        return;
      }
    }
  }

  /* ── lateral: oito itens e um "mais" ───────────────────────────────── */
  function agruparLateral() {
    var nav = document.querySelector('.side-nav');
    if (!nav || document.getElementById('nav-mais')) return;
    var itens = [].slice.call(nav.querySelectorAll('.nav-item'));
    if (itens.length <= 9) return;

    var maisLista = document.createElement('div');
    maisLista.id = 'nav-mais-lista';
    var extra = [];
    itens.forEach(function (it) {
      var t = (it.innerText || it.title || '').toLowerCase();
      var primario = PRIMARIOS.some(function (p) { return t.indexOf(p) >= 0; });
      if (!primario) extra.push(it);
    });
    if (!extra.length) return;
    extra.forEach(function (it) { maisLista.appendChild(it); });

    var botao = document.createElement('button');
    botao.type = 'button';
    botao.id = 'nav-mais';
    botao.textContent = '⋯  MAIS  (' + extra.length + ')';
    botao.title = 'mais telas do painel';
    botao.addEventListener('click', function () {
      var aberto = maisLista.classList.toggle('aberto');
      botao.textContent = (aberto ? '−  MENOS' : '⋯  MAIS  (' + extra.length + ')');
    });

    nav.appendChild(botao);
    nav.appendChild(maisLista);

    // abrir uma tela escondida pelo "mais" também acende a aba certa
    extra.forEach(function (it) {
      it.addEventListener('click', function () {
        setTimeout(function () {
          CARTOES.forEach(function (c) {
            var el = document.getElementById(c.id);
            if (el && el.style.display !== 'none' && getComputedStyle(el).display !== 'none') selecionar(c.id);
          });
        }, 60);
      });
    });
  }

  /* O item da lateral é o comando: se ele abre um módulo que tem cartão,
     o cartão entra no dock já na aba dele — antes o módulo mostrava o cartão
     e o dock escondia, então o clique parecia morto.                        */
  function delegarLateral() {
    var nav = document.querySelector('.side-nav');
    if (!nav || nav.__vxDelegado) return;
    nav.__vxDelegado = true;
    nav.addEventListener('click', function (ev) {
      var it = ev.target.closest ? ev.target.closest('.nav-item') : null;
      if (!it) return;
      var t = (it.innerText || it.title || '').toLowerCase();
      var mapa = [['vigia', 'vg-card'], ['imperial', 'imperial-card'], ['consenso', 'consenso-card'], ['deriv', 'deriv-card'], ['rsi matrix', 'rsi-matrix-card']];
      for (var i = 0; i < mapa.length; i++) {
        if (t.indexOf(mapa[i][0]) >= 0) {
          (function (id) {
            setTimeout(function () { adotar(); selecionar(id); }, 180);
          })(mapa[i][1]);
          return;
        }
      }
    }, true);
  }

  /* A barra superior é uma faixa longa: a roda do mouse rola na horizontal,
     senão o que está fora da vista parece botão morto.                        */
  function rolarBarra() {
    var b = document.querySelector('.topbar') || document.querySelector('header');
    if (!b || b.__vxRoda) return;
    b.__vxRoda = true;
    b.addEventListener('wheel', function (e) {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (b.scrollWidth <= b.clientWidth) return;
      b.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
  }

  /* A barra de ferramentas de desenho caía embaixo da lateral: o bloco de
     navegação ficava por cima e comia o clique dos 19 botões. Aqui a barra é
     empurrada para fora da lateral e sobe de camada.                          */
  function libertarFerramentas() {
    var btn = document.querySelector('.tool-btn');
    if (!btn) return;
    var barra = btn.parentElement;
    if (!barra || barra.__vxLivre) return;
    barra.__vxLivre = true;
    var c = getComputedStyle(barra);
    if (c.position !== 'absolute' && c.position !== 'fixed') return;
    var lateral = document.querySelector('.side-nav');
    var largura = lateral ? Math.round(lateral.getBoundingClientRect().width) : 56;
    barra.style.left = (largura + 12) + 'px';
    barra.style.right = 'auto';
    barra.style.zIndex = '85';
    barra.style.maxHeight = 'calc(100vh - 150px)';
    barra.style.overflowY = 'auto';
    barra.style.overflowX = 'hidden';
  }

  function ehCelular() {
    try { return window.matchMedia('(max-width: 820px)').matches; } catch (e) { return false; }
  }

  function ciclo() {
    adotar();
    // os módulos reescrevem o display do cartão deles; reafirma quem manda
    Object.keys(adotados).forEach(function (id) { adotados[id].hidden = id !== abaAtiva; });
    // na mesa o cartão manda: nada de o próprio módulo se esconder
    if (mesaCard && mesa && !mesa.hidden && adotados[mesaCard]) {
      var mc = adotados[mesaCard];
      if (mc.hidden) mc.hidden = false;
      if (!mc.style.display || mc.style.display === 'none') mc.style.display = 'block';
    }
    pintarMercado();
  }

  /* ── a abertura não pode segurar a tela ────────────────────────────────
     O splash ficava no DOM com z-index 99999, opacidade 1 e pointer-events
     auto depois de "terminar": a tela parecia pronta e NENHUM clique chegava
     nos botões — tudo caía nele. Aqui ele se despede sozinho e, no primeiro
     toque ou tecla, sai na hora.                                              */
  function encerrarSplash() {
    var s = document.getElementById('vectra-splash');
    if (!s) return;
    if (getComputedStyle(s).display === 'none') return;
    s.style.pointerEvents = 'none';
    s.style.transition = 'opacity 420ms ease';
    s.style.opacity = '0';
    try { s.classList.add('fechando'); } catch (e) {}
    setTimeout(function () {
      try {
        s.style.display = 'none';
        s.setAttribute('aria-hidden', 'true');
        if (s.parentNode) s.parentNode.removeChild(s);
      } catch (e) {}
    }, 520);
    try {
      document.body.style.overflow = '';
      document.documentElement.style.overflow = '';
      document.body.classList.remove('vx-travado', 'sem-scroll', 'loading');
    } catch (e) {}
  }

  function vigiarSplash() {
    var tentativas = 0;
    var t = setInterval(function () {
      tentativas++;
      var s = document.getElementById('vectra-splash');
      if (!s) { clearInterval(t); return; }
      var c = getComputedStyle(s);
      // assim que ele deixa de ser necessário (ou passa de 5s), sai de cena
      var pronto = c.opacity === '0' || c.display === 'none' || tentativas > 5;
      if (pronto) { encerrarSplash(); clearInterval(t); }
      if (tentativas > 20) clearInterval(t);
    }, 1000);
    ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(function (ev) {
      window.addEventListener(ev, function () { encerrarSplash(); }, { once: true, passive: true });
    });
  }

  function iniciar() {
    document.body.classList.add('vx');
    vigiarSplash();
    montarDock();
    montarMesa();
    adotar();
    delegarLateral();
    agruparLateral();
    rolarBarra();
    libertarFerramentas();
    setInterval(ciclo, 1000);
    try {
      new MutationObserver(function () { adotar(); }).observe(document.body, { childList: true, subtree: true });
    } catch (e) {}
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();
