-- Preparada em 24/12/2026. AINDA NÃO APLICADA no Supabase: espera o sim do dono do site.
-- Aplicar ANTES de publicar o server.js que usa estas funções. O server.js anterior continua funcionando com ela aplicada.
--
-- Cada pagamento do Mercado Pago vira uma linha, identificada pelo número dele. O mesmo aviso pode chegar
-- várias vezes, ou dois avisos ao mesmo tempo, sem contar em dobro. O que a loja precisa olhar fica separado.
-- Nada aqui devolve dinheiro: estorno continua sendo feito por uma pessoa, no Mercado Pago.

alter table public.pedidos add column mp_link text;
alter table public.pedidos add column mp_link_em timestamptz; -- alguém está criando o link desde este momento
alter table public.pedidos add column mp_link_dono uuid; -- quem está criando: só ele pode soltar a reserva
-- A loja viu o Pix cair na conta e confirmou por conta própria. Fica escrito quem, quando e por quê.
alter table public.pedidos add column pag_manual_por uuid;
alter table public.pedidos add column pag_manual_em timestamptz;
alter table public.pedidos add column pag_manual_motivo text;

-- 'conferir': entrou dinheiro, mas o pedido estava cancelado ou o pagamento que sobrou não cobre o pedido com certeza
alter table public.pedidos drop constraint if exists pedidos_pag_status_check;
alter table public.pedidos add constraint pedidos_pag_status_check
  check (pag_status in ('pendente','pago','na_entrega','expirado','estornado','conferir'));

create table public.pagamentos (
  mp_id text primary key,
  pedido_id uuid not null references public.pedidos(id) on delete cascade,
  mp_status text not null,
  valor numeric(10,2) not null,
  estornado numeric(10,2) not null default 0,
  situacao text not null check (situacao in ('andamento','recusado','valendo','repetido','cancelado','valor_diferente','sem_historico','estornado')),
  contestado_em timestamptz, -- o cliente abriu disputa no Mercado Pago e ela ainda não terminou
  mp_atualizado_em timestamptz, -- quando o Mercado Pago mudou este pagamento pela última vez
  resolvido_em timestamptz,
  resolvido_por uuid,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
comment on column public.pagamentos.situacao is
  'valendo: paga o pedido. repetido: pagou de novo. cancelado: pagou pedido cancelado. valor_diferente: valor não bate. sem_historico: pedido antigo já estornado que recebeu outro pagamento. Estes quatro últimos pedem conferência da loja.';
create index pagamentos_pedido_idx on public.pagamentos (pedido_id);
create unique index pagamentos_um_valendo on public.pagamentos (pedido_id) where situacao = 'valendo';

alter table public.pagamentos enable row level security;
revoke all on public.pagamentos from anon, authenticated;
grant select on public.pagamentos to authenticated;
grant all on public.pagamentos to service_role;
create policy pagamentos_equipe_le on public.pagamentos for select to authenticated using (privado.is_equipe());
alter publication supabase_realtime add table public.pagamentos;

-- Só o servidor chama. Recebe o que o Mercado Pago respondeu na consulta, nunca o corpo do aviso.
create or replace function public.registra_pagamento(p_mp_id text, p_pedido uuid, p_status text, p_valor numeric, p_estornado numeric default 0, p_atualizado timestamptz default null)
returns text language plpgsql security definer set search_path = public as $$
declare ped public.pedidos; ant public.pagamentos; sit text; outro text; antigo boolean;
begin
  -- Trava o pedido: dois avisos ao mesmo tempo entram um de cada vez
  select * into ped from public.pedidos where id = p_pedido for update;
  if not found then return 'sem_pedido'; end if;
  select * into ant from public.pagamentos where mp_id = p_mp_id;
  if found and ant.pedido_id <> p_pedido then raise exception 'pagamento de outro pedido'; end if;

  -- Pedido pago antes desta tabela existir: o número que está nele é o pagamento original, e não há linha para ele.
  -- Nada é inventado para trás: a linha só nasce quando o Mercado Pago falar daquele pagamento.
  antigo := ped.mp_payment_id is not null and ped.pag_status in ('pago','estornado')
    and not exists (select 1 from public.pagamentos where mp_id = ped.mp_payment_id);

  -- Consulta antiga que chega atrasada não desfaz o que já aconteceu depois
  if p_atualizado < ant.mp_atualizado_em then return ant.situacao; end if;
  if ant.situacao = 'estornado' then return ant.situacao; end if;
  if ant.mp_status = 'approved' and p_status not in ('approved','refunded','charged_back') then
    -- Disputa aberta depois de aprovado: o pedido continua como está, mas a loja é avisada
    if p_status = 'in_mediation' then
      update public.pagamentos set contestado_em = coalesce(contestado_em, now()), resolvido_em = case when contestado_em is null then null else resolvido_em end, mp_atualizado_em = greatest(mp_atualizado_em, p_atualizado), atualizado_em = now() where mp_id = p_mp_id;
    end if;
    return ant.situacao;
  end if;

  if p_status in ('refunded','charged_back') then sit := 'estornado';
  elsif p_status in ('rejected','cancelled') then sit := 'recusado';
  elsif p_status <> 'approved' then sit := 'andamento';
  elsif ant.mp_status = 'approved' then sit := ant.situacao;
  elsif p_valor <> ped.total then sit := 'valor_diferente';
  elsif exists (select 1 from public.pagamentos where pedido_id = p_pedido and mp_id <> p_mp_id and situacao = 'valendo') then sit := 'repetido';
  elsif antigo and ped.mp_payment_id <> p_mp_id then sit := case when ped.pag_status = 'pago' then 'repetido' else 'sem_historico' end;
  elsif ped.status = 'cancelado' and not (antigo and ped.pag_status = 'pago') then sit := 'cancelado';
  else sit := 'valendo';
  end if;

  insert into public.pagamentos (mp_id, pedido_id, mp_status, valor, estornado, situacao, contestado_em, mp_atualizado_em)
  values (p_mp_id, p_pedido, p_status, p_valor, coalesce(p_estornado, 0), sit, case when p_status = 'in_mediation' then now() end, p_atualizado)
  on conflict (mp_id) do update set mp_status = excluded.mp_status, valor = excluded.valor,
    estornado = greatest(pagamentos.estornado, excluded.estornado), situacao = excluded.situacao, atualizado_em = now(),
    mp_atualizado_em = greatest(pagamentos.mp_atualizado_em, excluded.mp_atualizado_em),
    -- A disputa só sai da tela quando o Mercado Pago mostra, numa mudança mais nova, que ela terminou
    contestado_em = case when excluded.situacao <> 'estornado' and pagamentos.contestado_em is not null
      and not coalesce(excluded.mp_atualizado_em > pagamentos.mp_atualizado_em, false) then pagamentos.contestado_em else excluded.contestado_em end,
    -- Devolveu mais uma parte: a loja volta a ser avisada
    resolvido_em = case when excluded.situacao <> 'estornado' and excluded.estornado > pagamentos.estornado then null else pagamentos.resolvido_em end;

  if sit = 'valendo' and ant.situacao is distinct from 'valendo' then
    update public.pedidos set pag_status = 'pago', mp_payment_id = p_mp_id,
      status = case when status = 'aguardando_pagamento' then 'confirmado' else status end
    where id = p_pedido;
  elsif sit = 'cancelado' and ant.situacao is distinct from 'cancelado' then
    update public.pedidos set pag_status = 'conferir', mp_payment_id = p_mp_id where id = p_pedido;
  elsif sit = 'estornado' then
    if ant.situacao = 'valendo' or (ant.mp_id is null and antigo and ped.pag_status = 'pago' and ped.mp_payment_id = p_mp_id) then
      -- Havia outro pagamento igual, aprovado, sem nada devolvido e sem disputa? Então o pedido continua pago por ele.
      select mp_id into outro from public.pagamentos
        where pedido_id = p_pedido and situacao = 'repetido' and resolvido_em is null and estornado = 0 and contestado_em is null order by criado_em limit 1;
      if outro is not null then
        update public.pagamentos set situacao = 'valendo', atualizado_em = now() where mp_id = outro;
        update public.pedidos set mp_payment_id = outro where id = p_pedido;
      else
        -- Sobrou um repetido devolvido em parte ou em disputa: ninguém decide sozinho, a loja confere
        update public.pedidos set pag_status = case when exists (select 1 from public.pagamentos
          where pedido_id = p_pedido and situacao = 'repetido' and resolvido_em is null) then 'conferir' else 'estornado' end where id = p_pedido;
      end if;
    elsif ant.situacao in ('cancelado','repetido') and not exists (select 1 from public.pagamentos where pedido_id = p_pedido and situacao in ('cancelado','repetido')) then
      update public.pedidos set pag_status = 'estornado' where id = p_pedido and pag_status = 'conferir';
    end if;
  end if;
  return sit;
end $$;
revoke all on function public.registra_pagamento(text, uuid, text, numeric, numeric, timestamptz) from public, anon, authenticated;
grant execute on function public.registra_pagamento(text, uuid, text, numeric, numeric, timestamptz) to service_role;

-- Só um envio cria o link do cartão, e recebe um número de dono. Se ele sumir, outro pode tentar depois de 30 segundos.
create or replace function public.reserva_link(p_pedido uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare dono uuid := gen_random_uuid();
begin
  update public.pedidos set mp_link_em = clock_timestamp(), mp_link_dono = dono
  where id = p_pedido and mp_link is null and (mp_link_em is null or mp_link_em < clock_timestamp() - interval '30 seconds');
  return case when found then dono end;
end $$;
revoke all on function public.reserva_link(uuid) from public, anon, authenticated;
grant execute on function public.reserva_link(uuid) to service_role;

-- Não deu para criar o link: solta a reserva, mas só se ela ainda for de quem pediu
create or replace function public.solta_link(p_pedido uuid, p_dono uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.pedidos set mp_link_em = null, mp_link_dono = null where id = p_pedido and mp_link is null and mp_link_dono = p_dono;
  return found;
end $$;
revoke all on function public.solta_link(uuid, uuid) from public, anon, authenticated;
grant execute on function public.solta_link(uuid, uuid) to service_role;

-- Prazo acabou: cancela só se ninguém pagou e nenhum pagamento está em análise
create or replace function public.expira_pedido(p_pedido uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform 1 from public.pedidos where id = p_pedido and status = 'aguardando_pagamento' for update;
  if not found then return false; end if;
  if exists (select 1 from public.pagamentos where pedido_id = p_pedido and mp_status in ('in_process','authorized','in_mediation')) then return false; end if;
  update public.pedidos set status = 'cancelado', pag_status = 'expirado' where id = p_pedido;
  return true;
end $$;
revoke all on function public.expira_pedido(uuid) from public, anon, authenticated;
grant execute on function public.expira_pedido(uuid) to service_role;

-- A equipe da loja decide o que fazer com o pagamento que pede conferência
create or replace function public.resolve_pagamento(p_mp_id text, p_acao text)
returns void language plpgsql security definer set search_path = public as $$
declare pag public.pagamentos; ped public.pedidos;
begin
  if not privado.is_equipe() then raise exception 'Somente a equipe da loja.' using errcode = '42501'; end if;
  select * into pag from public.pagamentos where mp_id = p_mp_id;
  if not found then raise exception 'Pagamento não encontrado.'; end if;
  -- Mesma ordem de trava do registro: primeiro o pedido, depois o pagamento
  select * into ped from public.pedidos where id = pag.pedido_id for update;
  select * into pag from public.pagamentos where mp_id = p_mp_id for update;
  if pag.situacao not in ('repetido','cancelado','valor_diferente','sem_historico') and not (pag.situacao = 'valendo' and pag.estornado > 0) and pag.contestado_em is null then raise exception 'Este pagamento não pede conferência.'; end if;
  if pag.resolvido_em is not null then return; end if;
  if p_acao = 'aceitar' then
    if pag.situacao <> 'cancelado' or ped.status <> 'cancelado' then raise exception 'Só dá para aceitar pagamento de pedido cancelado.'; end if;
    if pag.mp_status <> 'approved' or pag.estornado > 0 then raise exception 'Este pagamento já foi devolvido, no todo ou em parte. Combine com o cliente antes.'; end if;
    if pag.contestado_em is not null then raise exception 'O cliente contestou este pagamento. Espere o Mercado Pago decidir.'; end if;
    if exists (select 1 from public.pagamentos where pedido_id = ped.id and situacao = 'valendo') then raise exception 'O pedido já está pago por outro pagamento.'; end if;
    update public.pagamentos set situacao = 'valendo', resolvido_em = now(), resolvido_por = auth.uid(), atualizado_em = now() where mp_id = p_mp_id;
    update public.pedidos set status = 'confirmado', pag_status = 'pago', mp_payment_id = p_mp_id where id = ped.id;
  elsif p_acao = 'resolvido' then
    update public.pagamentos set resolvido_em = now(), resolvido_por = auth.uid(), atualizado_em = now() where mp_id = p_mp_id;
  else raise exception 'Ação desconhecida.';
  end if;
end $$;
revoke all on function public.resolve_pagamento(text, text) from public, anon;
grant execute on function public.resolve_pagamento(text, text) to authenticated;

-- Finaliza a entrega conferindo o código aqui no banco. Devolve false quando o código está errado.
create or replace function public.finaliza_entrega(p_pedido uuid, p_codigo text)
returns boolean language plpgsql security definer set search_path = public as $$
declare ped public.pedidos;
begin
  if not privado.is_equipe() then raise exception 'Somente a equipe da loja.' using errcode = '42501'; end if;
  select * into ped from public.pedidos where id = p_pedido for update;
  if not found or ped.modo <> 'entrega' then raise exception 'Pedido de entrega não encontrado.'; end if;
  if ped.status = 'entregue' then return true; end if;
  if ped.status <> 'saiu' then raise exception 'O pedido ainda não saiu para entrega.'; end if;
  if trim(coalesce(p_codigo, '')) <> ped.codigo_entrega then return false; end if;
  update public.pedidos set status = 'entregue' where id = p_pedido;
  return true;
end $$;
revoke all on function public.finaliza_entrega(uuid, text) from public, anon;
grant execute on function public.finaliza_entrega(uuid, text) to authenticated;

-- A loja viu o Pix cair na conta e o aviso não chegou. Só vale para Pix: cartão quem confirma é o Mercado Pago.
-- Não inventa número nem linha de pagamento; deixa escrito quem confirmou e o motivo.
create or replace function public.confirma_manual(p_pedido uuid, p_motivo text)
returns void language plpgsql security definer set search_path = public as $$
declare ped public.pedidos;
begin
  if not privado.is_equipe() then raise exception 'Somente a equipe da loja.' using errcode = '42501'; end if;
  if length(trim(coalesce(p_motivo, ''))) < 5 then raise exception 'Escreva como você conferiu o pagamento.'; end if;
  select * into ped from public.pedidos where id = p_pedido for update;
  if not found then raise exception 'Pedido não encontrado.'; end if;
  if ped.pagamento <> 'pix_online' then raise exception 'Só o Pix pode ser confirmado pela loja. O cartão é confirmado pelo Mercado Pago.' using errcode = '42501'; end if;
  if ped.pag_manual_em is not null then return; end if;
  if ped.status <> 'aguardando_pagamento' then raise exception 'Este pedido não está esperando pagamento.'; end if;
  update public.pedidos set pag_status = 'pago', status = 'confirmado', pag_manual_por = auth.uid(), pag_manual_em = now(),
    pag_manual_motivo = left(trim(p_motivo), 200) where id = p_pedido;
end $$;
revoke all on function public.confirma_manual(uuid, text) from public, anon;
grant execute on function public.confirma_manual(uuid, text) to authenticated;
