const router = require('express').Router();
const { env } = require('../config');
const { setConfig, getConfig, gruposMonitorados } = require('../db');
const uazapi = require('../orkesio');
const { a, exigir, exigirGestor, avisar } = require('./comum');

// { jid do grupo: nome do condomínio } dos grupos (principal ou monitorados) de outros condomínios
async function gruposDeOutros(condominioId) {
  const { dbGlobal } = require('../db');
  const [linhas, conds] = await Promise.all([
    dbGlobal.from('config').select('condominio_id, chave, valor').in('chave', ['grupo_jid', 'grupos_monitorados']).neq('valor', ''),
    dbGlobal.from('condominios').select('id, nome'),
  ]);
  const mapa = {};
  for (const l of linhas.data || []) {
    if (l.condominio_id === condominioId) continue;
    const nome = (conds.data || []).find((c) => c.id === l.condominio_id)?.nome || 'outro condomínio';
    const jids = l.chave === 'grupo_jid' ? [l.valor] : gruposMonitorados({ grupos_monitorados: l.valor }).map((g) => g.jid);
    for (const j of jids) mapa[j] = nome;
  }
  return mapa;
}

const urlWebhook = () => `${env.APP_URL}/webhook/whatsapp/${env.WEBHOOK_SECRET}`;

router.get('/whatsapp', exigirGestor, a(async (req, res) => {
  let status = null;
  let erro = null;
  try { status = await uazapi.status(); } catch (e) { erro = e.message; }
  res.render('whatsapp', { titulo: 'Conexão do WhatsApp', status, erro, webhook: env.APP_URL ? urlWebhook().replace(env.WEBHOOK_SECRET, '•••') : '' });
}));

// Consultado pela página a cada poucos segundos enquanto o QR está na tela
router.get('/whatsapp/status.json', exigirGestor, a(async (req, res) => {
  try { res.json(await uazapi.status()); } catch (e) { res.status(502).json({ erro: e.message }); }
}));

// O síndico também conecta e desconecta (é um número só para todos os condomínios)
router.post('/whatsapp/conectar', exigirGestor, a(async (req, res) => {
  try {
    // Garante que as mensagens cheguem ao sistema antes de conectar
    if (env.APP_URL && env.WEBHOOK_SECRET) await uazapi.configurarWebhook(urlWebhook());
    const s = await uazapi.conectar(req.body.telefone || '');
    res.json(s);
  } catch (e) {
    res.status(502).json({ erro: e.message });
  }
}));

router.post('/whatsapp/desconectar', exigirGestor, a(async (req, res) => {
  try { await uazapi.desconectar(); avisar(req, 'WhatsApp desconectado.'); } catch (e) { avisar(req, 'Não foi possível desconectar: ' + e.message, 'erro'); }
  res.redirect('/whatsapp');
}));

router.post('/whatsapp/webhook', exigirGestor, a(async (req, res) => {
  try { await uazapi.configurarWebhook(urlWebhook()); avisar(req, 'Recebimento de mensagens configurado.'); } catch (e) { avisar(req, 'Falha ao configurar: ' + e.message, 'erro'); }
  res.redirect('/whatsapp');
}));

router.get('/whatsapp/grupos', exigir('admin'), a(async (req, res) => {
  let grupos = [];
  let erro = null;
  try { grupos = await uazapi.listarGrupos(); } catch (e) { erro = e.message; }
  const cfg = await getConfig();
  // Grupos que já são de outro condomínio (o mesmo número está em grupos de vários prédios)
  const outros = await gruposDeOutros(cfg.condominio_id);
  for (const g of grupos) g.deOutro = outros[g.jid] || null;
  const monitorados = gruposMonitorados(cfg);
  for (const g of grupos) g.monitorado = monitorados.some((m) => m.jid === g.jid);
  // Monitorados que não aparecem mais na lista (o assistente saiu do grupo)
  const sumidos = monitorados.filter((m) => !grupos.some((g) => g.jid === m.jid));
  res.render('grupos', { titulo: 'Grupos do condomínio', grupos, sumidos, erro, atual: cfg.grupo_jid, convite: cfg.grupo_convite || '' });
}));

router.post('/whatsapp/grupos', exigir('admin'), a(async (req, res) => {
  const cfg = await getConfig();
  const outros = await gruposDeOutros(cfg.condominio_id);
  if (req.body.jid && outros[req.body.jid]) { avisar(req, `Esse grupo já é o grupo dos moradores do ${outros[req.body.jid]}.`, 'erro'); return res.redirect('/whatsapp/grupos'); }
  await setConfig({ grupo_jid: req.body.jid || '', grupo_nome: req.body.nome || '' });
  if (!req.body.jid) { avisar(req, 'Grupo principal desligado.'); return res.redirect('/whatsapp/grupos'); }
  // O principal não fica também na lista de monitorados
  const resto = gruposMonitorados(cfg).filter((g) => g.jid !== req.body.jid);
  await setConfig({ grupos_monitorados: JSON.stringify(resto) });
  const convite = await buscarConvite(req.body.jid);
  avisar(req, `O assistente passa a ler o grupo "${req.body.nome}". ${convite.texto}`, convite.ok ? 'ok' : 'erro');
  res.redirect('/whatsapp/grupos');
}));

// Busca o link de convite do grupo na Orkesio e guarda em Ajustes do prédio (precisa ser admin do grupo)
async function buscarConvite(jid) {
  try {
    const { link } = await uazapi.linkDoGrupo(jid);
    if (link) { await setConfig({ grupo_convite: link }); return { ok: true, texto: 'O link de convite do grupo foi buscado e salvo.' }; }
    return { ok: false, texto: 'Não deu para buscar o link de convite: o WhatsApp só entrega o link a administradores. Torne o número do assistente administrador do grupo e toque em "Buscar link de convite".' };
  } catch (e) {
    return { ok: false, texto: `Não deu para buscar o link de convite (${e.message}).` };
  }
}

// Outros grupos do prédio (conversa geral, bloco, etc.): o assistente lê, grava no radar e chama no privado
// quem relatar problema, mas não posta avisos nem usa o link deles
router.post('/whatsapp/grupos/monitorar', exigir('admin'), a(async (req, res) => {
  const cfg = await getConfig();
  const jid = String(req.body.jid || '');
  if (!/^[0-9a-z@.\-]+$/i.test(jid)) return res.redirect('/whatsapp/grupos');
  let lista = gruposMonitorados(cfg);
  if (req.body.acao === 'parar') {
    lista = lista.filter((g) => g.jid !== jid);
    avisar(req, `O assistente parou de ler o grupo "${req.body.nome || ''}".`);
  } else {
    const outros = await gruposDeOutros(cfg.condominio_id);
    if (outros[jid]) { avisar(req, `Esse grupo já é do ${outros[jid]}.`, 'erro'); return res.redirect('/whatsapp/grupos'); }
    if (jid === cfg.grupo_jid || lista.some((g) => g.jid === jid)) return res.redirect('/whatsapp/grupos');
    lista.push({ jid, nome: String(req.body.nome || '').slice(0, 120) });
    avisar(req, `O assistente passa a ler também o grupo "${req.body.nome}".`);
  }
  await setConfig({ grupos_monitorados: JSON.stringify(lista) });
  res.redirect('/whatsapp/grupos');
}));

router.post('/whatsapp/grupos/convite', exigir('admin'), a(async (req, res) => {
  const cfg = await getConfig();
  if (!cfg.grupo_jid) { avisar(req, 'Escolha primeiro o grupo dos moradores.', 'erro'); return res.redirect('/whatsapp/grupos'); }
  const convite = await buscarConvite(cfg.grupo_jid);
  avisar(req, convite.texto, convite.ok ? 'ok' : 'erro');
  res.redirect('/whatsapp/grupos');
}));


module.exports = router;
