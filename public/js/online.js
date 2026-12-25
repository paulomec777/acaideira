// Açaideira — modo online (servidor + banco de dados).
// Quando o site roda no servidor (Railway), este arquivo liga: pedidos gravados no banco,
// Pix/cartão pelo Mercado Pago, acompanhamento do pedido e painel da loja em tempo real.
// Só com o arquivo aberto direto no computador (demonstração) o site usa o modo WhatsApp com taxas de exemplo.
// Hospedado, enquanto a configuração da loja não chega, ninguém fecha pedido: as taxas da página são exemplos.
(function () {
  let API = null, SB = null, sessao = null, canal = null;
  const $id = id => document.getElementById(id);
  const esc = t => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- 1. Configuração da loja vinda do banco ----------
  const HOSPEDADO = location.protocol !== 'file:'; // demonstração só com o arquivo aberto no computador; qualquer outro endereço precisa do servidor
  let loja = HOSPEDADO ? 'carregando' : 'demo', tLoja = null; // carregando | erro | ok | demo
  const numero = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const configBoa = c => !!c && numero(c.pedidoMinimo) && typeof c.aberto === 'boolean' && Array.isArray(c.esgotados) && Array.isArray(c.bairros) && c.bairros.every(b => b && b.n && numero(b.t));
  async function buscaLoja() {
    clearTimeout(tLoja);
    let c = null; try { const r = await fetch('/api/config', { cache: 'no-store' }); c = r.ok ? await r.json() : null; } catch (e) {}
    if (loja === 'ok') return;
    if (configBoa(c)) { loja = 'ok'; aplicaLoja(c); } else { loja = 'erro'; tLoja = setTimeout(buscaLoja, 15000); }
    if (noAviso) telaCheckout(); // a pessoa está esperando nesta tela: atualiza sozinha
  }
  if (HOSPEDADO) buscaLoja();
  function aplicaLoja(c) {
    API = c; window.API_ONLINE = c;
    LOJA.whats = c.whatsapp; LOJA.tempoEntrega = c.tempoEntrega; LOJA.tempoRetirada = c.tempoRetirada; LOJA.pedidoMinimo = c.pedidoMinimo;
    BAIRROS.splice(0, BAIRROS.length, ...c.bairros);
    const st = $id('status');
    if (st) { st.textContent = c.aberto ? 'Aberto agora' : 'Fechado agora'; st.classList.toggle('aberto', c.aberto); st.classList.toggle('fechado', !c.aberto); }
    document.querySelectorAll('.area-loja').forEach(a => a.style.display = '');
    rotaOnline(); if (location.hash === '#painel') entraPainel();
  }

  // Tela no lugar do checkout enquanto a loja não respondeu. O WhatsApp aqui é só conversa: não leva pedido, taxa nem total.
  let noAviso = false;
  function avisoLoja() {
    noAviso = true;
    const esperando = loja === 'carregando';
    $id('dTitulo').textContent = 'Finalizar pedido';
    $id('dBody').innerHTML = `<div class="ok"><h3>${esperando ? 'Carregando taxas e horário…' : 'Não consegui carregar as taxas agora'}</h3>
      <p class="ok-p">${esperando ? 'Só um instante.' : 'Sua sacola está guardada e nada foi enviado. Esta tela tenta de novo sozinha.'}</p></div>`;
    $id('dFoot').innerHTML = esperando ? '' : `<button class="btn" type="button" id="tentaLoja">Tentar agora</button>
      <a class="btn sec" style="margin-top:8px" target="_blank" rel="noopener" href="https://wa.me/${LOJA.whats}?text=${encodeURIComponent('Oi! O site não carregou as taxas. Vocês estão atendendo e qual é a taxa para o meu bairro?')}">Perguntar à loja no WhatsApp</a>`;
    const b = $id('tentaLoja'); if (b) b.onclick = () => { loja = 'carregando'; avisoLoja(); buscaLoja(); };
  }
  const _telaSacola = telaSacola, _fechar = fechar;
  telaSacola = function () { noAviso = false; _telaSacola(); };
  fechar = function () { noAviso = false; _fechar(); };

  // ---------- 2. Checkout gravando no banco ----------
  const _telaCheckout = telaCheckout, _confirmar = confirmar;
  telaCheckout = function () {
    if (loja === 'carregando' || loja === 'erro') return avisoLoja();
    noAviso = false;
    _telaCheckout();
    if (!API) return;
    const av = document.querySelector('#dBody .aviso');
    if (av) av.innerHTML = API.pagamentoOnline
      ? ICO.cadeado + 'Pix e cartão online pelo <b>Mercado Pago</b>. O pedido é confirmado automaticamente quando o pagamento cair.'
      : ICO.cadeado + 'Pagamento online: a loja envia o Pix ou o link do Mercado Pago no seu WhatsApp.';
    if (!API.aberto) {
      const e = $id('f-err'); e.textContent = 'A loja está fechada agora. Você pode montar seu pedido, mas só consegue enviar no horário de funcionamento.'; e.style.display = 'block';
    }
    // No modo online este botão já envia o pedido, então o nome diz isso
    const bt = document.querySelector('#dFoot .btn.verde'); if (bt) bt.textContent = 'Enviar pedido';
  };
  function codigoPagamento() {
    if (ck.pag === 'pix') return 'pix_online';
    if (ck.pag === 'mp') return 'cartao_online';
    return { cartao: 'cartao_entrega', pix: 'pix_entrega', dinheiro: 'dinheiro' }[ck.local || 'cartao'];
  }
  // Uma chave por tentativa: se a internet cair e a pessoa tocar de novo, a loja recebe um pedido só
  // Fica guardada no aparelho por 20 minutos, para valer também se a página recarregar. É só um número sorteado, sem dado da pessoa.
  let enviando = false;
  const TENTATIVA = 'acaideira_tentativa', VALE = 20 * 60000;
  let tentativa = null;
  try { tentativa = JSON.parse(localStorage.getItem(TENTATIVA) || 'null'); } catch (e) {}
  function chaveDaTentativa() {
    if (!tentativa || typeof tentativa.k !== 'string' || !(Date.now() - tentativa.d < VALE)) tentativa = { k: novaChave(), d: Date.now() };
    try { localStorage.setItem(TENTATIVA, JSON.stringify(tentativa)); } catch (e) {}
    return tentativa.k;
  }
  function esqueceTentativa() { tentativa = null; try { localStorage.removeItem(TENTATIVA); } catch (e) {} }
  const novaChave = () => { const a = crypto.getRandomValues(new Uint8Array(16)), h = [...a].map(x => x.toString(16).padStart(2, '0')).join(''); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };
  confirmar = async function () {
    if (loja === 'demo') return _confirmar();
    if (!API || loja !== 'ok') return avisoLoja();
    if (enviando) return;
    salvaCampos();
    const err = $id('f-err'), tel = (ck.tel || '').replace(/\D/g, '');
    const falta = [!ck.nome && 'seu nome', tel.length < 10 && 'um WhatsApp válido com DDD', ck.modo === 'entrega' && !ck.bairro && 'o bairro', ck.modo === 'entrega' && !ck.rua && 'rua e número'].filter(Boolean);
    if (falta.length) { err.textContent = 'Falta preencher: ' + falta.join(', ') + '.'; err.style.display = 'block'; err.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    const btn = document.querySelector('#dFoot .btn.verde'); if (btn) { btn.disabled = true; btn.textContent = 'Enviando…'; }
    try { localStorage.setItem('acaideira_cliente', JSON.stringify({ nome: ck.nome, tel: ck.tel, bairro: ck.bairro, rua: ck.rua, ref: ck.ref })); } catch (e) {}
    let r, j;
    enviando = true; const chave = chaveDaTentativa();
    try {
      r = await fetch('/api/pedidos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        chave, cliente: ck.nome, telefone: ck.tel, modo: ck.modo, bairro: ck.bairro, endereco: ck.rua, referencia: ck.ref, obs: ck.obs,
        pagamento: codigoPagamento(), trocoPara: ck.trocov,
        itens: sacola.map(i => ({ qtd: i.qtd, nome: i.nome, det: i.det, ref: i.ref })) }) });
      j = await r.json();
    } catch (e) { j = { erro: 'Sem conexão. Tente de novo.' }; } finally { enviando = false; }
    if (r && (r.ok || r.status === 409)) esqueceTentativa(); // entrou, ou foi recusado de vez: a próxima tentativa é outro pedido
    // A loja parou de responder no meio da compra (o servidor diz com o código LOJA_FORA): a sacola fica e a tela volta quando as taxas carregarem.
    if (r && r.status === 503 && j.codigo === 'LOJA_FORA') { loja = 'erro'; avisoLoja(); clearTimeout(tLoja); tLoja = setTimeout(buscaLoja, 15000); return; }
    if (!r || !r.ok) { err.textContent = j.erro || 'Não foi possível enviar.'; err.style.display = 'block'; err.scrollIntoView({ behavior: 'smooth', block: 'center' }); if (btn) { btn.disabled = false; btn.textContent = 'Enviar pedido'; } return; }
    try { const l = JSON.parse(localStorage.getItem('acaideira_meus') || '[]'); l.unshift({ t: j.token, c: j.codigo, d: Date.now() }); localStorage.setItem('acaideira_meus', JSON.stringify(l.slice(0, 10))); } catch (e) {}
    const resumoSacola = sacola.map(i => `${i.qtd}× ${i.nome}`).join(', ');
    const linkLoja = linkWhatsLoja(j, sacola);
    sacola = []; atualiza();
    $id('dTitulo').textContent = 'Pedido #' + j.codigo;
    let html = '';
    if (j.pix) {
      html += `<div class="pix"><b>Pague com Pix para confirmar</b>
        ${j.pix.qrBase64 ? `<img class="qrimg" src="data:image/png;base64,${j.pix.qrBase64}" alt="QR Code Pix">` : ''}
        <div class="pixval">${brl(j.total)}</div>
        <button class="btn sec" type="button" id="copiaPix">${ICO.copiar}Copiar código Pix (copia e cola)</button>
        <small class="pixnome">O código vale ${Math.max(1, Math.round((new Date(j.pix.expiraEm) - Date.now()) / 60000))} min. Quando o pagamento cair, seu pedido é confirmado <b>sozinho</b>.</small></div>`;
    } else if (j.linkPagamento) {
      html += `<div class="pix"><b>Pague com cartão para confirmar</b><div class="pixval">${brl(j.total)}</div>
        <a class="btn verde" href="${esc(j.linkPagamento)}" target="_blank" rel="noopener">${ICO.cartao}Pagar no Mercado Pago</a>
        <small class="pixnome">Página segura do Mercado Pago. Seu pedido é confirmado assim que o pagamento for aprovado.</small></div>`;
    } else if (j.emAnalise) {
      html += `<div class="ok"><h3>Pagamento em análise</h3><p class="ok-p">Não pague de novo. Quando o Mercado Pago aprovar, seu pedido é confirmado sozinho.</p></div>`;
    } else {
      html += `<div class="ok"><div class="big">${ICO.coracao}</div><h3>${j.pago ? 'Pagamento confirmado!' : 'Pedido recebido!'}</h3><p class="ok-p">${(ck.pag === 'pix' || ck.pag === 'mp') && !API.pagamentoOnline ? 'A loja vai te enviar o pagamento no WhatsApp.' : 'A loja já está com seu pedido.'} ${ck.modo === 'entrega' ? 'Previsão: ' + LOJA.tempoEntrega + '.' : 'Fica pronto em cerca de ' + LOJA.tempoRetirada + '.'}</p></div>`;
    }
    if (ck.modo === 'entrega') html += `<div class="aviso">${ICO.cadeado}Seu <b>código de entrega</b> é <b style="font-size:18px">${esc(j.codigoEntrega)}</b>. Informe ao motoboy quando ele chegar.</div>`;
    html += `<div class="revisao"><div class="rv-h">Seu pedido</div><div class="rv-p">${esc(resumoSacola)}</div><div class="rv-i tot"><span>Total</span><b>${brl(j.total)}</b></div></div>`;
    $id('dBody').innerHTML = html;
    if (j.pix) $id('copiaPix').onclick = () => copiar(j.pix.copiaECola);
    // Avisa a loja: abre o WhatsApp da loja com o pedido já escrito (só aparece se a loja tiver número configurado)
    $id('dFoot').innerHTML = (linkLoja ? `<a class="btn wpp-btn" href="${esc(linkLoja)}" target="_blank" rel="noopener">Avisar a loja no WhatsApp</a>
      <small class="pixnome" style="display:block;text-align:center;margin:6px 0 8px">Abre o WhatsApp com o pedido #${esc(j.codigo)} pronto. É só tocar em enviar.</small>` : '')
      + `<a class="btn${linkLoja ? ' sec' : ''}" href="#pedido/${j.token}" onclick="fechar()">${ICO.pin}Acompanhar meu pedido</a>`;
  };

  // Número de WhatsApp que recebe os pedidos: vem da configuração da loja (painel da loja / tabela loja_config).
  // Se estiver vazio, o botão não aparece. Aceita com ou sem 55; guarda só os dígitos.
  function numeroLoja() {
    let d = String((API && API.whatsapp) || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.length <= 11) d = '55' + d;
    return d.length >= 12 && d.length <= 13 ? d : '';
  }
  const PAG_TXT = { pix_online: 'Pix online (pelo site)', cartao_online: 'Cartão online (Mercado Pago)', pix_entrega: 'Pix', cartao_entrega: 'Cartão na maquininha', dinheiro: 'Dinheiro' };
  // Mensagem do pedido para a loja, com o total e o código que o servidor gravou
  function msgPedidoLoja(j, itens) {
    const L = [`*NOVO PEDIDO #${j.codigo}* · feito pelo site`, '', `👤 ${ck.nome} · ${ck.tel}`];
    if (ck.modo === 'entrega') { L.push(`🛵 *Entrega* · ${ck.bairro}`, `📍 ${ck.rua}`); if (ck.ref) L.push(`↳ Referência: ${ck.ref}`); }
    else L.push('🏪 *Retirada na loja*');
    L.push('', '*Itens*');
    itens.forEach(i => { L.push(`• ${i.qtd}× ${i.nome}`); if (i.det) L.push(`   ${i.det}`); });
    const cod = codigoPagamento();
    let pag = PAG_TXT[cod] || cod;
    if (!cod.endsWith('online')) pag += ck.modo === 'entrega' ? ' na entrega' : ' na loja';
    if (cod === 'dinheiro') pag += ck.trocov ? ` (troco para R$ ${ck.trocov})` : ' (sem troco)';
    L.push('', `*Total: ${brl(j.total)}*`, `💰 Pagamento: ${pag}`);
    if (ck.obs) L.push(`📝 Obs: ${ck.obs}`);
    if (j.token) L.push('', `Acompanhar: ${location.origin}/#pedido/${j.token}`);
    return L.join('\n');
  }
  function linkWhatsLoja(j, itens) {
    const n = numeroLoja();
    return n ? `https://wa.me/${n}?text=${encodeURIComponent(msgPedidoLoja(j, itens))}` : '';
  }

  // ---------- 3. Página "Acompanhe seu pedido" ----------
  const ETAPAS = [['aguardando_pagamento', 'Aguardando pagamento', '⏳'], ['confirmado', 'Pedido confirmado', '✅'], ['em_producao', 'Montando seu açaí', '🥣'], ['saiu', 'Saiu para entrega', '🛵'], ['entregue', 'Entregue', '💜']];
  let timerAcomp = null;
  function rotaOnline() {
    const m = location.hash.match(/^#pedido\/([0-9a-f-]{36})$/i);
    let sec = $id('v-pedido');
    if (!m) { if (sec) sec.classList.remove('on'); clearInterval(timerAcomp); return; }
    if (!sec) { sec = document.createElement('section'); sec.className = 'view'; sec.id = 'v-pedido'; sec.innerHTML = '<div class="wrap ac" id="ac-box"></div>'; document.querySelector('#v-painel').after(sec); }
    document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s === sec));
    const carrega = async () => {
      const r = await fetch('/api/acompanhar/' + m[1]); const p = await r.json();
      if (!r.ok) { $id('ac-box').innerHTML = '<div class="al-card"><h4>Pedido não encontrado</h4></div>'; return; }
      const ent = p.modo === 'entrega';
      const lista = ETAPAS.filter(e => (p.pagamento.endsWith('online') || e[0] !== 'aguardando_pagamento')).map(e => e[0] === 'saiu' && !ent ? ['pronto', 'Pronto para retirar', '🏪'] : e).map(e => e[0] === 'entregue' && !ent ? ['entregue', 'Retirado', '💜'] : e);
      const atual = p.status === 'pronto' && ent ? 'saiu' : p.status;
      const ia = lista.findIndex(e => e[0] === atual);
      $id('ac-box').innerHTML = p.status === 'cancelado'
        ? `<div class="al-card"><h4>Pedido #${esc(p.codigo)} cancelado</h4><p>${p.pag_status === 'expirado' ? 'O pagamento não foi feito no prazo.' : p.pag_status === 'conferir' ? 'Recebemos seu pagamento depois do cancelamento. A loja vai conferir. Não pague de novo e fale com a loja.' : p.pag_status === 'estornado' ? 'O pagamento foi devolvido.' : 'Fale com a loja se tiver dúvidas.'}</p></div>`
        : `<span class="al-kick">ACOMPANHE SEU PEDIDO</span><h2 class="al-tit">Pedido #${esc(p.codigo)}</h2>
          <div class="ac-steps">${lista.map((e, i) => `<div class="ac-st ${i < ia ? 'feito' : i === ia ? 'agora' : ''}"><b>${e[2]}</b><span>${e[1]}</span></div>`).join('')}</div>
          ${ent && p.status !== 'entregue' ? `<div class="al-card ac-cod">🔐 Código de entrega: <b>${esc(p.codigo_entrega)}</b><small>Informe ao motoboy. Só ele finaliza a entrega com este código.</small></div>` : ''}
          <div class="al-card"><h4>Itens</h4>${p.itens.map(i => `<div class="al-lin"><span>${i.qtd}× ${esc(i.nome)}</span></div>`).join('')}<div class="al-lin"><b>Total</b><b>${brl(Number(p.total))}</b></div></div>
          <a class="al-big ac-ajuda" target="_blank" rel="noopener" href="https://wa.me/${API ? API.whatsapp : LOJA.whats}?text=${encodeURIComponent('Oi! Preciso de ajuda com o pedido #' + p.codigo)}">💬 Preciso de ajuda</a>`;
    };
    carrega(); clearInterval(timerAcomp); timerAcomp = setInterval(carrega, 8000); window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', () => { if (API) rotaOnline(); });

  // ---------- 4. Painel da loja em tempo real ----------
  function carregaSB() {
    return new Promise((ok, falha) => {
      if (window.supabase && window.supabase.createClient) return ok();
      const s = document.createElement('script'); s.src = 'js/supabase.js'; s.onload = ok; s.onerror = falha; document.head.appendChild(s);
    });
  }
  const DB2UI = { aguardando_pagamento: 'novo', confirmado: 'novo', em_producao: 'prep', pronto: 'saiu', saiu: 'saiu', entregue: 'fim' };
  const PAGTXT = { pix_online: 'Pix online', cartao_online: 'Cartão online (Mercado Pago)', pix_entrega: 'Pix na entrega', cartao_entrega: 'Cartão na maquininha na entrega', dinheiro: 'Dinheiro na entrega' };
  function linhaParaPedido(r) {
    let pagTxt = PAGTXT[r.pagamento] || r.pagamento;
    if (r.modo === 'retirada') pagTxt = pagTxt.replace('na entrega', 'na loja');
    if (r.pagamento === 'dinheiro' && r.troco_para) pagTxt += ` (troco para R$ ${Number(r.troco_para).toFixed(2).replace('.', ',')})`;
    if (r.pag_status === 'pago') pagTxt = (r.pagamento === 'pix_online' ? 'Pix' : 'Cartão') + ' — pago pelo QR do site';
    if (r.pag_manual_em) pagTxt = 'Pix — confirmado pela loja, sem aviso do Mercado Pago';
    if (r.pag_status === 'conferir') pagTxt = 'Pagamento online EM CONFERÊNCIA: veja o aviso no topo';
    if (r.pag_status === 'estornado') pagTxt = 'Pagamento online DEVOLVIDO ao cliente';
    return { id: r.id, num: r.codigo, cliente: r.cliente, tel: r.telefone, modo: r.modo, bairro: r.bairro, rua: r.endereco, ref: r.referencia, obs: r.obs,
      itens: r.itens, total: Number(r.total), pagTxt, st: DB2UI[r.status] || 'novo', db: r, hora: new Date(r.criado_em) };
  }
  async function carregaPedidos() {
    const desde = new Date(Date.now() - 20 * 3600e3).toISOString();
    const { data, error } = await SB.from('pedidos').select('*').gte('criado_em', desde).neq('status', 'cancelado').order('criado_em', { ascending: false });
    if (error) { toast('Erro ao carregar pedidos'); return; }
    const antes = new Set(pedidos.filter(p => p.db && p.db.status === 'confirmado').map(p => p.id));
    pedidos = data.map(linhaParaPedido);
    if (pedidos.some(p => p.db.status === 'confirmado' && !antes.has(p.id)) && antes.size + 1 > 0 && carregaPedidos.ja) alerta();
    carregaPedidos.ja = true;
    renderPainel();
    carregaConferir();
  }
  // Pagamentos que alguém da loja precisa olhar: pagou duas vezes, pagou depois do cancelamento ou o valor não bate
  const CONFERIR = {
    repetido: 'Pagou de novo um pedido que já estava pago. Devolva este pagamento no Mercado Pago.',
    cancelado: 'O pagamento chegou depois que o pedido foi cancelado. Aceite o pedido ou devolva o dinheiro no Mercado Pago.',
    valor_diferente: 'O valor pago é diferente do total do pedido. Confira no Mercado Pago.',
    sem_historico: 'Pedido antigo, que já teve um pagamento devolvido, recebeu outro. Confira no Mercado Pago antes de devolver.',
    valendo: 'Uma parte deste pagamento foi devolvida ao cliente. O pedido continua pago; confira se o valor está certo.' };
  const CONTESTADO = 'O cliente abriu uma disputa deste pagamento. Responda no Mercado Pago dentro do prazo de lá, e confira antes de entregar ou devolver.';
  async function carregaConferir() {
    const { data, error } = await SB.from('pagamentos').select('mp_id,valor,estornado,situacao,contestado_em,pedidos(codigo,cliente,total)').or('situacao.in.(repetido,cancelado,valor_diferente,sem_historico),and(situacao.eq.valendo,estornado.gt.0),contestado_em.not.is.null').is('resolvido_em', null).order('criado_em');
    let box = $id('al-conferir');
    if (error || !data.length) { box?.remove(); return; }
    if (!box) { box = document.createElement('div'); box.id = 'al-conferir'; box.className = 'al-card'; $id('tab-pedidos').prepend(box); }
    box.innerHTML = '<h4>⚠️ Pagamentos para conferir</h4>' + data.map(g => `<div class="al-conf"><p><b>Pedido #${esc(g.pedidos.codigo)}</b> · ${esc(g.pedidos.cliente)} · pagou ${brl(Number(g.valor))}${Number(g.estornado) ? `, devolvido ${brl(Number(g.estornado))}` : ''}</p>
      <p>${g.contestado_em ? CONTESTADO : CONFERIR[g.situacao]}<br><small>Número do pagamento: ${esc(g.mp_id)}</small></p>
      <div class="al-acts">${g.situacao === 'cancelado' && !(g.estornado > 0) && !g.contestado_em ? `<button class="al-b prim" data-pag="${esc(g.mp_id)}" data-acao="aceitar">Aceitar o pedido</button>` : ''}<button class="al-b" data-pag="${esc(g.mp_id)}" data-acao="resolvido">Já resolvi</button></div></div>`).join('');
    box.querySelectorAll('[data-pag]').forEach(b => b.onclick = async () => {
      if (!confirm(b.dataset.acao === 'aceitar' ? 'Aceitar o pedido? Ele volta para a lista de novos, já pago.' : 'Você já devolveu ou combinou com o cliente? O aviso vai sumir daqui.')) return;
      b.disabled = true;
      const { error: e } = await SB.rpc('resolve_pagamento', { p_mp_id: b.dataset.pag, p_acao: b.dataset.acao });
      if (e) { toast('Não deu certo: ' + e.message); b.disabled = false; return; }
      carregaPedidos();
    });
  }
  const _renderPainel = renderPainel;
  renderPainel = function () {
    _renderPainel();
    if (!API) return;
    document.querySelectorAll('.al-ped').forEach(card => {
      const n = card.querySelector('.al-ph b')?.textContent.replace('#', '');
      const p = pedidos.find(x => String(x.num) === n); if (!p || !p.db) return;
      if (p.db.status === 'aguardando_pagamento') {
        card.classList.add('aguard');
        card.querySelector('.al-acts').innerHTML = `<div class="al-pill aguarda">⏳ Aguardando pagamento online — confirma sozinho</div>${p.db.pagamento === 'pix_online' ? `<button class="al-b" onclick="confirmaManual('${p.id}')">✔ O Pix caiu na conta (confirmar manual)</button>` : ''}`;
      }
      if (p.modo === 'entrega' && p.st !== 'fim') card.querySelector('.al-mod').insertAdjacentHTML('beforeend', `<br><span>🔐 Código de entrega: <b>${esc(p.db.codigo_entrega)}</b></span>`);
    });
  };
  const _msgs = msgs;
  msgs = function (p) {
    const m = _msgs(p);
    if (API && p.db) {
      const link = `${location.origin}/#pedido/${p.db.token_acompanhamento}`;
      m.aceitar += `\n\n📍 Acompanhe aqui: ${link}` + (p.modo === 'entrega' ? `\n🔐 Seu código de entrega: ${p.db.codigo_entrega} (informe ao motoboy)` : '');
    }
    return m;
  };
  const UI2DB = (p, st) => st === 'prep' ? 'em_producao' : st === 'saiu' ? (p.modo === 'entrega' ? 'saiu' : 'pronto') : st === 'fim' ? 'entregue' : 'confirmado';
  const _mov = mov;
  mov = async function (n, st) {
    if (!API || !SB) return _mov(n, st);
    const p = pedidos.find(x => String(x.num) === String(n)); if (!p) return;
    if (p.db.status === 'aguardando_pagamento') { toast('Aguarde o pagamento ser confirmado'); return; }
    if (st === 'fim' && p.modo === 'entrega') {
      const c = prompt('Digite o código de entrega que o cliente informou ao motoboy:');
      if (c == null) return;
      const { data: certo, error: e } = await SB.rpc('finaliza_entrega', { p_pedido: p.id, p_codigo: c });
      if (e) toast('Não foi possível finalizar: ' + e.message);
      else if (!certo) alert('Código errado. Confira com o cliente antes de finalizar.');
      else toast('Pedido finalizado 💜');
      return carregaPedidos();
    }
    const { error } = await SB.from('pedidos').update({ status: UI2DB(p, st) }).eq('id', p.id);
    if (error) toast('Não foi possível atualizar'); else toast(st === 'prep' ? 'Pedido em produção ✅' : st === 'saiu' ? 'Etapa atualizada 🛵' : 'Pedido finalizado 💜');
    carregaPedidos();
  };
  const _volta = voltaPed;
  voltaPed = async function (n) {
    if (!API || !SB) return _volta(n);
    const p = pedidos.find(x => String(x.num) === String(n)); const o = ['novo', 'prep', 'saiu', 'fim']; const i = o.indexOf(p.st);
    if (i > 0) { await SB.from('pedidos').update({ status: UI2DB(p, o[i - 1]) }).eq('id', p.id); carregaPedidos(); }
  };
  const _cancela = cancelaPed;
  cancelaPed = async function (n) {
    if (!API || !SB) return _cancela(n);
    const p = pedidos.find(x => String(x.num) === String(n));
    if (!confirm('Cancelar o pedido #' + n + '?' + (p.db.pag_status === 'pago' ? ' Ele já está pago: a devolução do dinheiro é feita por você no Mercado Pago.' : ''))) return;
    await SB.from('pedidos').update({ status: 'cancelado' }).eq('id', p.id); carregaPedidos(); toast('Pedido cancelado');
  };
  window.confirmaManual = async function (id) {
    const motivo = prompt('Você viu este Pix na conta da loja? Escreva como conferiu (fica registrado com o seu acesso).');
    if (motivo === null) return;
    const { error } = await SB.rpc('confirma_manual', { p_pedido: id, p_motivo: motivo });
    toast(error ? 'Não foi possível confirmar: ' + error.message : 'Pagamento confirmado 💜'); carregaPedidos();
  };
  async function modoLoja(v) { await SB.from('loja_config').update({ modo_abertura: v, atualizado_em: new Date().toISOString() }).eq('id', 1); toast(v === 'auto' ? 'Loja no horário automático' : v === 'aberto' ? 'Loja ABERTA' : 'Loja FECHADA'); }
  window.modoLoja = modoLoja;

  async function entraPainel() {
    const box = document.querySelector('#v-painel .al');
    await carregaSB();
    if (!SB) SB = window.supabase.createClient(API.supabaseUrl, API.supabaseKey);
    const { data: { session } } = await SB.auth.getSession(); sessao = session;
    let login = $id('al-login');
    if (!sessao) {
      if (!login) { login = document.createElement('div'); login.id = 'al-login'; box.prepend(login); }
      [...box.children].forEach(c => { if (c !== login) c.style.display = 'none'; });
      login.innerHTML = `<div class="al-card al-loginbox"><span class="al-kick">ÁREA DA LOJA</span><h3>Entrar</h3>
        <label>E-mail</label><input class="in" id="lg-email" type="email" autocomplete="username">
        <label>Senha</label><input class="in" id="lg-senha" type="password" autocomplete="current-password">
        <div class="al-merr" id="lg-err"></div><button class="al-big" id="lg-btn">Entrar</button>
        <p class="al-obs">Primeiro acesso? <a href="#" id="lg-novo">Criar acesso da loja</a> (o dono libera depois).</p></div>`;
      const vai = async criar => {
        const email = $id('lg-email').value.trim(), password = $id('lg-senha').value;
        if (!email || password.length < 6) { $id('lg-err').textContent = 'Informe e-mail e senha (mínimo 6 caracteres).'; return; }
        const f = criar ? SB.auth.signUp({ email, password }) : SB.auth.signInWithPassword({ email, password });
        const { error, data } = await f;
        if (error) { $id('lg-err').textContent = error.message.includes('Invalid') ? 'E-mail ou senha incorretos.' : error.message; return; }
        if (criar && !data.session) { $id('lg-err').textContent = 'Acesso criado! Confirme o e-mail recebido e peça para liberar sua conta.'; return; }
        entraPainel();
      };
      $id('lg-btn').onclick = () => vai(false); $id('lg-novo').onclick = e => { e.preventDefault(); vai(true); };
      return;
    }
    if (login) login.remove();
    [...box.children].forEach(c => c.style.display = '');
    const { data: eq } = await SB.from('equipe').select('nome,papel').eq('user_id', sessao.user.id).maybeSingle();
    if (!eq) {
      box.insertAdjacentHTML('afterbegin', `<div class="al-card" id="al-semacesso"><h4>Conta aguardando liberação</h4><p>Peça ao dono da loja para liberar o e-mail <b>${esc(sessao.user.email)}</b>.</p><button class="al-b" onclick="sairLoja()">Sair</button></div>`);
      return;
    }
    $id('al-semacesso')?.remove();
    if (window.PAINEL_PAPEL) PAINEL_PAPEL(eq, SB);
    const top = document.querySelector('.al-topbtn');
    if (top && !$id('al-modo')) top.insertAdjacentHTML('afterbegin', `<select class="al-chip" id="al-modo" onchange="modoLoja(this.value)"><option value="auto">🕐 Horário automático</option><option value="aberto">🟢 Forçar aberto</option><option value="fechado">🔴 Forçar fechado</option></select><button class="al-chip" onclick="sairLoja()">Sair (${esc(eq.nome)})</button>`);
    const { data: cfg } = await SB.from('loja_config').select('modo_abertura').eq('id', 1).single();
    if (cfg) $id('al-modo').value = cfg.modo_abertura;
    document.querySelectorAll('.al-acoes,#al-guia').forEach(e => e.style.display = 'none');
    document.querySelectorAll('#tab-resumo .al-sec').forEach(e => e.style.display = 'none');
    await carregaPedidos();
    if (!canal) canal = SB.channel('pedidos-loja').on('postgres_changes', { event: '*', schema: 'public', table: 'pedidos' }, () => carregaPedidos()).on('postgres_changes', { event: '*', schema: 'public', table: 'pagamentos' }, () => carregaConferir()).subscribe();
  }
  window.sairLoja = async () => { await SB.auth.signOut(); location.reload(); };
  const _rota = rota;
  rota = function () { _rota(); if (API && location.hash === '#painel') entraPainel(); if (API) rotaOnline(); };
  window.addEventListener('hashchange', () => { if (API && location.hash === '#painel') entraPainel(); });
})();
