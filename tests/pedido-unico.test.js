// Pedido repetido não vira dois pedidos. Roda sem internet, sem banco real e sem instalar nada:
//   node --test tests/*.test.js
// Express, Supabase e Mercado Pago são imitados aqui; todos os dados são fictícios.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const crypto = require('node:crypto');
const catalogo = require('../public/js/catalogo.js');

const espera = () => new Promise(r => setTimeout(r, 2));
const banco = { pedidos: [], loja_config: [], bairros: [], itens_esgotados: [], destaques: [] };
function tabela(nome) {
  const q = { filtros: [], acao: 'ler' };
  const api = {
    select() { return api; }, order() { return api; },
    eq(c, v) { q.filtros.push(l => l[c] === v); return api; }, lt() { return api; },
    insert(l) { q.acao = 'inserir'; q.dado = l; return api; }, update(l) { q.acao = 'mudar'; q.dado = l; return api; },
    single() { q.um = true; return api; }, maybeSingle() { q.um = true; return api; },
    async executa() {
      await espera();
      const t = banco[nome];
      if (q.acao === 'inserir') {
        const l = { id: crypto.randomUUID(), token_acompanhamento: crypto.randomUUID(), codigo_entrega: '1234', criado_em: new Date().toISOString(), mp_payment_id: null, ...q.dado };
        if (t.some(x => x.id === l.id)) return { data: null, error: { code: '23505', message: 'chave repetida' } };
        t.push(l); return { data: { ...l }, error: null };
      }
      const achados = t.filter(l => q.filtros.every(f => f(l)));
      if (q.acao === 'mudar') { achados.forEach(l => Object.assign(l, q.dado)); return { data: null, error: null }; }
      return { data: q.um ? (achados[0] ? { ...achados[0] } : null) : achados.map(l => ({ ...l })), error: null };
    },
    then(ok, erro) { return api.executa().then(ok, erro); },
  };
  return api;
}

const rotas = {};
const appFalso = { disable() {}, set() {}, use() {}, listen() {}, get(p, ...f) { rotas['GET ' + p] = f; }, post(p, ...f) { rotas['POST ' + p] = f; } };
const expressFalso = Object.assign(() => appFalso, { json: () => null, static: () => null });
const carrega = Module._load;
Module._load = function (nome, ...resto) {
  if (nome === 'express') return expressFalso;
  if (nome === '@supabase/supabase-js') return { createClient: () => ({ from: tabela }) };
  return carrega.call(this, nome, ...resto);
};

const mp = { pagamentos: new Map(), porChave: new Map(), criados: 0, falhar: 0 };
global.fetch = async (url, o = {}) => {
  await espera();
  const u = new URL(url);
  assert.equal(u.host, 'api.mercadopago.com', 'nenhum outro endereço pode ser chamado no teste');
  const resposta = (j, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => j });
  if (mp.falhar > 0) { mp.falhar--; return resposta({ message: 'fora do ar' }, false); }
  if (o.method === 'POST' && u.pathname === '/v1/payments') {
    const k = o.headers['X-Idempotency-Key'];
    if (mp.porChave.has(k)) return resposta(mp.pagamentos.get(mp.porChave.get(k)));
    const b = JSON.parse(o.body), id = String(1000 + ++mp.criados);
    const p = { id, status: 'pending', external_reference: b.external_reference, transaction_amount: b.transaction_amount, point_of_interaction: { transaction_data: { qr_code: 'PIX-FICTICIO-' + id, qr_code_base64: '' } } };
    mp.pagamentos.set(id, p); mp.porChave.set(k, id); return resposta(p);
  }
  if (u.pathname.startsWith('/v1/payments/')) return resposta(mp.pagamentos.get(u.pathname.split('/').pop()));
  throw new Error('chamada inesperada ' + u.pathname);
};

process.env.SUPABASE_URL = 'http://banco.ficticio'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'ficticia'; process.env.MP_ACCESS_TOKEN = 'ficticio';
delete process.env.PUBLIC_URL;
console.error = () => {};
const intervalo = global.setInterval; global.setInterval = (...a) => { const t = intervalo(...a); t.unref(); return t; };
require('../server.js');
global.setInterval = intervalo;

let rede = 0;
async function chama(rota, { body, params, query } = {}) {
  const res = { codigo: 200, status(c) { this.codigo = c; return this; }, json(j) { this.corpo = j; return this; }, sendStatus(c) { this.codigo = c; return this; }, setHeader() {}, type() { return this; }, send() { return this; } };
  const req = { body, params, query: query || {}, ip: '10.0.0.' + (++rede) };
  for (const f of rotas[rota]) { let segue = false; await f(req, res, () => { segue = true; }); if (!segue) break; }
  return res;
}
const envia = body => chama('POST /api/pedidos', { body });
const REF = { tipo: 'pronto', i: 0, t: 0 }, PRECO = catalogo.precoDoItem(REF);
const pedido = (extra = {}) => ({ cliente: 'Cliente Teste', telefone: '(00) 00000-0000', modo: 'entrega', bairro: 'Bairro Teste', endereco: 'Rua Fictícia, 1', pagamento: 'dinheiro', itens: [{ qtd: 2, nome: 'Item', det: '', ref: REF }], ...extra });
const chave = () => crypto.randomUUID();

test.beforeEach(() => {
  banco.pedidos = []; banco.itens_esgotados = [];
  banco.loja_config = [{ id: 1, modo_abertura: 'aberto', pedido_minimo: 0 }];
  banco.bairros = [{ nome: 'Bairro Teste', taxa: 5, ativo: true }];
  mp.pagamentos.clear(); mp.porChave.clear(); mp.criados = 0; mp.falhar = 0;
});

test('reenvio com a mesma chave devolve o mesmo pedido', async () => {
  const p = pedido({ chave: chave() }), a = await envia(p), b = await envia(p);
  assert.equal(a.codigo, 201); assert.equal(b.codigo, 200);
  assert.deepEqual(b.corpo, a.corpo); assert.equal(banco.pedidos.length, 1);
  assert.equal(a.corpo.total, PRECO * 2 + 5, 'preço vem do cardápio do servidor e a taxa vem do bairro');
});
test('cinco toques ao mesmo tempo gravam um pedido só', async () => {
  const p = pedido({ chave: chave() }), rs = await Promise.all(Array.from({ length: 5 }, () => envia(p)));
  assert.equal(banco.pedidos.length, 1);
  assert.deepEqual(rs.map(r => r.codigo).sort(), [200, 200, 200, 200, 201]);
  assert.equal(new Set(rs.map(r => r.corpo.codigo)).size, 1);
});
test('mudou o pedido ou a chave: é outro pedido', async () => {
  const k = chave();
  await envia(pedido({ chave: k })); await envia(pedido({ chave: k, obs: 'sem granola' })); await envia(pedido({ chave: chave() }));
  assert.equal(banco.pedidos.length, 3);
});
test('página antiga, sem chave, continua funcionando', async () => {
  assert.equal((await envia(pedido())).codigo, 201); assert.equal((await envia(pedido({ chave: 'x' }))).codigo, 201);
  assert.equal(banco.pedidos.length, 2);
});
test('pedido que já entrou responde mesmo se a loja fechou em seguida', async () => {
  const p = pedido({ chave: chave() }), a = await envia(p);
  banco.loja_config[0].modo_abertura = 'fechado';
  assert.equal((await envia(p)).corpo.codigo, a.corpo.codigo);
  assert.equal((await envia(pedido({ chave: chave() }))).codigo, 409);
});
test('pedido cancelado não volta como se estivesse valendo', async () => {
  const p = pedido({ chave: chave() }); await envia(p); banco.pedidos[0].status = 'cancelado';
  assert.equal((await envia(p)).codigo, 409); assert.equal(banco.pedidos.length, 1);
});
test('Pix: reenvio mostra o mesmo código, sem segunda cobrança', async () => {
  const p = pedido({ chave: chave(), pagamento: 'pix_online' }), a = await envia(p), b = await envia(p);
  assert.ok(a.corpo.pix.copiaECola); assert.deepEqual(b.corpo.pix, a.corpo.pix); assert.equal(mp.criados, 1);
});
test('Pix: Mercado Pago caiu, a segunda tentativa aproveita o pedido', async () => {
  const p = pedido({ chave: chave(), pagamento: 'pix_online' }); mp.falhar = 1;
  assert.equal((await envia(p)).codigo, 500);
  const b = await envia(p);
  assert.equal(b.codigo, 200); assert.ok(b.corpo.pix.copiaECola); assert.equal(banco.pedidos.length, 1); assert.equal(mp.criados, 1);
});
test('aviso de pagamento simulado confirma só com o valor certo', async () => {
  await envia(pedido({ chave: chave(), pagamento: 'pix_online' }));
  const [pay] = mp.pagamentos.values(), avisa = async () => { await chama('POST /api/mp/webhook', { body: { type: 'payment', data: { id: pay.id } } }); await new Promise(r => setTimeout(r, 30)); };
  const certo = pay.transaction_amount; pay.status = 'approved'; pay.transaction_amount = 0.01; await avisa();
  assert.equal(banco.pedidos[0].status, 'aguardando_pagamento');
  pay.transaction_amount = certo; await avisa(); await avisa();
  assert.equal(banco.pedidos[0].status, 'confirmado'); assert.equal(banco.pedidos[0].pag_status, 'pago');
});
test('bairro fora da área, loja fechada e item esgotado não gravam', async () => {
  assert.equal((await envia(pedido({ chave: chave(), bairro: 'Outro' }))).codigo, 400);
  const copo = { tipo: 'montar', tam: catalogo.TAMANHOS[0].id, base: catalogo.BASES[0].id };
  banco.itens_esgotados = [{ item_id: copo.base, nome: 'Base' }];
  const r = await envia(pedido({ chave: chave(), itens: [{ qtd: 1, nome: 'Copo', det: '', ref: copo }] }));
  assert.equal(r.codigo, 400); assert.match(r.corpo.erro, /esgotou/);
  banco.loja_config[0].modo_abertura = 'fechado';
  assert.equal((await envia(pedido({ chave: chave() }))).codigo, 409);
  assert.equal(banco.pedidos.length, 0);
});
