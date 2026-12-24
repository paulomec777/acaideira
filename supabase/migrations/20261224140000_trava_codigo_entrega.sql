-- Preparada em 24/12/2026. AINDA NÃO APLICADA no Supabase: espera o sim do dono do site.
-- Aplicar DEPOIS de publicar o site novo e recarregar o painel da loja: o painel antigo finaliza direto na tabela e seria recusado.
-- Para voltar atrás:
--   drop trigger pedidos_trava_entrega on public.pedidos; grant update on public.pedidos to authenticated;

-- O painel só muda a etapa e o pagamento. Valor, código, modo e dados do cliente não mudam pelo navegador.
revoke update on public.pedidos from authenticated, anon;
grant update (status, pag_status) on public.pedidos to authenticated;

-- Entrega só termina pela função finaliza_entrega, que roda com o dono do banco. Sem "security definer" de propósito:
-- é assim que a trava enxerga quem está pedindo.
create or replace function privado.trava_entrega() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.status = 'entregue' and old.status is distinct from 'entregue' and old.modo = 'entrega' and current_user in ('authenticated','anon') then
    raise exception 'Entrega só é finalizada com o código do cliente.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger pedidos_trava_entrega before update on public.pedidos for each row execute function privado.trava_entrega();
