-- Até 3 números por morador: "telefone" é o principal (o que tem WhatsApp e recebe as mensagens)
-- e "telefones_extras" guarda até 2 outros números da mesma pessoa, que o assistente também reconhece.
alter table moradores add column if not exists telefones_extras text[] not null default '{}';
create index if not exists moradores_telefones_extras_idx on moradores using gin (telefones_extras);
