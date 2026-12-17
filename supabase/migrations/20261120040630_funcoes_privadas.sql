-- Exportado do banco em 17/12/2026 (migração já aplicada no Supabase)

create schema if not exists privado;
grant usage on schema privado to authenticated;

create or replace function privado.is_equipe() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.equipe where user_id = auth.uid());
$$;
revoke all on function privado.is_equipe() from public, anon;
grant execute on function privado.is_equipe() to authenticated;

alter policy config_equipe_edita on public.loja_config using (privado.is_equipe()) with check (privado.is_equipe());
alter policy bairros_equipe on public.bairros using (privado.is_equipe()) with check (privado.is_equipe());
alter policy esgotados_equipe on public.itens_esgotados using (privado.is_equipe()) with check (privado.is_equipe());
alter policy pedidos_equipe_le on public.pedidos using (privado.is_equipe());
alter policy pedidos_equipe_atualiza on public.pedidos using (privado.is_equipe()) with check (privado.is_equipe());
alter policy eventos_equipe_le on public.pedido_eventos using (privado.is_equipe());
drop function public.is_equipe();

alter function public.registra_evento() set schema privado;
revoke all on function privado.registra_evento() from public, anon, authenticated;
