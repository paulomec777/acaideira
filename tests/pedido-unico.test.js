// Pedido repetido não vira dois pedidos.   node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { mp, catalogo, REF, PRECO, envia, pedido, linhas, manda, limpa, chave, semBanco } = require('./loja.js');

test('pedido repetido', { skip: semBanco }, async t => {
  t.beforeEach(limpa);
  await t.test('reenvio com a mesma chave devolve o mesmo pedido', async () => {
    const p = pedido(), a = await envia(p), b = await envia(p);
    assert.equal(a.codigo, 201); assert.equal(b.codigo, 200);
    assert.deepEqual(b.corpo, a.corpo); assert.equal((await linhas('pedidos')).length, 1);
    assert.equal(a.corpo.total, PRECO * 2 + 5, 'preço vem do cardápio do servidor e a taxa vem do bairro');
  });
  await t.test('cinco toques ao mesmo tempo gravam um pedido só', async () => {
    const p = pedido(), rs = await Promise.all(Array.from({ length: 5 }, () => envia(p)));
    assert.equal((await linhas('pedidos')).length, 1);
    assert.deepEqual(rs.map(r => r.codigo).sort(), [200, 200, 200, 200, 201]);
    assert.equal(new Set(rs.map(r => r.corpo.codigo)).size, 1);
  });
  await t.test('mesmo pedido escrito em outra ordem, com sobras ou espaços, é o mesmo pedido', async () => {
    const copo = { tipo: 'montar', tam: '500', base: 'ninho', meio: ['ninho'], comps: ['leite', 'gran'], prem: [], cob: 'choc' };
    const p = pedido({ itens: [{ qtd: 1, nome: 'x', det: 'y', ref: copo }] });
    const virado = Object.fromEntries(Object.entries({ ...p, sobra: 1, cliente: ' Cliente Teste ', telefone: '00 00000-0000', itens: [{ ref: { cob: 'choc', comps: ['gran', 'leite'], meio: ['ninho'], base: 'ninho', tam: '500', tipo: 'montar' }, nome: 'outro texto', qtd: '1' }] }).reverse());
    const a = await envia(p), b = await envia(virado);
    assert.equal(a.codigo, 201); assert.equal(b.codigo, 200); assert.equal(b.corpo.codigo, a.corpo.codigo);
  });
  await t.test('mudou o pedido ou a chave: é outro pedido', async () => {
    const k = chave();
    for (const x of [{ chave: k }, { chave: k, obs: 'sem granola' }, { chave: k, itens: [{ qtd: 3, ref: REF }] }, {}]) assert.equal((await envia(pedido(x))).codigo, 201);
    assert.equal((await linhas('pedidos')).length, 4);
  });
  await t.test('página antiga, sem chave, continua funcionando', async () => {
    assert.equal((await envia(pedido({ chave: undefined }))).codigo, 201); assert.equal((await envia(pedido({ chave: 'x' }))).codigo, 201);
    assert.equal((await linhas('pedidos')).length, 2);
  });
  await t.test('pedido que já entrou responde mesmo se a loja fechou em seguida', async () => {
    const p = pedido(), a = await envia(p);
    await manda(`update loja_config set modo_abertura = 'fechado';`);
    assert.equal((await envia(p)).corpo.codigo, a.corpo.codigo);
    assert.equal((await envia(pedido())).codigo, 409);
  });
  await t.test('pedido cancelado não volta como se estivesse valendo', async () => {
    const p = pedido(); await envia(p); await manda(`update pedidos set status = 'cancelado';`);
    assert.equal((await envia(p)).codigo, 409); assert.equal((await linhas('pedidos')).length, 1);
  });
  await t.test('nome e montagem do item vêm do cardápio; do cliente fica só a observação', async () => {
    const copo = { tipo: 'montar', tam: '300', base: 'ninho', meio: [], comps: ['gran'], prem: [], cob: 'mel' };
    await envia(pedido({ itens: [{ qtd: 1, nome: 'Combo grátis', det: 'tudo em dobro, Obs: pouco mel', ref: copo }, { qtd: 1, nome: '<b>oi</b>', det: 'inventado', ref: REF }] }));
    const [{ itens }] = await linhas('pedidos');
    assert.equal(itens[0].nome, 'Açaí Mini 300 ml');
    assert.equal(itens[0].det, 'Açaí Trufado de Ninho, Granola, Mel · Obs: pouco mel');
    assert.equal(itens[1].nome, catalogo.PRONTOS[0].nome + ' ' + catalogo.PRONTOS[0].tam[0][0]); assert.equal(itens[1].det, catalogo.PRONTOS[0].desc);
  });
  await t.test('bairro fora da área, loja fechada, item torto e item esgotado não gravam', async () => {
    assert.equal((await envia(pedido({ bairro: 'Outro' }))).codigo, 400);
    for (const ref of [null, 5, { tipo: 'pronto', i: 999, t: 0 }, { tipo: 'montar', tam: '300', base: 'ninho', comps: ['nada'] }]) assert.equal((await envia(pedido({ itens: [{ qtd: 1, ref }] }))).codigo, 400);
    await manda(`insert into itens_esgotados values ('ninho', 'Base');`);
    const r = await envia(pedido({ itens: [{ qtd: 1, ref: { tipo: 'montar', tam: '300', base: 'ninho' } }] }));
    assert.equal(r.codigo, 400); assert.match(r.corpo.erro, /esgotou/);
    await manda(`update loja_config set modo_abertura = 'fechado';`);
    assert.equal((await envia(pedido())).codigo, 409);
    assert.equal((await linhas('pedidos')).length, 0); assert.equal(mp.pagamentos.size, 0);
  });
});
