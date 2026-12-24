-- Preparada em 20/12/2026. AINDA NÃO APLICADA no Supabase: espera o sim do dono do site.
-- A equipe da loja (usuários logados) só precisa mudar a etapa do pedido e o status do pagamento
-- (é o que o painel em public/js/online.js faz). Antes, a política permitia mudar qualquer coluna,
-- inclusive o total. Agora só status e pag_status podem ser alterados por quem está logado.
-- O servidor (server.js) usa a chave de serviço e não é afetado.
-- O gatilho registra_evento continua preenchendo atualizado_em sozinho (gatilho não passa por essa permissão).
revoke update on table public.pedidos from authenticated;
grant update (status, pag_status) on table public.pedidos to authenticated;
