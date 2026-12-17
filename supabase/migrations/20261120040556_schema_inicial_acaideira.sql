-- Exportado do banco em 17/12/2026 (migração já aplicada no Supabase; guardada aqui para o histórico ficar completo)

-- Equipe da loja (quem pode ver e mexer nos pedidos)
create table public.equipe (
  user_id uuid primary key references auth.users(id) on delete cascade,
  nome text not null,
  papel text not null default 'atendente' check (papel in ('dono','atendente','motoboy')),
  criado_em timestamptz not null default now()
);

create or replace function public.is_equipe() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.equipe where user_id = auth.uid());
$$;

-- Configuração da loja (uma linha só)
create table public.loja_config (
  id int primary key default 1 check (id = 1),
  modo_abertura text not null default 'auto' check (modo_abertura in ('auto','aberto','fechado')),
  horario jsonb not null default '{"0":null,"1":["14:00","22:00"],"2":["14:00","22:00"],"3":["14:00","22:00"],"4":["14:00","22:00"],"5":["14:00","23:00"],"6":["14:00","23:00"]}',
  pedido_minimo numeric(10,2) not null default 0,
  tempo_entrega text not null default '35 a 50 min',
  tempo_retirada text not null default '15 min',
  whatsapp text not null default '5561982022436',
  pix_nome text not null default 'Acaideira',
  pix_cidade text not null default 'Novo Gama',
  atualizado_em timestamptz not null default now()
);
insert into public.loja_config (id) values (1);

-- Bairros atendidos
create table public.bairros (
  id serial primary key,
  nome text not null unique,
  taxa numeric(10,2) not null default 0,
  ativo boolean not null default true,
  ordem int not null default 0
);
insert into public.bairros (nome, taxa, ordem) values
  ('Boa Vista 2', 3, 1), ('Boa Vista 1', 4, 2), ('Centro (Novo Gama)', 5, 3);

-- Itens esgotados (somem do site)
create table public.itens_esgotados (
  item_id text primary key,
  nome text not null,
  desde timestamptz not null default now()
);

-- Pedidos
create table public.pedidos (
  id uuid primary key default gen_random_uuid(),
  codigo text not null unique,
  cliente text not null,
  telefone text not null,
  modo text not null check (modo in ('entrega','retirada')),
  bairro text,
  endereco text,
  referencia text,
  obs text,
  itens jsonb not null,
  subtotal numeric(10,2) not null,
  taxa numeric(10,2) not null default 0,
  total numeric(10,2) not null,
  pagamento text not null check (pagamento in ('pix_online','cartao_online','pix_entrega','cartao_entrega','dinheiro')),
  troco_para numeric(10,2),
  pag_status text not null default 'pendente' check (pag_status in ('pendente','pago','na_entrega','expirado','estornado')),
  mp_payment_id text,
  status text not null default 'aguardando_pagamento' check (status in ('aguardando_pagamento','confirmado','em_producao','pronto','saiu','entregue','cancelado')),
  codigo_entrega text not null default lpad((floor(random()*10000))::int::text, 4, '0'),
  token_acompanhamento uuid not null default gen_random_uuid(),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index pedidos_status_idx on public.pedidos (status, criado_em desc);

-- Histórico de cada mudança de etapa
create table public.pedido_eventos (
  id bigserial primary key,
  pedido_id uuid not null references public.pedidos(id) on delete cascade,
  status_de text,
  status_para text not null,
  autor uuid,
  criado_em timestamptz not null default now()
);
create index pedido_eventos_pedido_idx on public.pedido_eventos (pedido_id);

create or replace function public.registra_evento() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.pedido_eventos (pedido_id, status_de, status_para, autor) values (new.id, null, new.status, auth.uid());
  elsif new.status is distinct from old.status then
    new.atualizado_em := now();
    insert into public.pedido_eventos (pedido_id, status_de, status_para, autor) values (new.id, old.status, new.status, auth.uid());
  end if;
  return new;
end $$;
create trigger pedidos_evento_ins after insert on public.pedidos for each row execute function public.registra_evento();
create trigger pedidos_evento_upd before update on public.pedidos for each row execute function public.registra_evento();

-- Segurança (RLS)
alter table public.equipe enable row level security;
alter table public.loja_config enable row level security;
alter table public.bairros enable row level security;
alter table public.itens_esgotados enable row level security;
alter table public.pedidos enable row level security;
alter table public.pedido_eventos enable row level security;

create policy equipe_ve_a_si on public.equipe for select to authenticated using (user_id = auth.uid());

create policy config_publica on public.loja_config for select to anon, authenticated using (true);
create policy config_equipe_edita on public.loja_config for update to authenticated using (public.is_equipe()) with check (public.is_equipe());

create policy bairros_publicos on public.bairros for select to anon, authenticated using (true);
create policy bairros_equipe on public.bairros for all to authenticated using (public.is_equipe()) with check (public.is_equipe());

create policy esgotados_publicos on public.itens_esgotados for select to anon, authenticated using (true);
create policy esgotados_equipe on public.itens_esgotados for all to authenticated using (public.is_equipe()) with check (public.is_equipe());

create policy pedidos_equipe_le on public.pedidos for select to authenticated using (public.is_equipe());
create policy pedidos_equipe_atualiza on public.pedidos for update to authenticated using (public.is_equipe()) with check (public.is_equipe());

create policy eventos_equipe_le on public.pedido_eventos for select to authenticated using (public.is_equipe());

-- Tempo real para o painel
alter publication supabase_realtime add table public.pedidos;
