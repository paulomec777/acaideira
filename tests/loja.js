// Sobe o server.js de verdade com banco descartável e Mercado Pago imitado. Nenhum teste sai para a internet; dados fictícios.
const assert = require('node:assert/strict');
const Module = require('node:module');
const crypto = require('node:crypto');
const catalogo = require('../public/js/catalogo.js');
const { sobeBanco } = require('./banco.js');

const banco = sobeBanco();
const rotas = {}, mp = {}, relogios = [];
const espera = ms => new Promise(r => setTimeout(r, ms));

function mpFalso() {
  Object.assign(mp, { pagamentos: new Map(), porChave: new Map(), links: [], falhar: 0, perderResposta: 0, demoraDoLink: 0, foraDaBusca: new Set() });
}
let numero = 1000;
mp.cria = (pedido, valor, status = 'pending') => {
  const id = String(++numero);
  mp.pagamentos.set(id, { id: Number(id), status, external_reference: pedido, transaction_amount: valor, transaction_amount_refunded: 0, point_of_interaction: { transaction_data: { qr_code: 'PIX-FICTICIO-' + id, qr_code_base64: '' } } });
  return mp.pagamentos.get(id);
};
async function fetchFalso(url, o = {}) {
  await espera(2);
  const u = new URL(url), resp = (j, status = 200) => ({ ok: status < 400, status, json: async () => structuredClone(j) });
  assert.equal(u.host, 'api.mercadopago.com', 'nenhum outro endereço pode ser chamado no teste');
  if (mp.falhar > 0) { mp.falhar--; return resp({ message: 'fora do ar' }, 503); }
  const b = o.body && JSON.parse(o.body), entrega = j => { if (mp.perderResposta > 0) { mp.perderResposta--; throw new Error('conexão caiu depois de cobrar'); } return resp(j); };
  if (o.method === 'POST' && u.pathname === '/v1/payments') {
    const k = o.headers['X-Idempotency-Key'];
    if (!mp.porChave.has(k)) mp.porChave.set(k, mp.cria(b.external_reference, b.transaction_amount));
    return entrega(mp.porChave.get(k));
  }
  if (o.method === 'POST' && u.pathname === '/checkout/preferences') {
    await espera(mp.demoraDoLink);
    mp.links.push({ ...b, url: 'https://mp.ficticio/pagar/' + (mp.links.length + 1) });
    return entrega({ id: 'p' + mp.links.length, init_point: mp.links.at(-1).url });
  }
  if (u.pathname === '/v1/payments/search') return resp({ results: [...mp.pagamentos.values()].filter(p => p.external_reference === u.searchParams.get('external_reference') && !mp.foraDaBusca.has(p.id)) });
  if (u.pathname.startsWith('/merchant_orders/')) return resp({ payments: [...mp.pagamentos.values()].map(p => ({ id: p.id })) });
  if (u.pathname.startsWith('/v1/payments/')) { const p = mp.pagamentos.get(u.pathname.split('/').pop()); return p ? resp(p) : resp({ message: 'not found' }, 404); }
  throw new Error('chamada inesperada ' + u.pathname);
}

if (banco) {
  const app = { disable() {}, set() {}, use() {}, listen() {}, get(p, ...f) { rotas['GET ' + p] = f; }, post(p, ...f) { rotas['POST ' + p] = f; } };
  const express = Object.assign(() => app, { json: () => null, static: () => null });
  const carrega = Module._load;
  Module._load = function (nome, ...resto) {
    if (nome === 'express') return express;
    if (nome === '@supabase/supabase-js') return { createClient: () => banco.cliente() };
    return carrega.call(this, nome, ...resto);
  };
  mpFalso();
  global.fetch = fetchFalso;
  Object.assign(process.env, { SUPABASE_URL: 'http://banco.ficticio', SUPABASE_SERVICE_ROLE_KEY: 'ficticia', MP_ACCESS_TOKEN: 'ficticio' });
  delete process.env.PUBLIC_URL;
  console.error = console.warn = () => {};
  // As tarefas de minuto em minuto são chamadas pelos testes, sem esperar o relógio
  const real = global.setInterval;
  global.setInterval = (f, ms) => { relogios.push({ f, ms }); return { unref() {} }; };
  require('../server.js');
  global.setInterval = real;
}
const passaUmMinuto = () => relogios.find(r => r.ms === 60000).f();

let rede = 0;
async function chama(rota, { body, params, query } = {}) {
  const res = { codigo: 200, status(c) { this.codigo = c; return this; }, json(j) { this.corpo = j; return this; }, sendStatus(c) { this.codigo = c; return this; }, setHeader() {}, type() { return this; }, send() { return this; } };
  const req = { body, params, query: query || {}, ip: '10.0.0.' + (++rede) };
  for (const f of rotas[rota]) { let segue = false; await f(req, res, () => { segue = true; }); if (!segue) break; }
  return res;
}
const envia = body => chama('POST /api/pedidos', { body: JSON.parse(JSON.stringify(body)) });
const avisa = pay => chama('POST /api/mp/webhook', { body: { type: 'payment', data: { id: String(pay.id) } } });
const REF = { tipo: 'pronto', i: 0, t: 0 }, PRECO = catalogo.precoDoItem(REF);
const pedido = (extra = {}) => ({ chave: crypto.randomUUID(), cliente: 'Cliente Teste', telefone: '(00) 00000-0000', modo: 'entrega', bairro: 'Bairro Teste', endereco: 'Rua Fictícia, 1', pagamento: 'dinheiro', itens: [{ qtd: 2, nome: 'Item', det: '', ref: REF }], ...extra });
const linhas = async (t, onde = 'true') => (await banco.sql(`select coalesce(json_agg(x order by x.criado_em), '[]') from ${t} x where ${onde};`, { papel: 'postgres' })).data;
const manda = async texto => { const r = await banco.sql(texto, { papel: 'postgres' }); if (r.error) throw r.error; return r.data; };
async function limpa() {
  mpFalso();
  await manda(`truncate pedidos, itens_esgotados, bairros, equipe cascade; insert into bairros (nome, taxa) values ('Bairro Teste', 5); update loja_config set modo_abertura = 'aberto', pedido_minimo = 0;`);
}
module.exports = { banco, mp, catalogo, REF, PRECO, chama, envia, avisa, pedido, linhas, manda, limpa, passaUmMinuto, chave: () => crypto.randomUUID(), semBanco: banco ? false : 'precisa do PostgreSQL instalado na máquina' };
