// O que o cliente digita aparece no painel da loja como texto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('cartão do pedido mostra o texto do cliente como texto', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  const a = html.indexOf('const txt=t=>'), b = html.indexOf('function renderPainel()');
  const cardPed = new Function('brl', 'zap', 'pagLabel', 'cobraNaHora', 'btnZap', html.slice(a, b) + ';return cardPed')(String, () => 'https://wa.me/', p => p.pagTxt, () => false, () => '');
  const mal = '"><img src=x>';
  const s = cardPed({ num: '1', cliente: mal, tel: mal, modo: 'entrega', bairro: mal, rua: mal, ref: mal, obs: mal, pagTxt: mal, total: 1, st: 'novo', hora: new Date(), itens: [{ qtd: 1, nome: mal, det: mal }] });
  assert.ok(!s.includes('<img')); assert.equal(s.split('&lt;img').length - 1, 8);
});
