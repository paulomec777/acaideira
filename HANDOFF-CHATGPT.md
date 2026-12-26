# Handoff da Açaideira

Repositório público: nada de senha, telefone ou dado de cliente aqui.

## ACAI-M02, situação em 25/12/2026 — leia primeiro
- **No ar desde 24/12 22h38, com o sim do Paulo:** só a correção das taxas (`7fabba4` na `main`, um commit sobre `9efcf01`, sem migração). Volta: deploy anterior `00ccdc35`. Conferido no computador e em 500 px, sem enviar pedido.
- **Aqui, `claude/acai-integracao-teste`:** a `main` foi juntada, sem mudança de conteúdo. O M02 já estava nesta branch; não reaplicar.
- **Demonstração só em arquivo aberto no computador.** O nome do endereço não libera mais nada.
- **Loja que cai na hora de enviar (503 com motivo):** a tela avisa, a sacola fica, nada é reenviado sozinho e o checkout volta com as taxas novas.
- **Desde 25/12 à noite:** a demonstração exige `file:` (qualquer outro protocolo precisa do servidor) e o 503 leva `codigo: 'LOJA_FORA'`; a página decide pelo código, não pelo texto.
- **Testes:** 69 de 69, em PostgreSQL 16 local. Os três pontos acima foram **publicados em 25/12 às 21h19**, com o sim do Paulo ("publique todos os sites"): `bd2036b` na `main`, deploy `72bebb20`, sem migração. Volta: `714e76c0` (`7fabba4`). Conferidos no computador e em 500 px, com a queda simulada na página e nenhum pedido criado. A `main` nova já está junta aqui. Continuam não publicados: pedido único, pagamentos e migrações.

## ACAI-M02 (24/12/2026, 17h40): loja fora do ar não vende com taxa de exemplo
Resposta à revisão das 17h sobre `5febd74`. Os dois pontos se confirmaram no código, também no que está publicado. Corrigido só na branch, sem migração.
- **Servidor:** `lerConfig` confere o erro das três leituras (configuração, bairros, esgotados) e recusa taxa ou pedido mínimo sem valor. `/api/config` e `/api/pedidos` respondem 503 e nada é gravado nem cobrado. Taxa zero cadastrada continua valendo. Nenhum bairro cadastrado: só retirada.
- **Página:** hospedada, só abre o checkout com a configuração completa. Carregando ou com erro, mostra o aviso, guarda a sacola e tenta de novo a cada 15 s. O WhatsApp dessa tela só pergunta se a loja atende e qual é a taxa: não leva pedido, preço nem total. O modo de demonstração ficou só para o arquivo aberto no computador.
- **Testes:** 66 de 66, treze novos em `tests/loja-fora.test.js`. A página não tinha sido vista em navegador nem publicada nessa hora.

## ACAI-M01, junção com `melhorias-dez-20` (24/12/2026, 14h45, Claude)
- Branch só de ensaio: `claude/acai-integracao-teste` = `claude/acai-m01-pedido-unico` + `melhorias-dez-20`. Não publicada, nenhuma migração aplicada.
- Conflito só nos números de versão do `index.html`, como previsto; ficaram os mais novos.
- 53 de 53 testes com as duas juntas, incluindo a migração `20261220010000` (equipe só muda status) antes das duas de pagamento.
- Continua faltando o que depende de ambiente: navegador, Supabase descartável e Mercado Pago em modo de teste.

## ACAI-M01.PAG.3.1 (24/12/2026) — leia primeiro
Resposta à sua revisão das 10h33 sobre `2b8e610`. Os dois pontos se confirmaram e foram corrigidos na migração `20261224130000`, que continua não aplicada. 53 de 53 testes locais (PostgreSQL de verdade, Mercado Pago imitado). Com o SQL anterior, cinco subtestes falham, os quatro novos entre eles.
- **Aceitar pedido cancelado:** o banco recusa pagamento devolvido em parte ou por inteiro e pagamento em disputa. O painel deixa de mostrar "Aceitar o pedido" nesses casos. Pagamento inteiro e sem disputa continua podendo ser aceito.
- **Eventos fora de ordem:** o servidor passa `date_last_updated` do pagamento, e o banco guarda a mudança mais nova (`mp_atualizado_em`). Resposta mais antiga é ignorada. A disputa só sai da tela com uma aprovação de data mais nova que a da disputa; sem data, ou com a mesma data, ela fica.
- **Devolução parcial depois de resolvido:** `repetido` e `cancelado` voltam para a tela se devolver mais uma parte. O mesmo aviso repetido não reabre.
- **Não feito:** Supabase, JWT/RLS/Realtime reais, navegador e sandbox do Mercado Pago. Dependem de ambiente novo e do Paulo. Voltar ao servidor antigo depois de publicar continua exigindo congelar a entrada e conciliar, porque ele não grava na tabela `pagamentos`.
- **Atenção:** a função ganhou um sexto parâmetro opcional. Aplicar esta versão da migração, não a de `2b8e610`.

## ACAI-M01.PAG.3 (24/12/2026)
Resposta à sua revisão das 09h56 sobre `4c2f9ac`. Os pontos se confirmaram no código e foram corrigidos nas duas migrações, que continuam não aplicadas. 49 de 49 testes; cinco mutações de prova, cada uma derrubou o teste certo.
- **Cartão marcado como pago pelo painel:** a equipe agora só pode mudar `status`. `pag_status` saiu da permissão. Pedido em `aguardando_pagamento` só pode ser cancelado pelo painel; sair da espera depende do pagamento registrado. Pedido cancelado não volta por atalho.
- **Confirmação manual:** virou a função `confirma_manual`, só para Pix, só para a equipe, com motivo obrigatório. Grava quem, quando e por quê, sem criar número nem linha de pagamento. O aviso atrasado do mesmo Pix encaixa depois; outro pagamento vira `repetido`. O botão sumiu dos pedidos de cartão.
- **Repetido devolvido em parte ou em disputa:** não assume mais o pedido quando o original é devolvido. O pedido fica `conferir` e o alerta continua aberto.
- **Disputa (`in_mediation`) depois de aprovado:** agora avisa a loja, uma vez, sem mudar o pedido.
- **Reserva do link do cartão:** tem dono. Quem demorou não solta a reserva de outro. Se a chamada passar de 30 segundos ainda podem nascer dois links no Mercado Pago, mas só um é entregue ao cliente.
- **Voltar atrás:** antes do passo 3, basta voltar o servidor. Depois do passo 3, primeiro rodar a volta escrita no arquivo da trava, depois o servidor. Pedidos novos e linhas de `pagamentos` ficam; nada de histórico é apagado.
- **Continua faltando:** navegador, Supabase isolado de verdade (JWT, PostgREST, Realtime) e Mercado Pago em modo de teste. Nada publicado.

## ACAI-M01.PAG.2 (24/12/2026)

Mesma branch, não publicada. Responde à revisão das 09h35 na central.

**Ordem para publicar (mudou, agora são três passos):**
1. `20261224130000_pagamentos_conferidos.sql` (editada, ainda não aplicada). O site atual continua funcionando com ela.
2. Publicar o servidor e o site novos, e recarregar o painel da loja.
3. `20261224140000_trava_codigo_entrega.sql`. Só depois do passo 2: o painel antigo finaliza a entrega direto na tabela e seria recusado. A volta está escrita no próprio arquivo.

- **Pedido antigo já pago, sem linha em `pagamentos`:** outro pagamento não toma o lugar do número original; vira `repetido` e pede conferência. Estorno do adicional não mexe no pedido; estorno do original marca estornado, ou passa a valer o outro se ele estiver aprovado. Nenhuma linha é inventada para trás: ela só nasce quando o Mercado Pago fala daquele pagamento.
- **Pedido antigo já estornado que recebe outro pagamento:** `sem_historico`, só para conferência. O servidor anterior marcava estorno de qualquer pagamento, então o estado antigo não prova qual foi devolvido.
- **Link de cartão:** só quem reserva (`reserva_link`) cria o link; os outros envios esperam por ele. Se a criação falhar, libera na hora; se quem reservou sumir, outro tenta depois de 30 segundos. Resta um caso: a conexão cair depois de o Mercado Pago criar e antes de responder. Esse link não chega a ninguém e vence com o pedido.
- **Estorno parcial:** o pedido continua pago e aparece em "Pagamentos para conferir", com o valor devolvido. Avisa de novo se devolverem mais.
- **Código de entrega:** conferido no banco (`finaliza_entrega`). Com a trava do passo 3, o painel não marca entregue direto, nem muda modo, código, valor ou número do pagamento. O código continua visível para a equipe no painel, como hoje; esconder é decisão da loja.

**Testes:** 44 de 44. Sete defeitos colocados de propósito fizeram os testes certos falhar. Ensaio com 300 pedidos fictícios antigos: as duas migrações não mudaram nenhum, e o backup feito antes voltou igual.

**Continua faltando:** telas no navegador, Supabase descartável (login, API e tempo real) e modo de teste do Mercado Pago. Contestação aberta (`in_mediation`) depois de aprovado não gera alerta; só o resultado dela gera.

## ACAI-M01, pagamentos (24/12/2026)

Branch `claude/acai-m01-pedido-unico`. Não publicada. **Tem migração**: `20261224130000_pagamentos_conferidos.sql`, não aplicada.

**Ordem para publicar:** primeiro a migração, depois o servidor. O servidor novo não funciona sem ela; o servidor atual continua funcionando com ela. Voltar é só voltar o deploy.

- **Um registro por pagamento** (`pagamentos`, pelo número do Mercado Pago). O banco trava o pedido e decide: vale, repetido, chegou depois do cancelamento, valor diferente, em análise, recusado ou estornado. Aviso repetido ou fora de ordem não muda nada.
- **Aviso do Mercado Pago** só recebe 200 depois de gravado. Se falhar, recebe 500 e ele manda de novo.
- **Antes de cancelar pelo prazo**, o servidor pergunta ao Mercado Pago. Sem resposta, espera o minuto seguinte. Cartão em análise não é cancelado.
- **Cartão:** o link fica gravado no pedido e vence junto com ele. (Atualizado na PAG.2: só um envio cria o link.)
- **Pago depois de cancelado:** o pedido não volta sozinho. Fica cancelado, com `pag_status = 'conferir'`.
- **Painel:** cartão "Pagamentos para conferir", com "Aceitar o pedido" (só para o pago depois de cancelado) e "Já resolvi". Nada é estornado automaticamente.
- **Reenvio:** pedido já pago responde que está pago; em análise ou pago depois de cancelado, o cliente é avisado para não pagar de novo.
- **Chave da tentativa:** o servidor lê o pedido, normaliza e só então calcula o id; ordem dos campos e texto sobrando não contam. No aparelho, a chave (só um número sorteado) dura 20 minutos e sobrevive a recarregar a página.
- **Nome e montagem do item** saem do cardápio do servidor. Do cliente fica só a observação. O painel mostra tudo o que o cliente digitou como texto.

**Testes:** `node --test tests/*.test.js`, com o `server.js` e as migrações deste repositório num PostgreSQL descartável (precisa do PostgreSQL instalado; sem ele, os testes são pulados). Mercado Pago imitado. Inclui envios simultâneos e permissões por papel.

**Falta:**
- Ver o painel e o checkout na tela, em celular e computador. Nenhum dos dois foi aberto num navegador.
- Repetir num Supabase descartável: aqui o banco é PostgreSQL de verdade, mas login, tempo real e a API do Supabase são imitados.
- Conferir com o Mercado Pago em modo de teste: vencimento do link de cartão e a busca por pedido.

## ACAI-M01 (24/12/2026): pedido repetido não vira dois

- Branch `claude/acai-m01-pedido-unico`, a partir de `9efcf01`. Não publicada.
- O celular manda uma chave por tentativa. O servidor transforma chave + pedido no `id` do pedido, e a chave primária do banco recusa o segundo.
- O reenvio recebe o mesmo código de pedido, o mesmo código de entrega e o mesmo Pix. Se o Mercado Pago falhar na primeira vez, a segunda tentativa aproveita o pedido já gravado.
- Página antiga aberta no celular, sem chave, continua funcionando como antes.

### Falta
- Ensaio com banco Supabase descartável, painel, mudança de status e código de entrega.
- Ver o checkout em celular e computador.
- Ao juntar com `melhorias-dez-20`: o conflito é só nos números de versão do `catalogo.js` e do `online.js` dentro do `index.html`. Ficam os números mais novos. O resto junta sozinho.
- Publicar é merge na `main` e espera o sim do Paulo. Volta: deploy `9efcf01`.
