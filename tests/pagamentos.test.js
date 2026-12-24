// Pagamento repetido, atrasado, estornado ou com aviso perdido.   node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { banco, mp, chama, envia, avisa, pedido, linhas, manda, limpa, passaUmMinuto, semBanco } = require('./loja.js');

const online = (pagamento = 'cartao_online') => pedido({ pagamento });
const um = async () => (await linhas('pedidos'))[0];
const estado = async () => { const p = await um(); return [p.status, p.pag_status]; };
const situacoes = async () => (await linhas('pagamentos')).map(p => p.situacao);
const envelhece = min => manda(`update pedidos set criado_em = now() - interval '${min} minutes';`);
async function novo(tipo) { await envia(online(tipo)); const p = await um(); return { ...p, total: Number(p.total) }; }

test('pagamentos', { skip: semBanco }, async t => {
  t.beforeEach(limpa);

  await t.test('Pix: cinco envios juntos e um reenvio mostram o mesmo código, com uma cobrança', async () => {
    const p = online('pix_online'), rs = await Promise.all(Array.from({ length: 5 }, () => envia(p))); rs.push(await envia(p));
    assert.equal(mp.pagamentos.size, 1);
    assert.equal(new Set(rs.map(r => r.corpo.pix.copiaECola)).size, 1);
  });
  await t.test('cartão: cinco envios juntos e um reenvio entregam o mesmo link', async () => {
    mp.demoraDoLink = 400; // todos pedem o link antes de o primeiro ficar gravado
    const p = online(), rs = await Promise.all(Array.from({ length: 5 }, () => envia(p))), criados = mp.links.length; rs.push(await envia(p));
    assert.equal(new Set(rs.map(r => r.corpo.linkPagamento)).size, 1); assert.ok(rs[0].corpo.linkPagamento);
    assert.equal(mp.links.length, criados, 'reenvio não cria outro link');
    assert.equal((await linhas('pedidos')).length, 1);
    assert.ok(mp.links.every(l => l.expires && l.expiration_date_to), 'o link vence junto com o pedido');
  });
  for (const tipo of ['pix_online', 'cartao_online']) {
    await t.test(`${tipo}: Mercado Pago fora do ar, a segunda tentativa aproveita o pedido`, async () => {
      const p = online(tipo); mp.falhar = 1;
      assert.equal((await envia(p)).codigo, 500); const b = await envia(p);
      assert.equal(b.codigo, 200); assert.ok(b.corpo.pix || b.corpo.linkPagamento); assert.equal((await linhas('pedidos')).length, 1);
    });
    await t.test(`${tipo}: conexão caiu depois de criar a cobrança, não sobra segunda cobrança para o cliente`, async () => {
      const p = online(tipo); mp.perderResposta = 1;
      assert.equal((await envia(p)).codigo, 500); const b = await envia(p), c = await envia(p);
      assert.equal(b.codigo, 200); assert.deepEqual(c.corpo, b.corpo); assert.ok(mp.pagamentos.size <= 1);
    });
  }

  await t.test('aviso confirma só com o valor certo, uma vez só, mesmo com dez avisos juntos', async () => {
    const p = await novo(), pay = mp.cria(p.id, p.total, 'approved');
    await Promise.all(Array.from({ length: 10 }, () => avisa(pay)));
    assert.deepEqual(await estado(), ['confirmado', 'pago']); assert.deepEqual(await situacoes(), ['valendo']);
    assert.equal((await manda(`select to_json(count(*)) from pedido_eventos where status_para = 'confirmado';`)), 1);
  });
  await t.test('valor diferente não confirma e pede conferência', async () => {
    const p = await novo(); await avisa(mp.cria(p.id, 0.01, 'approved'));
    assert.deepEqual(await estado(), ['aguardando_pagamento', 'pendente']); assert.deepEqual(await situacoes(), ['valor_diferente']);
  });
  await t.test('dois pagamentos aprovados ao mesmo tempo: um vale, o outro vira alerta', async () => {
    const p = await novo(), a = mp.cria(p.id, p.total, 'approved'), b = mp.cria(p.id, p.total, 'approved');
    await Promise.all([avisa(a), avisa(b), avisa(a), avisa(b)]);
    assert.deepEqual((await situacoes()).sort(), ['repetido', 'valendo']); assert.deepEqual(await estado(), ['confirmado', 'pago']);
  });
  await t.test('devolver o repetido não mexe no pedido; devolver o que valia passa a valer o outro', async () => {
    const p = await novo(), a = mp.cria(p.id, p.total, 'approved'), b = mp.cria(p.id, p.total, 'approved');
    await avisa(a); await avisa(b);
    b.status = 'refunded'; await avisa(b); assert.deepEqual(await estado(), ['confirmado', 'pago']);
    const c = mp.cria(p.id, p.total, 'approved'); await avisa(c);
    a.status = 'refunded'; await avisa(a);
    assert.deepEqual(await estado(), ['confirmado', 'pago']); assert.equal((await um()).mp_payment_id, String(c.id));
    c.status = 'charged_back'; await avisa(c); assert.deepEqual(await estado(), ['confirmado', 'estornado']);
  });
  await t.test('consulta atrasada não desfaz o estorno nem a aprovação', async () => {
    const p = await novo(), a = mp.cria(p.id, p.total, 'approved'); await avisa(a);
    a.status = 'pending'; await avisa(a); assert.deepEqual(await estado(), ['confirmado', 'pago']);
    a.status = 'refunded'; await avisa(a); a.status = 'approved'; await avisa(a);
    assert.deepEqual(await estado(), ['confirmado', 'estornado']); assert.deepEqual(await situacoes(), ['estornado']);
  });
  await t.test('cartão recusado e depois aprovado confirma normalmente', async () => {
    const p = await novo(); await avisa(mp.cria(p.id, p.total, 'rejected')); await avisa(mp.cria(p.id, p.total, 'approved'));
    assert.deepEqual(await estado(), ['confirmado', 'pago']); assert.deepEqual(await situacoes(), ['recusado', 'valendo']);
  });

  await t.test('pagou depois do cancelamento: o pedido não volta sozinho e a loja é avisada', async () => {
    const p = await novo(); await manda(`update pedidos set status = 'cancelado';`);
    await avisa(mp.cria(p.id, p.total, 'approved'));
    assert.deepEqual(await estado(), ['cancelado', 'conferir']); assert.deepEqual(await situacoes(), ['cancelado']);
  });
  await t.test('cliente reenvia pedido cancelado que recebeu pagamento: não é mandado pagar de novo', async () => {
    const corpo = online(); await envia(corpo); const p = await um();
    await manda(`update pedidos set status = 'cancelado';`); await avisa(mp.cria(p.id, Number(p.total), 'approved'));
    const r = await envia(corpo); assert.equal(r.codigo, 409); assert.match(r.corpo.erro, /Não pague de novo/);
  });
  await t.test('prazo venceu sem pagamento: cancela; Mercado Pago fora do ar: espera', async () => {
    await novo(); await passaUmMinuto(); assert.deepEqual(await estado(), ['aguardando_pagamento', 'pendente']);
    await envelhece(18); mp.falhar = 1; await passaUmMinuto(); assert.deepEqual(await estado(), ['aguardando_pagamento', 'pendente']);
    await passaUmMinuto(); assert.deepEqual(await estado(), ['cancelado', 'expirado']);
  });
  await t.test('aviso se perdeu: a conferência antes de cancelar encontra o pagamento', async () => {
    const p = await novo(); mp.cria(p.id, p.total, 'approved'); await envelhece(18); await passaUmMinuto();
    assert.deepEqual(await estado(), ['confirmado', 'pago']);
  });
  await t.test('Pix pago que ainda não aparece na busca também é encontrado', async () => {
    await novo('pix_online'); const [pay] = mp.pagamentos.values(); pay.status = 'approved'; mp.foraDaBusca.add(pay.id);
    await envelhece(18); await passaUmMinuto(); assert.deepEqual(await estado(), ['confirmado', 'pago']);
  });
  await t.test('cartão em análise não é cancelado pelo prazo, e o reenvio não oferece pagar de novo', async () => {
    const corpo = online(); await envia(corpo); const p = await um(), pay = mp.cria(p.id, Number(p.total), 'in_process');
    await envelhece(18); await passaUmMinuto(); assert.deepEqual(await estado(), ['aguardando_pagamento', 'pendente']);
    const r = await envia(corpo); assert.equal(r.corpo.emAnalise, true); assert.equal(r.corpo.linkPagamento, undefined);
    pay.status = 'approved'; await avisa(pay); assert.deepEqual(await estado(), ['confirmado', 'pago']);
  });
  await t.test('reenvio de pedido já pago, mesmo com o aviso perdido, responde que está pago', async () => {
    const corpo = online('pix_online'); await envia(corpo); const [pay] = mp.pagamentos.values(); pay.status = 'approved';
    const r = await envia(corpo); assert.equal(r.codigo, 200); assert.equal(r.corpo.pago, true); assert.equal(r.corpo.pix, undefined);
  });
  await t.test('reenvio depois do prazo não entrega cobrança vencida', async () => {
    const corpo = online(); await envia(corpo); await envelhece(16);
    const r = await envia(corpo); assert.equal(r.codigo, 409); assert.match(r.corpo.erro, /prazo/);
  });

  await t.test('aviso só é dado como recebido depois de gravado', async () => {
    const p = await novo(), pay = mp.cria(p.id, p.total, 'approved');
    mp.falhar = 1; assert.equal((await avisa(pay)).codigo, 500, 'Mercado Pago manda de novo');
    await manda('alter function registra_pagamento(text, uuid, text, numeric, numeric) rename to fora;');
    assert.equal((await avisa(pay)).codigo, 500, 'banco falhou: manda de novo');
    await manda('alter function fora(text, uuid, text, numeric, numeric) rename to registra_pagamento;');
    assert.deepEqual(await estado(), ['aguardando_pagamento', 'pendente']);
    assert.equal((await avisa(pay)).codigo, 200); assert.deepEqual(await estado(), ['confirmado', 'pago']);
  });
  await t.test('aviso de coisa que não existe não fica repetindo, e ordem do Mercado Pago também confirma', async () => {
    assert.equal((await avisa({ id: 1 })).codigo, 200); assert.equal((await avisa({ id: '../x' })).codigo, 200);
    assert.equal((await avisa(mp.cria(crypto.randomUUID(), 10, 'approved'))).codigo, 200);
    const p = await novo(); mp.pagamentos.clear(); mp.cria(p.id, p.total, 'approved');
    assert.equal((await chama('POST /api/mp/webhook', { query: { topic: 'merchant_order', id: '7' } })).codigo, 200);
    assert.deepEqual(await estado(), ['confirmado', 'pago']);
  });

  await t.test('permissões: visitante não vê nem mexe; equipe vê e decide; ninguém forja pagamento', async () => {
    const p = await novo(), equipe = crypto.randomUUID(), estranho = crypto.randomUUID();
    await manda(`insert into auth.users values ('${equipe}'), ('${estranho}'); insert into equipe (user_id, nome) values ('${equipe}', 'Atendente Teste'); update pedidos set status = 'cancelado';`);
    const pay = mp.cria(p.id, p.total, 'approved'); await avisa(pay);
    const como = (papel, usuario) => banco.cliente({ papel, usuario }), loja = como('authenticated', equipe), resolve = { p_mp_id: String(pay.id), p_acao: 'aceitar' };
    assert.equal((await como('anon').from('pagamentos').select()).error.code, '42501');
    assert.deepEqual((await como('authenticated', estranho).from('pagamentos').select()).data, []);
    assert.equal((await loja.from('pagamentos').select()).data.length, 1);
    assert.equal((await loja.from('pagamentos').update({ situacao: 'valendo' }).eq('mp_id', String(pay.id))).error.code, '42501');
    for (const c of [como('anon'), loja]) {
      assert.equal((await c.rpc('registra_pagamento', { p_mp_id: '9', p_pedido: p.id, p_status: 'approved', p_valor: p.total })).error.code, '42501');
      assert.equal((await c.rpc('expira_pedido', { p_pedido: p.id })).error.code, '42501');
    }
    assert.equal((await como('anon').rpc('resolve_pagamento', resolve)).error.code, '42501');
    assert.equal((await como('authenticated', estranho).rpc('resolve_pagamento', resolve)).error.code, '42501');
    assert.equal((await loja.rpc('resolve_pagamento', resolve)).error, null);
    assert.deepEqual(await estado(), ['confirmado', 'pago']);
    await avisa(pay); assert.deepEqual(await situacoes(), ['valendo'], 'aviso repetido não reabre a conferência');
    const extra = mp.cria(p.id, p.total, 'approved'); await avisa(extra);
    assert.ok((await loja.rpc('resolve_pagamento', { p_mp_id: String(extra.id), p_acao: 'aceitar' })).error, 'repetido não pode ser aceito, só resolvido');
    assert.equal((await loja.rpc('resolve_pagamento', { p_mp_id: String(extra.id), p_acao: 'resolvido' })).error, null);
    assert.equal((await linhas('pagamentos', 'resolvido_em is not null')).length, 2);
  });
});
