// Açaideira — servidor do site, pedidos e pagamentos
// Site estático + API de pedidos (Supabase) + Mercado Pago (Pix e cartão) com confirmação automática.
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');
const catalogo = require('./public/js/catalogo.js');

const {
  PORT = 3000,
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  SUPABASE_PUBLISHABLE_KEY,
  MP_ACCESS_TOKEN,          // opcional: sem ele, Pix/cartão online viram "a loja envia pelo WhatsApp"
  PUBLIC_URL,               // ex.: https://acaideira.up.railway.app (usado no aviso do Mercado Pago)
  PIX_MINUTOS = '15',
} = process.env;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Faltam SUPABASE_URL e/ou SUPABASE_SERVICE_ROLE_KEY nas variáveis de ambiente.');
  process.exit(1);
}
const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // o Railway fica na frente: assim o IP do cliente é o verdadeiro
// Cabeçalhos de segurança básicos (sem CSP por enquanto, porque o site usa scripts na própria página)
app.use((_q, r, next) => {
  r.setHeader('X-Content-Type-Options', 'nosniff');
  r.setHeader('X-Frame-Options', 'SAMEORIGIN');
  r.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  r.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  r.setHeader('Strict-Transport-Security', 'max-age=15552000');
  next();
});
app.use(express.json({ limit: '100kb' }));

// Limite contra pedidos falsos: no máximo 5 pedidos a cada 10 minutos por aparelho/rede
const LIMITE_PEDIDOS = 5, JANELA_MS = 10 * 60000, tentativas = new Map();
function limitePedidos(req, res, next) {
  const agora = Date.now(), ip = req.ip || 'sem-ip';
  const lista = (tentativas.get(ip) || []).filter(t => agora - t < JANELA_MS);
  if (lista.length >= LIMITE_PEDIDOS) return res.status(429).json({ erro: 'Muitos pedidos em pouco tempo. Espere alguns minutos ou chame a loja no WhatsApp.' });
  lista.push(agora); tentativas.set(ip, lista); next();
}
setInterval(() => { const agora = Date.now(); for (const [ip, l] of tentativas) if (!l.some(t => agora - t < JANELA_MS)) tentativas.delete(ip); }, JANELA_MS).unref();

// ---------- utilidades ----------
const TZ = 'America/Sao_Paulo';
function agoraLocal() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  const dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { dia, hm: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
}
function lojaAberta(cfg) {
  if (cfg.modo_abertura === 'aberto') return true;
  if (cfg.modo_abertura === 'fechado') return false;
  const { dia, hm } = agoraLocal();
  const h = cfg.horario?.[String(dia)];
  return !!(h && hm >= h[0] && hm < h[1]);
}
const so = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const reais = v => Math.round(v * 100) / 100;
// Stories cadastrados pela agência (se a tabela ainda não existir, o site segue sem eles)
async function lerDestaques() {
  try {
    const hoje = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
    const { data, error } = await db.from('destaques').select('titulo,texto,midia_url,tipo,botao_texto,botao_link,inicio,fim').eq('ativo', true).order('ordem');
    if (error) return [];
    return (data || []).filter(d => (!d.inicio || d.inicio <= hoje) && (!d.fim || d.fim >= hoje));
  } catch (e) { return []; }
}
async function lerConfig() {
  // Se qualquer leitura falhar, a loja não vende: sem isto, esgotado virava "tudo disponível" e taxa ausente virava R$ 0,00
  const [{ data: cfg, error: e1 }, { data: bairros, error: e2 }, { data: esg, error: e3 }] = await Promise.all([
    db.from('loja_config').select('*').eq('id', 1).single(),
    db.from('bairros').select('nome,taxa,ativo,ordem').eq('ativo', true).order('ordem'),
    db.from('itens_esgotados').select('item_id,nome'),
  ]);
  const valor = v => v !== null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
  const falha = e1 || e2 || e3 || (!cfg && 'sem configuração') || (!Array.isArray(bairros) && 'sem bairros') || (!Array.isArray(esg) && 'sem esgotados')
    || (!valor(cfg.pedido_minimo) && 'pedido mínimo inválido') || (bairros.some(b => !valor(b.taxa)) && 'taxa de bairro inválida');
  if (falha) throw Object.assign(new Error('Leitura da loja falhou: ' + (falha.message || falha)), { lojaFora: true });
  return { cfg, bairros, esgotados: esg };
}
async function mp(pathname, body, idem) {
  const r = await fetch('https://api.mercadopago.com' + pathname, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${MP_ACCESS_TOKEN}`, 'Content-Type': 'application/json', ...(idem ? { 'X-Idempotency-Key': idem } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`Mercado Pago ${r.status}: ${j.message || JSON.stringify(j).slice(0, 200)}`), { status: r.status });
  return j;
}

// ---------- API pública ----------
app.get('/api/config', async (_req, res) => {
  try {
    const { cfg, bairros, esgotados } = await lerConfig();
    res.json({
      aberto: lojaAberta(cfg), horario: cfg.horario, pedidoMinimo: Number(cfg.pedido_minimo),
      tempoEntrega: cfg.tempo_entrega, tempoRetirada: cfg.tempo_retirada, whatsapp: cfg.whatsapp,
      bairros: bairros.map(b => ({ n: b.nome, t: Number(b.taxa) })), esgotados: esgotados.map(e => e.item_id),
      pagamentoOnline: !!MP_ACCESS_TOKEN,
      destaques: await lerDestaques(),
      supabaseUrl: SUPABASE_URL, supabaseKey: SUPABASE_PUBLISHABLE_KEY,
    });
  } catch (e) { console.error(e); res.status(503).json({ codigo: 'LOJA_FORA', erro: 'Não foi possível carregar a loja.' }); }
});

// Lê o que o celular mandou e deixa só o que vale. Nome e montagem do item saem do cardápio do servidor, nunca do celular.
const lista = v => Array.isArray(v) ? v.map(x => so(x, 40)) : [];
function leItem(it) {
  const r = it?.ref || {};
  const ref = r.tipo === 'montar'
    ? { tipo: 'montar', tam: so(r.tam, 20), base: so(r.base, 40), meio: lista(r.meio), comps: lista(r.comps), prem: lista(r.prem), cob: so(r.cob, 40) || 'nenhuma' }
    : { tipo: 'pronto', i: Number.parseInt(r.i, 10), t: Number.parseInt(r.t, 10) };
  const feito = catalogo.descreveItem(ref);
  // A observação do cliente vem no fim da descrição ("Obs: ...")
  const obs = so((String(it?.det ?? '').match(/(?:^| · |, )Obs: ([\s\S]*)$/) || [])[1], 140);
  return { qtd: Math.max(1, Math.min(20, parseInt(it?.qtd, 10) || 1)), ref, obs, preco: catalogo.precoDoItem(ref),
    nome: feito?.nome, det: feito && feito.det + (obs ? `${feito.det ? ' · ' : ''}Obs: ${obs}` : '') };
}
function lePedido(b) {
  const modo = b.modo === 'retirada' ? 'retirada' : 'entrega', entrega = modo === 'entrega';
  const pagamento = PAGAMENTOS.includes(b.pagamento) ? b.pagamento : null;
  return {
    cliente: so(b.cliente, 80), telefone: so(b.telefone, 30).replace(/[^\d()+ -]/g, ''), modo,
    bairro: entrega ? so(b.bairro, 80) : null, endereco: entrega ? so(b.endereco, 160) : null,
    referencia: so(b.referencia, 120) || null, obs: so(b.obs, 300) || null, pagamento,
    troco: pagamento === 'dinheiro' && b.trocoPara ? Number(String(b.trocoPara).replace(',', '.')) || null : null,
    itens: Array.isArray(b.itens) && b.itens.length <= 30 ? b.itens.map(leItem) : [],
  };
}
// Pedido repetido (clique duplo, internet que caiu no meio, reenvio): o aparelho manda uma chave por tentativa.
// Chave + pedido já lido pelo servidor viram o id, e o banco não aceita dois pedidos com o mesmo id.
function idDaTentativa(chave, p) {
  if (typeof chave !== 'string' || !/^[0-9a-f-]{36}$/i.test(chave)) return null; // página antiga aberta no celular: segue como antes
  const base = [p.cliente, p.telefone.replace(/\D/g, ''), p.modo, p.bairro, p.endereco, p.referencia, p.obs, p.pagamento, p.troco,
    p.itens.map(({ qtd, obs, ref: r }) => [qtd, obs, r.tipo, ...(r.tipo === 'montar' ? [r.tam, r.base, [...r.meio].sort(), [...r.comps].sort(), [...r.prem].sort(), r.cob] : [r.i, r.t])])];
  const h = crypto.createHash('sha256').update(chave.toLowerCase() + JSON.stringify(base)).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
const CAMPOS_PEDIDO = 'id,codigo,cliente,total,token_acompanhamento,codigo_entrega,status,pagamento,pag_status,mp_payment_id,mp_link,criado_em';
async function pedidoJaFeito(id) {
  const { data, error } = await db.from('pedidos').select(CAMPOS_PEDIDO).eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
}
const prazoDoPedido = ped => new Date(new Date(ped.criado_em).getTime() + Number(PIX_MINUTOS) * 60000);
const dataMP = d => d.toISOString().replace('Z', '-00:00');
// Resposta para o cliente. Serve para o pedido novo e para o repetido, que recebe o mesmo código, o mesmo Pix ou o mesmo link.
async function respostaDoPedido(ped) {
  const total = Number(ped.total), codigo = ped.codigo;
  const resp = { codigo, total, token: ped.token_acompanhamento, codigoEntrega: ped.codigo_entrega, status: ped.status, pago: ped.pag_status === 'pago' };
  if (!MP_ACCESS_TOKEN || ped.status !== 'aguardando_pagamento') return resp;
  const notification_url = PUBLIC_URL ? `${PUBLIC_URL}/api/mp/webhook` : undefined;
  const exp = prazoDoPedido(ped);
  if (ped.pagamento === 'pix_online') {
    // Se a primeira resposta se perdeu, a mesma chave faz o Mercado Pago devolver a mesma cobrança
    const pay = ped.mp_payment_id ? await mp(`/v1/payments/${ped.mp_payment_id}`) : await mp('/v1/payments', {
      transaction_amount: total, payment_method_id: 'pix', description: `Açaideira pedido #${codigo}`,
      external_reference: ped.id, notification_url, date_of_expiration: dataMP(exp),
      payer: { email: `cliente+${codigo}@acaideira.app`, first_name: ped.cliente.split(' ')[0] },
    }, ped.id);
    if (!ped.mp_payment_id) await grava(db.from('pedidos').update({ mp_payment_id: String(pay.id) }).eq('id', ped.id).is('mp_payment_id', null));
    const tx = pay.point_of_interaction?.transaction_data || {};
    resp.pix = { copiaECola: tx.qr_code, qrBase64: tx.qr_code_base64, expiraEm: exp.toISOString() };
  } else if (ped.pagamento === 'cartao_online') {
    resp.linkPagamento = ped.mp_link || await criaLink(ped, total, notification_url, exp);
  }
  return resp;
}
// Só quem reserva cria o link no Mercado Pago. Os outros envios esperam por ele, para não sobrar link que aceite pagamento.
async function criaLink(ped, total, notification_url, exp) {
  let dono;
  for (let i = 0; !(dono = await grava(db.rpc('reserva_link', { p_pedido: ped.id }))); i++) {
    const { mp_link } = await pedidoJaFeito(ped.id);
    if (mp_link) return mp_link;
    if (i >= 24) throw new Error('link do cartão ainda não ficou pronto');
    await new Promise(r => setTimeout(r, 250));
  }
  const volta = `${PUBLIC_URL}/#pedido/${ped.token_acompanhamento}`;
  const pref = await mp('/checkout/preferences', {
    items: [{ title: `Açaideira pedido #${ped.codigo}`, quantity: 1, unit_price: total, currency_id: 'BRL' }],
    external_reference: ped.id, notification_url,
    back_urls: PUBLIC_URL ? { success: volta, pending: volta, failure: volta } : undefined,
    auto_return: PUBLIC_URL ? 'approved' : undefined,
    payment_methods: { excluded_payment_types: [{ id: 'ticket' }], installments: 1 },
    expires: true, expiration_date_to: dataMP(exp),
  }).catch(async e => { // não deu: solta na hora para a próxima tentativa, se a reserva ainda for deste envio
    await db.rpc('solta_link', { p_pedido: ped.id, p_dono: dono });
    throw e;
  });
  await grava(db.from('pedidos').update({ mp_link: pref.init_point }).eq('id', ped.id).is('mp_link', null));
  return (await pedidoJaFeito(ped.id)).mp_link;
}
async function grava(consulta) {
  const { data, error } = await consulta;
  if (error) throw error;
  return data;
}
async function respondeRepetido(res, ped) {
  if (MP_ACCESS_TOKEN && ped.status === 'aguardando_pagamento') {
    // O aviso do pagamento pode ter se perdido: pergunta antes de mostrar a cobrança de novo
    const emAnalise = await conferePedido(ped);
    ped = await pedidoJaFeito(ped.id);
    if (ped.status === 'aguardando_pagamento' && emAnalise) return res.status(200).json({ ...await respostaDoPedido({ ...ped, pagamento: null }), emAnalise: true });
    if (ped.status === 'aguardando_pagamento' && prazoDoPedido(ped) < new Date()) return res.status(409).json({ erro: 'O prazo para pagar esse pedido acabou. Toque em enviar de novo para fazer outro.' });
  }
  if (ped.status === 'cancelado') return res.status(409).json({ erro: ped.pag_status === 'conferir'
    ? `O pagamento do pedido #${ped.codigo} chegou depois do cancelamento. Não pague de novo: chame a loja no WhatsApp.`
    : 'Esse pedido foi cancelado. Toque em enviar de novo para fazer outro.' });
  return res.status(200).json(await respostaDoPedido(ped));
}

const PAGAMENTOS = ['pix_online', 'cartao_online', 'pix_entrega', 'cartao_entrega', 'dinheiro'];
app.post('/api/pedidos', limitePedidos, async (req, res) => {
  try {
    const b = req.body || {};
    const p = lePedido(b), id = idDaTentativa(b.chave, p);
    // Antes de conferir a loja: se o pedido já entrou, a resposta é ele mesmo, ainda que a loja tenha fechado agora
    const feito = id && await pedidoJaFeito(id);
    if (feito) return await respondeRepetido(res, feito);
    const { cfg, bairros, esgotados } = await lerConfig();
    const erros = [];
    if (!lojaAberta(cfg)) return res.status(409).json({ erro: 'A loja está fechada agora. Confira nosso horário.' });
    const { cliente, telefone, modo, pagamento } = p;
    if (cliente.length < 2) erros.push('nome');
    if (telefone.replace(/\D/g, '').length < 10) erros.push('WhatsApp com DDD');
    let taxa = 0, bairro = null, endereco = null;
    if (modo === 'entrega') {
      const bz = bairros.find(x => x.nome === p.bairro);
      if (!bz) erros.push('bairro atendido'); else { bairro = bz.nome; taxa = Number(bz.taxa); }
      endereco = p.endereco; if (endereco.length < 4) erros.push('rua e número');
    }
    if (!pagamento) erros.push('forma de pagamento');
    if (!p.itens.length) erros.push('itens');
    const itens = [];
    const esgIds = new Set(esgotados.map(e => e.item_id));
    for (const it of p.itens) {
      if (it.preco == null) { erros.push('um item do pedido mudou, monte de novo'); break; }
      const { ref } = it, usados = ref.tipo === 'montar' ? [ref.base, ...ref.meio, ...ref.comps, ...ref.prem] : [];
      const esg = usados.find(x => esgIds.has(x));
      if (esg) { erros.push('um item esgotou: ' + (esgotados.find(e => e.item_id === esg)?.nome || esg)); break; }
      itens.push({ qtd: it.qtd, nome: it.nome, det: it.det, preco: it.preco, ref });
    }
    if (erros.length) return res.status(400).json({ erro: 'Confira: ' + [...new Set(erros)].join(', ') + '.' });
    const subtotal = reais(itens.reduce((s, i) => s + i.preco * i.qtd, 0));
    if (modo === 'entrega' && subtotal < Number(cfg.pedido_minimo)) return res.status(400).json({ erro: `Pedido mínimo para entrega: R$ ${Number(cfg.pedido_minimo).toFixed(2)}` });
    const total = reais(subtotal + taxa);
    const online = pagamento === 'pix_online' || pagamento === 'cartao_online';
    const codigo = String(Date.now()).slice(-5) + crypto.randomInt(10);
    const { data: ped, error } = await db.from('pedidos').insert({
      ...(id ? { id } : {}), codigo, cliente, telefone, modo, bairro, endereco, referencia: p.referencia, obs: p.obs,
      itens, subtotal, taxa, total, pagamento, troco_para: p.troco,
      pag_status: online ? 'pendente' : 'na_entrega',
      status: online && MP_ACCESS_TOKEN ? 'aguardando_pagamento' : 'confirmado',
    }).select(CAMPOS_PEDIDO).single();
    if (error) {
      // Dois toques ao mesmo tempo: o outro gravou primeiro, então este devolve o pedido dele
      const outro = id && error.code === '23505' && await pedidoJaFeito(id);
      if (outro) return await respondeRepetido(res, outro);
      throw error;
    }
    res.status(201).json(await respostaDoPedido(ped));
  } catch (e) {
    console.error(e);
    if (e.lojaFora) return res.status(503).json({ codigo: 'LOJA_FORA', erro: 'Não conseguimos conferir taxas e itens agora. Seu pedido não foi enviado. Tente de novo em instantes.' });
    res.status(500).json({ erro: 'Não conseguimos registrar o pedido. Tente de novo ou chame no WhatsApp.' });
  }
});

// Acompanhamento do pedido pelo cliente (só com o token secreto do pedido)
app.get('/api/acompanhar/:token', async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.token)) return res.status(404).json({ erro: 'Pedido não encontrado.' });
  const { data: p } = await db.from('pedidos')
    .select('id,codigo,cliente,modo,bairro,itens,total,pagamento,pag_status,status,codigo_entrega,criado_em,atualizado_em')
    .eq('token_acompanhamento', req.params.token).maybeSingle();
  if (!p) return res.status(404).json({ erro: 'Pedido não encontrado.' });
  const { data: ev } = await db.from('pedido_eventos').select('status_para,criado_em').eq('pedido_id', p.id).order('criado_em');
  delete p.id;
  res.json({ ...p, eventos: ev || [] });
});

// Mercado Pago avisa aqui quando o pagamento muda. Nunca confiamos no corpo: consultamos o pagamento na API.
// Só responde "recebido" depois de gravar. Se algo falhar, responde erro e o Mercado Pago manda o aviso de novo.
app.post('/api/mp/webhook', async (req, res) => {
  try {
    if (!MP_ACCESS_TOKEN) return res.sendStatus(200);
    const tipo = req.body?.type || req.query.type || req.query.topic;
    const id = String(req.body?.data?.id || req.query['data.id'] || req.query.id || '');
    if (/^\d{1,30}$/.test(id)) {
      if (tipo === 'payment') await registraPagamento(await mp(`/v1/payments/${id}`));
      else if (tipo === 'merchant_order') {
        const mo = await mp(`/merchant_orders/${id}`);
        for (const x of mo.payments || []) await registraPagamento(await mp(`/v1/payments/${x.id}`));
      }
    }
    res.sendStatus(200);
  } catch (e) {
    console.error('webhook', e.message);
    res.sendStatus(e.status === 404 ? 200 : 500); // 404: esse pagamento não existe, não adianta repetir
  }
});
// O banco decide o que o pagamento significa (paga o pedido, veio repetido, veio depois do cancelamento), uma vez por número
async function registraPagamento(pay) {
  if (!/^[0-9a-f-]{36}$/i.test(pay.external_reference || '')) return;
  const situacao = await grava(db.rpc('registra_pagamento', {
    p_mp_id: String(pay.id), p_pedido: pay.external_reference, p_status: pay.status,
    p_valor: Number(pay.transaction_amount), p_estornado: Number(pay.transaction_amount_refunded) || 0, p_atualizado: pay.date_last_updated || null,
  }));
  if (['repetido', 'cancelado', 'valor_diferente', 'sem_historico'].includes(situacao)) console.warn(`pagamento ${pay.id} precisa de conferência: ${situacao}`);
}
// Pergunta ao Mercado Pago por tudo o que existe deste pedido. Devolve se há pagamento em análise.
async function conferePedido(ped) {
  const { results = [] } = await mp(`/v1/payments/search?external_reference=${ped.id}&sort=date_created&criteria=asc&limit=50`);
  // A busca pode demorar a mostrar uma cobrança nova: a que já conhecemos é consultada direto
  if (ped.mp_payment_id && !results.some(x => String(x.id) === ped.mp_payment_id)) results.push(await mp(`/v1/payments/${ped.mp_payment_id}`));
  for (const pay of results) await registraPagamento(pay);
  return results.some(x => ['in_process', 'authorized', 'in_mediation'].includes(x.status));
}

// Prazo do pagamento acabou: confere no Mercado Pago e só então cancela. Sem resposta dele, espera a próxima volta.
let expirando = false;
async function expiraPedidos() {
  if (expirando) return;
  expirando = true;
  try {
    const limite = new Date(Date.now() - (Number(PIX_MINUTOS) + 2) * 60000).toISOString();
    const vencidos = await grava(db.from('pedidos').select('id,mp_payment_id').eq('status', 'aguardando_pagamento').lt('criado_em', limite));
    for (const p of vencidos || []) {
      try {
        if (MP_ACCESS_TOKEN) await conferePedido(p);
        await grava(db.rpc('expira_pedido', { p_pedido: p.id }));
      } catch (e) { console.error('expira', p.id, e.message); }
    }
  } catch (e) { console.error('expira', e.message); } finally { expirando = false; }
}
setInterval(expiraPedidos, 60000);

// ---------- site ----------
// A página inicial leva o endereço do site nas etiquetas de prévia (WhatsApp, Google), que precisam de endereço completo
const fs = require('fs');
const htmlInicial = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
function paginaInicial(req, res) {
  const base = (PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
  res.setHeader('Cache-Control', 'no-cache');
  res.type('html').send(htmlInicial.split('__URL_SITE__').join(base));
}
app.get(['/', '/index.html'], paginaInicial);
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h', setHeaders: (r, f) => { if (f.endsWith('.html')) r.setHeader('Cache-Control', 'no-cache'); } }));
app.get('/health', (_q, r) => r.send('ok'));
app.listen(PORT, () => console.log(`Açaideira no ar na porta ${PORT}`));
