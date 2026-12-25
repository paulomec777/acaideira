// Se a leitura da loja falha, ninguém fecha pedido com taxa de exemplo nem com item esgotado.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { semBanco, chama, envia, pedido, linhas, manda, limpa, mp } = require('./loja.js');

test('servidor com leitura quebrada', { skip: semBanco }, async t => {
  for (const tabela of ['loja_config', 'bairros', 'itens_esgotados']) await t.test(`${tabela} não responde: 503, nada gravado, e volta sozinho`, async () => {
    await limpa();
    await manda(`alter table ${tabela} rename to ${tabela}_fora;`);
    try {
      const c = await chama('GET /api/config'); assert.equal(c.codigo, 503); assert.equal(c.corpo.codigo, 'LOJA_FORA'); assert.ok(!c.corpo.bairros);
      const r = await envia(pedido({ pagamento: 'pix_online' })); assert.equal(r.codigo, 503); assert.equal(r.corpo.codigo, 'LOJA_FORA'); assert.match(r.corpo.erro, /não foi enviado/);
      assert.equal((await linhas('pedidos')).length, 0); assert.equal(mp.pagamentos.size, 0);
    } finally { await manda(`alter table ${tabela}_fora rename to ${tabela};`); }
    assert.equal((await chama('GET /api/config')).codigo, 200); assert.equal((await envia(pedido())).codigo, 201);
  });
  await t.test('taxa zero cadastrada vale; taxa sem valor para a loja', async () => {
    await limpa();
    await manda(`insert into bairros (nome, taxa) values ('Bairro Grátis', 0);`);
    const r = await envia(pedido({ bairro: 'Bairro Grátis' })); assert.equal(r.codigo, 201);
    assert.equal(Number((await linhas('pedidos'))[0].taxa), 0);
    await manda(`alter table bairros alter taxa drop not null; update bairros set taxa = null where nome = 'Bairro Teste';`);
    try { assert.equal((await chama('GET /api/config')).codigo, 503); assert.equal((await envia(pedido())).codigo, 503); }
    finally { await manda(`update bairros set taxa = 5 where taxa is null; alter table bairros alter taxa set not null;`); }
  });
  await t.test('nenhum bairro cadastrado: só retirada', async () => {
    await limpa(); await manda('truncate bairros;');
    assert.deepEqual((await chama('GET /api/config')).corpo.bairros, []);
    assert.equal((await envia(pedido())).codigo, 400);
    assert.equal((await envia(pedido({ modo: 'retirada' }))).codigo, 201);
  });
});

// A página de verdade (js/online.js), com os pedaços do index.html que ele usa imitados.
const codigo = fs.readFileSync(path.join(__dirname, '../public/js/online.js'), 'utf8');
const BOA = { aberto: true, pedidoMinimo: 0, bairros: [{ n: 'Bairro Teste', t: 5 }], esgotados: [], whatsapp: '5500000000000', tempoEntrega: 'x', tempoRetirada: 'y', pagamentoOnline: false };
function abrePagina(resposta, { protocol = 'https:', hostname = 'loja.exemplo' } = {}) {
  const el = {}, chamadas = [], tempos = [];
  const novo = () => ({ textContent: '', innerHTML: '', style: {}, classList: { toggle() {}, add() {}, remove() {} } });
  const c = { console, JSON, Date, Promise, Number, Array, String, Math, Object, RegExp, encodeURIComponent, URL,
    crypto, Uint8Array, location: { protocol, hostname, hash: '', origin: 'https://loja.exemplo' }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { getElementById: id => (id === 'tentaLoja' && !/tentaLoja/.test(el.dFoot?.innerHTML || '')) ? null : (el[id] ||= novo()), querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: novo() },
    addEventListener() {}, setTimeout: (f, ms) => { tempos.push({ f, ms }); return tempos.length; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    fetch: async (u, o) => { chamadas.push([u, o?.method || 'GET']); const r = typeof resposta.agora === 'function' ? await resposta.agora() : resposta.agora; if (!r) throw new Error('sem rede'); return { ok: r[0] < 400, status: r[0], json: async () => structuredClone(r[1]) }; },
    LOJA: { whats: '5500000000000' }, BAIRROS: [{ n: 'Exemplo', t: 3 }, { n: 'Outro bairro (combinar)', t: 0 }], ICO: {}, ck: { modo: 'entrega' }, sacola: [], conta: { checkout: 0, zap: 0 } };
  c.window = c;
  vm.createContext(c);
  // o que o index.html define e o online.js troca ou chama
  vm.runInContext(`var telaCheckout = () => { conta.checkout++ }, confirmar = () => { conta.zap++ }, telaSacola = () => {}, fechar = () => {}, abrir = () => {}, atualiza = () => {}, salvaCampos = () => {}, renderPainel = () => {}, toast = () => {}, brl = String;`, c);
  // o fim do arquivo é o painel da equipe, que usa outras partes da página; aqui interessa só o que vem antes dele
  const painel = codigo.indexOf('// ---------- 4. Painel da loja em tempo real'); assert.ok(painel > 0);
  vm.runInContext(codigo.slice(0, painel) + '\n})();', c);
  return { c, el, chamadas, tempos };
}
const respira = () => new Promise(r => setTimeout(r, 5));

test('página hospedada não fecha pedido sem a configuração da loja', async t => {
  const ruins = { 'erro 503': [503, {}], 'sem rede': null, 'resposta sem bairros': [200, { ...BOA, bairros: undefined }], 'taxa sem valor': [200, { ...BOA, bairros: [{ n: 'X', t: null }] }], 'sem pedido mínimo': [200, { ...BOA, pedidoMinimo: null }] };
  for (const [nome, ruim] of Object.entries(ruins)) await t.test(nome, async () => {
    const resp = { agora: ruim }, p = abrePagina(resp);
    p.c.telaCheckout(); assert.match(p.el.dBody.innerHTML, /Carregando/);
    await respira();
    p.c.telaCheckout(); await p.c.confirmar();
    assert.equal(p.c.conta.checkout, 0); assert.equal(p.c.conta.zap, 0);
    assert.match(p.el.dBody.innerHTML, /Não consegui carregar as taxas/);
    assert.ok(!/R\$|NOVO PEDIDO|Exemplo/.test(decodeURIComponent(p.el.dFoot.innerHTML)));
    assert.ok(p.chamadas.every(x => x[1] === 'GET'));
    resp.agora = [200, BOA]; p.tempos.find(x => x.ms === 15000).f(); await respira();
    assert.equal(p.c.conta.checkout, 1, 'a tela volta sozinha'); assert.deepEqual(p.c.BAIRROS.map(b => b.n), ['Bairro Teste']);
  });
  await t.test('endereço hospedado com "claude" no nome não vira demonstração', async () => {
    const p = abrePagina({ agora: null }, { hostname: 'loja.claude.exemplo' }); await respira();
    p.c.telaCheckout(); await p.c.confirmar(); assert.equal(p.c.conta.checkout, 0); assert.equal(p.c.conta.zap, 0);
  });
  await t.test('só arquivo local é demonstração: outro protocolo não fecha pedido sem a loja', async () => {
    for (const protocol of ['blob:', 'about:', 'http:']) { const p = abrePagina({ agora: null }, { protocol }); await respira(); p.c.telaCheckout(); await p.c.confirmar(); assert.equal(p.c.conta.checkout + p.c.conta.zap, 0, protocol); }
  });
  await t.test('loja cai na hora de enviar: avisa, guarda a sacola, não repete sozinha e volta com as taxas novas', async () => {
    const resp = { agora: [200, BOA] }, p = abrePagina(resp); await respira();
    p.c.sacola = [{ qtd: 1, nome: 'Item', det: '', ref: 'x' }];
    Object.assign(p.c.ck, { nome: 'Pessoa Teste', tel: '61900000000', bairro: 'Bairro Teste', rua: 'Rua 1' });
    p.c.telaCheckout(); assert.equal(p.c.conta.checkout, 1);
    resp.agora = [503, { codigo: 'LOJA_FORA', erro: 'Texto que pode mudar.' }]; await p.c.confirmar();
    assert.match(p.el.dBody.innerHTML, /sacola está guardada e nada foi enviado/); assert.equal(p.c.sacola.length, 1);
    const envios = () => p.chamadas.filter(x => x[1] === 'POST').length; assert.equal(envios(), 1);
    await p.c.confirmar(); assert.equal(envios(), 1, 'sem taxa conferida não envia');
    resp.agora = [200, { ...BOA, bairros: [{ n: 'Bairro Teste', t: 7 }] }]; p.tempos.filter(x => x.ms === 15000).at(-1).f(); await respira();
    assert.equal(p.c.conta.checkout, 2); assert.equal(p.c.BAIRROS[0].t, 7); assert.equal(p.c.sacola.length, 1); assert.equal(envios(), 1);
  });
  await t.test('arquivo aberto no computador continua na demonstração', async () => {
    const p = abrePagina({ agora: null }, { protocol: 'file:' });
    p.c.telaCheckout(); await p.c.confirmar();
    assert.equal(p.c.conta.checkout, 1); assert.equal(p.c.conta.zap, 1); assert.equal(p.chamadas.length, 0);
  });
});
