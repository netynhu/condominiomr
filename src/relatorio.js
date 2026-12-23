// Relatório diário das pendências do prédio, pelo WhatsApp, só para o síndico e a administração
const { db, ok, getConfig, setConfig } = require('./db');
const { env } = require('./config');
const sv = require('./servicos');
const { agoraBR, rotuloUnidade } = require('./util');

const DIA = 86400000;
const desde = (ms) => new Date(Date.now() - ms).toISOString();
const dias = (iso) => Math.floor((Date.now() - new Date(iso).getTime()) / DIA);
const corta = (s, n = 70) => (String(s || '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s || ''));
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

// Contagens e listas das pendências (só leitura)
async function levantar() {
  const [abertos, novos, resolvidos, reclamacoes, duvidas, encomendas, conferir, reservasHoje] = await Promise.all([
    db.from('chamados').select('id, titulo, prioridade, status, categoria, criado_em').in('status', ['aberto', 'em_andamento']).order('criado_em'),
    db.from('chamados').select('id', { count: 'exact', head: true }).gte('criado_em', desde(DIA)),
    db.from('chamados').select('id', { count: 'exact', head: true }).eq('status', 'resolvido').gte('resolvido_em', desde(DIA)),
    db.from('reclamacoes').select('id, tipo, criado_em').in('status', ['nova', 'em_tratamento']).order('criado_em'),
    db.from('duvidas').select('id, pergunta, criado_em').eq('status', 'aberta').order('criado_em'),
    db.from('encomendas').select('id, recebida_em').eq('status', 'aguardando').lte('recebida_em', desde(3 * DIA)),
    db.from('moradores').select('id', { count: 'exact', head: true }).eq('ativo', true).eq('conferido', false),
    (() => { const { dataISO } = agoraBR(); return db.from('reservas').select('id, inicio, espacos(nome), moradores(nome, unidades(bloco, numero))').in('status', ['agendada', 'em_uso']).gte('inicio', `${dataISO}T00:00:00-03:00`).lte('inicio', `${dataISO}T23:59:59-03:00`).order('inicio'); })(),
  ]);
  const lista = (r) => (r.error ? [] : r.data || []);
  const conta = (r) => (r.error ? 0 : r.count || 0);
  return {
    abertos: lista(abertos), novos: conta(novos), resolvidos: conta(resolvidos),
    reclamacoes: lista(reclamacoes), duvidas: lista(duvidas), encomendas: lista(encomendas),
    conferir: conta(conferir), reservasHoje: lista(reservasHoje),
  };
}

function montar(cfg, p) {
  const { dataISO } = agoraBR();
  const data = dataISO.split('-').reverse().slice(0, 2).join('/');
  const urgentes = p.abertos.filter((c) => ['urgente', 'alta'].includes(c.prioridade));
  const parados = p.abertos.filter((c) => dias(c.criado_em) >= 3);
  const link = (rota) => (env.APP_URL ? ` ${env.APP_URL}${rota}` : '');
  const faixa = '━━━━━━━━━━━━━━━';
  const linhas = [`🚨 *PENDÊNCIAS DO DIA ${data}* 🚨\n${faixa}`]; // o nome do prédio já vai no cabeçalho do envio

  const bloco = [`🔧 *Chamados:* ${plural(p.abertos.length, 'em aberto', 'em aberto')}`
    + ` · ${plural(p.novos, 'novo', 'novos')} e ${plural(p.resolvidos, 'resolvido', 'resolvidos')} nas últimas 24h`];
  for (const c of urgentes.slice(0, 5)) bloco.push(`• ⚠️ nº ${c.id} ${corta(c.titulo)} (${c.prioridade})`);
  for (const c of parados.filter((c) => !urgentes.includes(c)).slice(0, 5)) bloco.push(`• nº ${c.id} ${corta(c.titulo)} · aberto há ${plural(dias(c.criado_em), 'dia', 'dias')}`);
  if (p.abertos.length) bloco.push(`Ver no painel:${link('/chamados')}`.trim());
  linhas.push(bloco.join('\n'));

  if (p.reclamacoes.length) {
    const b = [`📣 *Reclamações sem tratativa:* ${p.reclamacoes.length}`];
    for (const r of p.reclamacoes.slice(0, 5)) b.push(`• nº ${r.id} ${corta(r.tipo, 40)} · há ${plural(dias(r.criado_em), 'dia', 'dias')}`);
    b.push(`Ver no painel:${link('/reclamacoes')}`.trim());
    linhas.push(b.join('\n'));
  }
  if (p.duvidas.length) {
    const b = [`❓ *Dúvidas de moradores sem resposta:* ${p.duvidas.length}`];
    for (const d of p.duvidas.slice(0, 5)) b.push(`• nº ${d.id} ${corta(d.pergunta)}`);
    b.push('Responda por aqui com *resposta N:* e o texto, ou pelo painel.');
    linhas.push(b.join('\n'));
  }
  if (p.encomendas.length) linhas.push(`📦 *Encomendas há mais de 3 dias na portaria:* ${p.encomendas.length}`);
  if (p.conferir) linhas.push(`👥 *Cadastros pelo grupo para conferir:* ${p.conferir}${link('/moradores')}`);
  if (p.reservasHoje.length) {
    const b = [`📅 *Reservas de hoje:* ${p.reservasHoje.length}`];
    for (const r of p.reservasHoje.slice(0, 5)) {
      const hora = new Date(r.inicio).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
      const quem = r.moradores ? `${r.moradores.nome}${r.moradores.unidades ? ` (${rotuloUnidade(r.moradores.unidades)})` : ''}` : '';
      b.push(`• ${hora} ${r.espacos?.nome || 'Espaço'}${quem ? ` · ${quem}` : ''}`);
    }
    linhas.push(b.join('\n'));
  }
  const nada = !p.abertos.length && !p.reclamacoes.length && !p.duvidas.length && !p.encomendas.length && !p.conferir;
  if (nada) linhas.push('✅ Nenhuma pendência. Tudo em dia!');
  linhas.push(`${faixa}\n_Relatório diário · 18h_`);
  return linhas.join('\n\n');
}

// Uma vez por dia, às 18h (até 22h, caso o servidor estivesse desligado às 18h)
async function enviarDiario() {
  const { hora, dataISO } = agoraBR();
  if (hora < 18 || hora >= 22) return;
  const cfg = await getConfig();
  if (cfg.relatorio_diario === '0' || cfg.relatorio_18h_em === dataISO) return;
  await setConfig({ relatorio_18h_em: dataISO });
  const texto = montar(cfg, await levantar());
  for (const tel of await require('./duvidas').telefonesDaAdministracao()) await sv.enviar(tel, texto, null, 'síndico');
}

module.exports = { enviarDiario, levantar, montar };
