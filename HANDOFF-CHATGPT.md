# Handoff da Açaideira

Repositório público: nada de senha, telefone ou dado de cliente aqui.

## ACAI-M01 (24/12/2026): pedido repetido não vira dois

- Branch `claude/acai-m01-pedido-unico`, a partir de `9efcf01`. Não publicada. Sem migração.
- O celular manda uma chave por tentativa. O servidor transforma chave + conteúdo no `id` do pedido, e a chave primária do banco recusa o segundo.
- O reenvio recebe o mesmo código de pedido, o mesmo código de entrega e o mesmo Pix. Se o Mercado Pago falhar na primeira vez, a segunda tentativa aproveita o pedido já gravado.
- Página antiga aberta no celular, sem chave, continua funcionando como antes.
- Testes: `node --test tests/*.test.js`, 10 de 10, com banco, loja e Mercado Pago imitados. No `server.js` anterior, 6 dos 10 falham.

### Falta
- Ensaio com banco Supabase descartável, painel, mudança de status e código de entrega.
- Ver o checkout em celular e computador.
- Ao juntar com `melhorias-dez-20`: aquela branch também mexe na criação do pedido. O aviso à loja só pode sair na resposta 201 (pedido novo), nunca na 200 (repetido).
- Publicar é merge na `main` e espera o sim do Paulo. Volta: deploy `9efcf01`.
