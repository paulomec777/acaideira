-- Preparada em 24/12/2026. AINDA NÃO APLICADA no Supabase: espera o sim do dono do site.
-- Aplicar DEPOIS de publicar o site novo e recarregar o painel da loja: o painel antigo finaliza a entrega e confirma pagamento direto na tabela e seria recusado.
-- Para voltar atrás:
--   drop trigger pedidos_trava_entrega on public.pedidos; grant update on public.pedidos to authenticated;

-- O painel só muda a etapa. Pagamento, valor, código, modo e dados do cliente não mudam pelo navegador.
revoke update on public.pedidos from authenticated, anon;
grant update (status) on public.pedidos to authenticated;

-- Entrega só termina pela função finaliza_entrega e pedido online só sai da espera com o pagamento registrado
-- (Mercado Pago ou confirma_manual). As funções rodam com o dono do banco. Sem "security definer" de propósito:
-- é assim que a trava enxerga quem está pedindo.
create or replace function privado.trava_entrega() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated','anon') or new.status is not distinct from old.status then return new; end if;
  if new.status = 'entregue' and old.modo = 'entrega' then
    raise exception 'Entrega só é finalizada com o código do cliente.' using errcode = '42501';
  end if;
  if old.status = 'aguardando_pagamento' and new.status <> 'cancelado' then
    raise exception 'Este pedido ainda espera o pagamento.' using errcode = '42501';
  end if;
  if new.status = 'aguardando_pagamento' or old.status = 'cancelado' then
    raise exception 'Este pedido não pode voltar para essa etapa.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger pedidos_trava_entrega before update on public.pedidos for each row execute function privado.trava_entrega();
