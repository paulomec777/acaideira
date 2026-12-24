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
const limpaPedidos = () => { mp.pagamentos.clear(); mp.porChave.clear(); return manda('truncate pedidos cascade;'); };
const mudou = min => new Date(Date.UTC(2026, 11, 24, 12, min)).toISOString(); // quando o Mercado Pago diz que o pagamento mudou
async function equipe() {
  const id = crypto.randomUUID(); await manda(`insert into auth.users values ('${id}'); insert into equipe (user_id, nome) values ('${id}', 'Atendente Teste');`);
  const c = banco.cliente({ papel: 'authenticated', usuario: id }); return (pay, acao) => c.rpc('resolve_pagamento', { p_mp_id: String(pay.id), p_acao: acao });
}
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
    assert.equal(criados, 1, 'só um envio cria link no Mercado Pago');
    assert.equal(new Set(rs.map(r => r.corpo.linkPagamento)).size, 1); assert.ok(rs[0].corpo.linkPagamento);
    assert.equal(mp.links.length, criados, 'reenvio não cria outro link');
    assert.equal((await linhas('pedidos')).length, 1);
    assert.ok(mp.links.every(l => l.expires && l.expiration_date_to), 'o link vence junto com o pedido');
  });
  await t.test('cartão: quem reservou o link sumiu, outro envio cria depois de 30 segundos', async () => {
    const p = online(); mp.falhar = 1; await envia(p);
    await manda(`update pedidos set mp_link_em = clock_timestamp() - interval '31 seconds';`);
    const r = await envia(p); assert.equal(r.codigo, 200); assert.ok(r.corpo.linkPagamento); assert.equal(mp.links.length, 1);
    await manda(`update pedidos set mp_link = null, mp_link_em = clock_timestamp();`);
    const { error, data } = await banco.cliente().rpc('reserva_link', { p_pedido: (await um()).id });
    assert.equal(error, null); assert.equal(data, null, 'reserva recente não é tomada');
  });
  await t.test('cartão: quem demorou demais não solta a reserva de outro envio', async () => {
    await envia(online()); await manda('update pedidos set mp_link = null, mp_link_em = null, mp_link_dono = null;');
    const { id } = await um(), c = banco.cliente(), reserva = async () => (await c.rpc('reserva_link', { p_pedido: id })).data, solta = async dono => (await c.rpc('solta_link', { p_pedido: id, p_dono: dono })).data;
    const lento = await reserva(); assert.match(lento, /^[0-9a-f-]{36}$/);
    await manda(`update pedidos set mp_link_em = clock_timestamp() - interval '31 seconds';`);
    const novo = await reserva(); assert.notEqual(novo, lento);
    assert.equal(await solta(lento), false); assert.equal(await reserva(), null, 'a reserva do segundo continua de pé');
    assert.equal(await solta(novo), true); assert.ok(await reserva());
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
  await t.test('original devolvido e o repetido já devolvido em parte: não vale sozinho, pede conferência', async () => {
    const p = await novo(), a = mp.cria(p.id, p.total, 'approved'), b = mp.cria(p.id, p.total, 'approved'); await avisa(a); await avisa(b);
    b.transaction_amount_refunded = 1; await avisa(b); a.status = 'refunded'; await avisa(a);
    assert.deepEqual(await estado(), ['confirmado', 'conferir']); assert.deepEqual(await situacoes(), ['estornado', 'repetido']);
    b.status = 'refunded'; b.transaction_amount_refunded = p.total; await avisa(b); assert.deepEqual(await estado(), ['confirmado', 'estornado']);
  });
  await t.test('disputa aberta: o pedido não muda, a loja é avisada uma vez, e pagamento em disputa não cobre outro', async () => {
    const p = await novo(), a = mp.cria(p.id, p.total, 'approved'), b = mp.cria(p.id, p.total, 'approved'); await avisa(a);
    const abertas = async () => (await linhas('pagamentos', 'contestado_em is not null and resolvido_em is null')).length;
    a.status = 'in_mediation'; a.date_last_updated = mudou(5); await avisa(a); assert.deepEqual(await estado(), ['confirmado', 'pago']); assert.equal(await abertas(), 1);
    await manda('update pagamentos set resolvido_em = now();'); await avisa(a); assert.equal(await abertas(), 0, 'o mesmo aviso não reabre');
    a.status = 'approved'; delete a.date_last_updated; await avisa(a); assert.equal((await linhas('pagamentos', 'contestado_em is not null')).length, 1, 'sem data para comparar, a disputa continua na tela');
    a.date_last_updated = mudou(10); await avisa(a); assert.equal((await linhas('pagamentos', 'contestado_em is not null')).length, 0, 'disputa encerrada a favor da loja');
    await avisa(b); b.status = 'in_mediation'; await avisa(b); a.status = 'charged_back'; await avisa(a);
    assert.deepEqual(await estado(), ['confirmado', 'conferir']); assert.equal(await abertas(), 1);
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
    await manda('alter function registra_pagamento(text, uuid, text, numeric, numeric, timestamptz) rename to fora;');
    assert.equal((await avisa(pay)).codigo, 500, 'banco falhou: manda de novo');
    await manda('alter function fora(text, uuid, text, numeric, numeric, timestamptz) rename to registra_pagamento;');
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

  // Pedido pago pelo servidor anterior: tem o número do pagamento e nenhuma linha em pagamentos
  const antigo = async (pag = 'pago', status = 'confirmado') => {
    const p = await novo(), x = mp.cria(p.id, p.total, 'approved');
    await manda(`update pedidos set pag_status = '${pag}', status = '${status}', mp_payment_id = '${x.id}';`);
    return [p, x];
  };
  await t.test('pedido antigo já pago: outro pagamento não toma o lugar do original e pede conferência', async () => {
    const [p, x] = await antigo(), y = mp.cria(p.id, p.total, 'approved');
    await Promise.all([avisa(y), avisa(y)]);
    assert.deepEqual(await estado(), ['confirmado', 'pago']); assert.equal((await um()).mp_payment_id, String(x.id));
    assert.deepEqual((await linhas('pagamentos')).map(g => [g.mp_id, g.situacao]), [[String(y.id), 'repetido']], 'nenhuma linha é inventada para o original');
    await avisa(x); assert.deepEqual((await linhas('pagamentos')).map(g => g.situacao).sort(), ['repetido', 'valendo']);
    assert.equal((await um()).mp_payment_id, String(x.id));
  });
  await t.test('pedido antigo já pago: devolver o adicional não mexe no pedido; devolver o original marca estornado', async () => {
    const [p, x] = await antigo(), y = mp.cria(p.id, p.total, 'refunded');
    await avisa(y); assert.deepEqual(await estado(), ['confirmado', 'pago']); assert.equal((await um()).mp_payment_id, String(x.id));
    x.status = 'refunded'; await avisa(x); assert.deepEqual(await estado(), ['confirmado', 'estornado']);
  });
  await t.test('pedido antigo: original devolvido com outro pagamento aprovado, o pedido continua pago pelo outro', async () => {
    const [p, x] = await antigo(), y = mp.cria(p.id, p.total, 'approved'); await avisa(y);
    x.status = 'refunded'; await avisa(x);
    assert.deepEqual(await estado(), ['confirmado', 'pago']); assert.equal((await um()).mp_payment_id, String(y.id));
  });
  await t.test('pedido antigo pago e depois cancelado: aviso repetido do original não vira alerta', async () => {
    const [, x] = await antigo('pago', 'cancelado'); await avisa(x);
    assert.deepEqual(await estado(), ['cancelado', 'pago']); assert.deepEqual(await situacoes(), ['valendo']);
  });
  await t.test('pedido antigo já estornado: outro pagamento pede conferência; o original aprovado volta a valer', async () => {
    const [p, x] = await antigo('estornado'), y = mp.cria(p.id, p.total, 'approved'); await avisa(y);
    assert.deepEqual(await estado(), ['confirmado', 'estornado']); assert.deepEqual(await situacoes(), ['sem_historico']); assert.equal((await um()).mp_payment_id, String(x.id));
    await avisa(x); assert.deepEqual(await estado(), ['confirmado', 'pago'], 'o servidor antigo marcava estorno de qualquer pagamento');
  });
  await t.test('estorno parcial: pedido continua pago, a loja é avisada e avisada de novo se devolver mais', async () => {
    const equipe = crypto.randomUUID();
    await manda(`insert into auth.users values ('${equipe}'); insert into equipe (user_id, nome) values ('${equipe}', 'Atendente Teste');`);
    const loja = banco.cliente({ papel: 'authenticated', usuario: equipe }), p = await novo(), x = mp.cria(p.id, p.total, 'approved');
    const resolve = () => loja.rpc('resolve_pagamento', { p_mp_id: String(x.id), p_acao: 'resolvido' }), abertos = async () => (await linhas('pagamentos', `situacao = 'valendo' and estornado > 0 and resolvido_em is null`)).length;
    await avisa(x); assert.ok((await resolve()).error, 'pagamento normal não tem o que resolver');
    x.transaction_amount_refunded = 1; await avisa(x);
    assert.deepEqual(await estado(), ['confirmado', 'pago']); assert.equal(await abertos(), 1);
    assert.equal((await resolve()).error, null); await avisa(x); assert.equal(await abertos(), 0, 'o mesmo aviso não reabre');
    x.transaction_amount_refunded = 2; await avisa(x); assert.equal(await abertos(), 1);
  });

  await t.test('pedido cancelado: a loja não consegue aceitar pagamento devolvido em parte, em disputa ou devolvido por inteiro', async () => {
    const resolve = await equipe(), casos = { parte: x => { x.transaction_amount_refunded = 1; }, disputa: x => { x.status = 'in_mediation'; }, inteiro: x => { x.status = 'refunded'; x.transaction_amount_refunded = x.transaction_amount; } };
    for (const [nome, muda] of Object.entries(casos)) {
      await limpaPedidos(); const p = await novo(); await manda(`update pedidos set status = 'cancelado';`);
      const x = mp.cria(p.id, p.total, 'approved'); await avisa(x); muda(x); await avisa(x);
      assert.ok((await resolve(x, 'aceitar')).error, nome); assert.equal((await um()).status, 'cancelado', nome); assert.notEqual((await um()).pag_status, 'pago', nome);
    }
    await limpaPedidos(); const p = await novo(); await manda(`update pedidos set status = 'cancelado';`); const x = mp.cria(p.id, p.total, 'approved'); await avisa(x);
    assert.equal((await resolve(x, 'aceitar')).error, null, 'inteiro e sem disputa continua podendo'); assert.deepEqual(await estado(), ['confirmado', 'pago']);
  });
  await t.test('avisos fora de ordem: aprovação antiga não apaga a disputa, e disputa antiga não volta depois de encerrada', async () => {
    const p = await novo(), a = mp.cria(p.id, p.total, 'approved'), emDisputa = async () => (await linhas('pagamentos', 'contestado_em is not null')).length;
    const chega = async (status, min) => { a.status = status; a.date_last_updated = mudou(min); await avisa(a); };
    await chega('approved', 1); await chega('in_mediation', 5); assert.equal(await emDisputa(), 1);
    await chega('approved', 1); await chega('approved', 5); assert.equal(await emDisputa(), 1, 'aprovação antiga ou da mesma hora não apaga');
    await chega('in_mediation', 8); await chega('approved', 7); assert.equal(await emDisputa(), 1, 'vale a mudança mais nova da disputa');
    await chega('approved', 9); assert.equal(await emDisputa(), 0, 'encerrada a favor da loja'); await chega('in_mediation', 8); assert.equal(await emDisputa(), 0);
    await chega('charged_back', 12); await chega('approved', 11); assert.deepEqual(await estado(), ['confirmado', 'estornado']);
  });
  await t.test('a conferência antes do prazo também não apaga a disputa com resposta antiga', async () => {
    const p = await novo(), a = mp.cria(p.id, p.total, 'approved'); a.date_last_updated = mudou(1); await avisa(a);
    a.status = 'in_mediation'; a.date_last_updated = mudou(5); await avisa(a); a.status = 'approved'; a.date_last_updated = mudou(1);
    await manda(`update pedidos set status = 'aguardando_pagamento';`); await envelhece(120); await passaUmMinuto();
    assert.equal((await linhas('pagamentos', 'contestado_em is not null')).length, 1);
  });
  await t.test('repetido ou de pedido cancelado já resolvido volta para a tela se devolver mais uma parte', async () => {
    const resolve = await equipe(), abertos = async () => (await linhas('pagamentos', `situacao in ('repetido','cancelado') and resolvido_em is null`)).length;
    for (const tipo of ['repetido', 'cancelado']) {
      await limpaPedidos(); const p = await novo();
      if (tipo === 'repetido') await avisa(mp.cria(p.id, p.total, 'approved')); else await manda(`update pedidos set status = 'cancelado';`);
      const x = mp.cria(p.id, p.total, 'approved'); await avisa(x); assert.equal(await abertos(), 1, tipo);
      assert.equal((await resolve(x, 'resolvido')).error, null); await avisa(x); assert.equal(await abertos(), 0, tipo);
      x.transaction_amount_refunded = 1; await avisa(x); assert.equal(await abertos(), 1, tipo + ': devolveu uma parte');
      assert.equal((await resolve(x, 'resolvido')).error, null); await avisa(x); assert.equal(await abertos(), 0, tipo + ': o mesmo aviso não reabre');
    }
  });

  await t.test('entrega só termina com o código, conferido no banco, sem atalho pelo navegador', async () => {
    const equipe = crypto.randomUUID(), estranho = crypto.randomUUID();
    await manda(`insert into auth.users values ('${equipe}'), ('${estranho}'); insert into equipe (user_id, nome) values ('${equipe}', 'Atendente Teste');`);
    await envia(pedido()); const p = await um(), como = (papel, usuario) => banco.cliente({ papel, usuario }), loja = como('authenticated', equipe);
    const finaliza = (c, codigo) => c.rpc('finaliza_entrega', { p_pedido: p.id, p_codigo: codigo }), errado = p.codigo_entrega === '0000' ? '1111' : '0000';
    assert.ok((await finaliza(loja, p.codigo_entrega)).error, 'ainda não saiu para entrega');
    assert.equal((await loja.from('pedidos').update({ status: 'saiu' }).eq('id', p.id)).error, null, 'as outras etapas continuam como antes');
    for (const c of [como('anon'), como('authenticated', estranho)]) assert.equal((await finaliza(c, p.codigo_entrega)).error.code, '42501');
    assert.equal((await finaliza(loja, errado)).data, false); assert.equal((await finaliza(loja, null)).data, false);
    for (const atalho of [{ status: 'entregue' }, { modo: 'retirada' }, { codigo_entrega: '0000' }, { total: 1 }, { mp_payment_id: '9' }])
      assert.equal((await loja.from('pedidos').update(atalho).eq('id', p.id)).error.code, '42501', JSON.stringify(atalho));
    assert.equal((await um()).status, 'saiu');
    assert.equal((await finaliza(loja, ` ${p.codigo_entrega} `)).data, true); assert.equal((await um()).status, 'entregue');
    assert.equal((await finaliza(loja, p.codigo_entrega)).data, true, 'dois toques não dão erro');
    assert.equal(await manda(`select to_json(count(*)) from pedido_eventos where status_para = 'entregue' and autor = '${equipe}';`), 1);
    await loja.from('pedidos').update({ status: 'saiu' }).eq('id', p.id); assert.equal((await um()).status, 'saiu', 'a loja ainda consegue voltar a etapa');
  });
  await t.test('retirada termina sem código', async () => {
    const equipe = crypto.randomUUID();
    await manda(`insert into auth.users values ('${equipe}'); insert into equipe (user_id, nome) values ('${equipe}', 'Atendente Teste');`);
    const loja = banco.cliente({ papel: 'authenticated', usuario: equipe });
    await envia(pedido({ modo: 'retirada', bairro: null, endereco: null })); const { id } = await um();
    assert.equal((await loja.from('pedidos').update({ status: 'entregue' }).eq('id', id)).error, null); assert.equal((await um()).status, 'entregue');
  });
  await t.test('pedido online não anda sem pagamento: nem marcando pago, nem pulando etapa, nem voltando do cancelamento', async () => {
    const equipe = crypto.randomUUID();
    await manda(`insert into auth.users values ('${equipe}'); insert into equipe (user_id, nome) values ('${equipe}', 'Atendente Teste');`);
    const loja = banco.cliente({ papel: 'authenticated', usuario: equipe }), muda = async d => (await loja.from('pedidos').update(d).eq('id', (await um()).id)).error?.code;
    for (const tipo of ['cartao_online', 'pix_online']) {
      await limpaPedidos(); await novo(tipo);
      for (const d of [{ pag_status: 'pago' }, { pag_status: 'pago', status: 'confirmado' }, { pag_manual_em: '2026-01-01' }, ...['confirmado', 'em_producao', 'pronto', 'saiu', 'entregue'].map(status => ({ status }))])
        assert.equal(await muda(d), '42501', tipo + ' ' + JSON.stringify(d));
      assert.deepEqual(await estado(), ['aguardando_pagamento', 'pendente']);
      assert.equal(await muda({ status: 'cancelado' }), undefined, 'cancelar pode'); assert.equal(await muda({ status: 'confirmado' }), '42501');
    }
    await limpaPedidos(); const p = await novo(); await avisa(mp.cria(p.id, p.total, 'approved'));
    assert.equal(await muda({ status: 'em_producao' }), undefined); assert.equal(await muda({ status: 'confirmado' }), undefined, 'voltar etapa pode');
    assert.equal(await muda({ status: 'aguardando_pagamento' }), '42501');
  });
  await t.test('confirmação manual: só Pix, só a equipe, com motivo, e fica escrito quem foi', async () => {
    const equipe = crypto.randomUUID(), estranho = crypto.randomUUID();
    await manda(`insert into auth.users values ('${equipe}'), ('${estranho}'); insert into equipe (user_id, nome) values ('${equipe}', 'Atendente Teste');`);
    const c = await novo('cartao_online'), como = (papel, usuario) => banco.cliente({ papel, usuario }), loja = como('authenticated', equipe);
    const confirma = (quem, id, motivo = 'vi no extrato da conta') => quem.rpc('confirma_manual', { p_pedido: id, p_motivo: motivo });
    assert.equal((await confirma(loja, c.id)).error.code, '42501', 'cartão quem confirma é o Mercado Pago');
    await limpaPedidos(); const p = await novo('pix_online'), [pix] = mp.pagamentos.values();
    for (const x of [como('anon'), como('authenticated', estranho)]) assert.equal((await confirma(x, p.id)).error.code, '42501');
    assert.ok((await confirma(loja, p.id, ' ')).error); assert.deepEqual(await estado(), ['aguardando_pagamento', 'pendente']);
    assert.equal((await confirma(loja, p.id)).error, null); assert.equal((await confirma(loja, p.id)).error, null, 'dois toques não dão erro');
    const f = await um(); assert.deepEqual([f.status, f.pag_status, f.pag_manual_por, f.pag_manual_motivo], ['confirmado', 'pago', equipe, 'vi no extrato da conta']);
    assert.deepEqual(await linhas('pagamentos'), [], 'nenhum pagamento do Mercado Pago é inventado');
    assert.equal(await manda(`select to_json(count(*)) from pedido_eventos where status_para = 'confirmado' and autor = '${equipe}';`), 1);
    pix.status = 'approved'; await avisa(pix); assert.deepEqual(await situacoes(), ['valendo'], 'o aviso atrasado do mesmo Pix fecha a conta');
    await avisa(mp.cria(p.id, p.total, 'approved')); assert.deepEqual(await situacoes(), ['valendo', 'repetido']);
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
      assert.equal((await c.rpc('reserva_link', { p_pedido: p.id })).error.code, '42501');
      assert.equal((await c.rpc('solta_link', { p_pedido: p.id, p_dono: p.id })).error.code, '42501');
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
