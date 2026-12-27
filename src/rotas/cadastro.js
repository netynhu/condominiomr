const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { env } = require('../config');
const { enviarBotoes } = require('../servicos');
const { db, ok, getConfig, setConfig } = require('../db');
const { normalizarTelefone, agoraBR } = require('../util');
const { a, exigir, avisar } = require('./comum');

const admin = exigir('admin');

const { unidadeId, escolherPrincipal } = require('../servicos');

// Números informados num campo ("11 99999-8888 / 11 98888-7777") ou em vários campos
const numerosDe = (...campos) => campos.flatMap((c) => String(c || '').split(/[|/,;]| e /)).map((t) => t.trim()).filter(Boolean);
const semColunaExtras = (e) => /telefones_extras/.test(e?.message || '');
function avisoNumeros(r, informados) {
  const partes = [];
  if (informados[0] && normalizarTelefone(informados[0]) !== r.principal) partes.push(`O número principal passou a ser ${r.principal}, que é o que tem WhatsApp.`);
  if (r.semWhatsapp.length) partes.push(`Sem WhatsApp: ${r.semWhatsapp.join(', ')}.`);
  return partes.length ? ' ' + partes.join(' ') : '';
}

// ---------- Moradores ----------
router.get('/moradores', admin, a(async (req, res) => {
  const busca = String(req.query.q || '').trim().toLowerCase();
  const [moradores] = await Promise.all([
    db.from('moradores').select('*, unidade:unidades(*)').order('nome').then(ok),
  ]);
  const lista = busca
    ? moradores.filter((m) => [m.nome, m.telefone, m.email, m.unidade?.numero, m.unidade?.bloco, m.vaga && `vaga ${m.vaga}`].join(' ').toLowerCase().includes(busca))
    : moradores;
  lista.sort((x, y) => `${x.unidade?.bloco || ''}${(x.unidade?.numero || '').padStart(6, '0')}`.localeCompare(`${y.unidade?.bloco || ''}${(y.unidade?.numero || '').padStart(6, '0')}`));
  // Cadastros feitos pelo próprio morador (pelo grupo) que a administração ainda não conferiu
  const porUnidade = {};
  for (const m of moradores) if (m.unidade_id && m.ativo) porUnidade[m.unidade_id] = (porUnidade[m.unidade_id] || 0) + 1;
  const paraConferir = moradores.filter((m) => m.autocadastro && m.conferido === false)
    .sort((x, y) => new Date(y.criado_em) - new Date(x.criado_em))
    .map((m) => ({ ...m, naUnidade: porUnidade[m.unidade_id] || 0 }));
  const { ETAPAS } = require('../autocadastro');
  const parados = ok(await db.from('contatos_pendentes').select('telefone, nome_whatsapp, dados, atualizado_em').order('atualizado_em', { ascending: false }))
    .filter((p) => p.dados?.etapa && ETAPAS[p.dados.etapa] && Date.now() - new Date(p.atualizado_em).getTime() > 10 * 60000)
    .map((p) => ({ ...p, etapa: ETAPAS[p.dados.etapa] }));
  const cfg = await getConfig();
  let linkCadastro = '';
  try { const n = await require('../orkesio').numeroDaInstancia(); if (n) linkCadastro = `https://wa.me/${n}?text=${encodeURIComponent('Quero me cadastrar')}`; } catch { /* sem conexão */ }
  res.render('moradores', {
    titulo: 'Moradores', lista, busca, total: moradores.length, paraConferir, parados, linkCadastro, convite: textoConviteCadastro(cfg, linkCadastro),
    autocadastro: cfg.autocadastro !== '0', temGrupo: Boolean(cfg.grupo_jid), grupoNome: cfg.grupo_nome,
    novo: { telefone: req.query.telefone || '', nome: req.query.nome || '' },
  });
}));

function textoConviteCadastro(cfg, link) {
  return `📝 *Cadastro no assistente do ${cfg.nome_predio}*\n\nO prédio agora tem um assistente no WhatsApp. Com ele você abre chamados de manutenção (pode mandar foto e áudio), tira dúvidas sobre as regras do prédio e recebe os avisos da administração.\n\nPara se cadastrar, toque no link abaixo e envie a mensagem que já vem pronta:\n👉 ${link || '(link do assistente)'}\n\nO cadastro leva 1 minuto. Só números que estão neste grupo conseguem se cadastrar.\n\n_${cfg.nome_predio} · Administração_`;
}

// Posta no grupo o convite para os moradores se cadastrarem
router.post('/moradores/convite-grupo', admin, a(async (req, res) => {
  const cfg = await getConfig();
  if (!cfg.grupo_jid) { avisar(req, 'Escolha o grupo dos moradores em WhatsApp > Grupos antes de enviar o convite.', 'erro'); return res.redirect('/moradores'); }
  const uazapi = require('../orkesio');
  const n = await uazapi.numeroDaInstancia();
  if (!n) { avisar(req, 'O WhatsApp do assistente não está conectado. Conecte em WhatsApp antes de enviar o convite.', 'erro'); return res.redirect('/moradores'); }
  try {
    await uazapi.enviarNoGrupo(cfg.grupo_jid, textoConviteCadastro(cfg, `https://wa.me/${n}?text=${encodeURIComponent('Quero me cadastrar')}`));
    avisar(req, `Convite enviado no grupo ${cfg.grupo_nome || 'dos moradores'}. Os cadastros vão aparecer aqui em "Cadastros pelo grupo para conferir".`);
  } catch (e) {
    avisar(req, `Não foi possível postar no grupo: ${e.message}. Confira se o número do assistente está no grupo e pode enviar mensagens.`, 'erro');
  }
  res.redirect('/moradores');
}));

router.post('/moradores/conferir-todos', admin, a(async (req, res) => {
  const r = ok(await db.from('moradores').update({ conferido: true }).eq('autocadastro', true).eq('conferido', false).select('id'));
  avisar(req, `${r.length} cadastro(s) conferido(s). Esses moradores já podem registrar reclamações.`);
  res.redirect('/moradores');
}));

router.post('/moradores/:id/desbloquear', admin, a(async (req, res) => {
  const m = ok(await db.from('moradores').update({ bloqueado_ate: null, fora_assunto_vezes: 0 }).eq('id', req.params.id).select('nome').single());
  avisar(req, `Atendimento de ${m.nome} liberado. O assistente volta a responder normalmente.`);
  res.redirect(`/moradores/${req.params.id}`);
}));

router.post('/moradores/:id/conferir', admin, a(async (req, res) => {
  const m = ok(await db.from('moradores').update({ conferido: true }).eq('id', req.params.id).select('nome').single());
  avisar(req, `Cadastro de ${m.nome} conferido.`);
  res.redirect(req.body.voltar === 'ficha' ? `/moradores/${req.params.id}` : '/moradores');
}));

router.post('/moradores', admin, a(async (req, res) => {
  const b = req.body;
  const informados = numerosDe(b.telefone, b.outros_telefones);
  const nums = await escolherPrincipal(informados);
  const telefone = nums.principal;
  if (!b.nome || telefone.length < 12) { avisar(req, 'Informe nome e telefone com DDD.', 'erro'); return res.redirect('/moradores'); }
  const dadosNovo = {
    nome: b.nome.trim(), telefone, email: b.email || null, tipo: b.tipo || 'morador', vaga: (b.vaga || '').trim() || null,
    unidade_id: await unidadeId(b.bloco, b.numero),
  };
  if (nums.extras.length) dadosNovo.telefones_extras = nums.extras;
  const r = await db.from('moradores').insert(dadosNovo).select('*, unidade:unidades(*)').single();
  if (semColunaExtras(r.error)) { avisar(req, 'O banco ainda não aceita mais de um número por morador (falta a migração 017).', 'erro'); return res.redirect('/moradores'); }
  if (r.error) { avisar(req, r.error.code === '23505' ? 'Este telefone já está cadastrado.' : r.error.message, 'erro'); return res.redirect('/moradores'); }
  await db.from('contatos_pendentes').delete().eq('telefone', telefone);
  let enviado = false;
  if (b.boas_vindas === 'on') enviado = await enviarBoasVindas(r.data);
  avisar(req, `${b.nome} cadastrado. O assistente já reconhece ${nums.extras.length ? 'estes números' : 'este número'}.${avisoNumeros(nums, informados)}${enviado ? ' A mensagem de boas-vindas foi enviada no WhatsApp.' : ''}`);
  res.redirect('/moradores');
}));

async function enviarBoasVindas(m) {
  try { return await require('../servicos').boasVindas(m); } catch (e) { console.error('[boas-vindas]', e.message); return false; }
}

// Importação: uma linha por morador -> nome; telefone; bloco; apartamento; e-mail; vaga
router.post('/moradores/importar', admin, a(async (req, res) => {
  const linhas = String(req.body.lista || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const campos = linhas.map((l) => l.split(/[;\t]/).map((x) => (x || '').trim()));
  // Confere de uma vez quais números têm WhatsApp (até 3 por pessoa, separados por / ou |)
  let verificados = null;
  try { verificados = await require('../orkesio').verificarNumeros(campos.flatMap((c) => numerosDe(c[1]).slice(0, 3).map(normalizarTelefone))); } catch (e) { console.error('[importar] números', e.message); }
  // Números já cadastrados neste prédio: a importação não mexe nesses cadastros
  const existentes = ok(await db.from('moradores').select('telefone, telefones_extras'));
  const jaTem = new Set(existentes.flatMap((m) => [m.telefone, ...(m.telefones_extras || [])]));
  let criados = 0; let trocados = 0; const erros = []; const pulados = []; const semZap = []; const novos = [];
  for (const [i, [nome, tel, bloco, numero, email, vaga]] of campos.entries()) {
    const informados = numerosDe(tel).slice(0, 3);
    if (informados.some((t) => jaTem.has(normalizarTelefone(t)))) { pulados.push(`linha ${i + 1}`); continue; }
    const nums = await escolherPrincipal(informados, verificados);
    if (!nome || nums.principal.length < 12) { erros.push(`linha ${i + 1}`); continue; }
    if (verificados && !verificados[normalizarTelefone(nums.principal)] && !Object.values(verificados).includes(nums.principal)) semZap.push(`linha ${i + 1}`);
    if (normalizarTelefone(informados[0]) !== nums.principal) trocados++;
    const dados = { nome, telefone: nums.principal, email: email || null, vaga: vaga || null, unidade_id: await unidadeId(bloco, numero) };
    if (nums.extras.length) dados.telefones_extras = nums.extras;
    const r = await db.from('moradores').insert(dados).select('*, unidade:unidades(*)').single();
    if (r.error) erros.push(`linha ${i + 1}${semColunaExtras(r.error) ? ' (falta a migração 017)' : ''}`);
    else { criados++; novos.push(r.data); for (const t of [nums.principal, ...nums.extras]) jaTem.add(t); }
  }
  // Boas-vindas de uma importação vão pela fila lenta, para não arriscar o número
  const naFila = req.body.boas_vindas === 'on' && novos.length ? await require('../servicos').boasVindasEmFila(novos) : 0;
  const partes = [`${criados} moradores importados.`];
  if (!verificados) partes.push('Não deu para conferir quais números têm WhatsApp (o WhatsApp está conectado?): ficou o primeiro número de cada um.');
  if (trocados) partes.push(`Em ${trocados}, o principal passou a ser outro número, o que tem WhatsApp.`);
  if (semZap.length) partes.push(`Sem nenhum número com WhatsApp: ${semZap.join(', ')}.`);
  if (pulados.length) partes.push(`Já cadastrados (não mexi): ${pulados.join(', ')}.`);
  if (naFila) partes.push(`Boas-vindas na fila para ${naFila} (saem aos poucos).`);
  if (erros.length) partes.push(`Não importadas: ${erros.join(', ')}.`);
  avisar(req, partes.join(' '), erros.length ? 'erro' : 'ok');
  res.redirect('/moradores');
}));

// Retomar cadastros que pararam no meio (manda de novo a pergunta da etapa)
router.post('/pendentes/retomar', admin, a(async (req, res) => {
  const { retomar } = require('../autocadastro');
  const pedidos = [].concat(req.body.tel || []).map(String).filter((t) => /^\d{10,15}$/.test(t)).slice(0, 50);
  let enviados = 0; const falhas = [];
  for (const [i, tel] of pedidos.entries()) {
    if (i) await new Promise((r) => setTimeout(r, 4000));
    try { if (await retomar(tel)) enviados++; } catch (e) { falhas.push(tel.slice(-4)); console.error('[retomar]', tel, e.message); }
  }
  avisar(req, `Cadastro retomado com ${enviados} ${enviados === 1 ? 'pessoa' : 'pessoas'}.${falhas.length ? ` Não foi possível enviar para os finais ${falhas.join(', ')}. Confira se o WhatsApp está conectado.` : ''}`, falhas.length ? 'erro' : 'ok');
  res.redirect('/moradores');
}));

router.post('/pendentes/:tel/ignorar', admin, a(async (req, res) => {
  await db.from('contatos_pendentes').delete().eq('telefone', req.params.tel);
  res.redirect('/moradores');
}));

router.get('/moradores/:id', admin, a(async (req, res) => {
  const m = ok(await db.from('moradores').select('*, unidade:unidades(*)').eq('id', req.params.id).single());
  const [memoria, mensagens, chamados, grupo] = await Promise.all([
    db.from('memoria').select('*').eq('morador_id', m.id).order('criado_em', { ascending: false }).then(ok),
    db.from('mensagens').select('*').eq('morador_id', m.id).order('criado_em', { ascending: false }).limit(60).then(ok),
    db.from('chamados').select('*').eq('morador_id', m.id).order('criado_em', { ascending: false }).limit(20).then(ok),
    db.from('grupo_mensagens').select('*').eq('morador_id', m.id).order('criado_em', { ascending: false }).limit(20).then(ok),
  ]);
  res.render('morador', { titulo: m.nome, m, memoria, mensagens: mensagens.reverse(), chamados, grupo });
}));

router.post('/moradores/:id', admin, a(async (req, res) => {
  const b = req.body;
  const informados = numerosDe(b.telefone, b.telefone2, b.telefone3);
  const nums = await escolherPrincipal(informados);
  if (nums.principal.length < 12) { avisar(req, 'Informe o WhatsApp com DDD.', 'erro'); return res.redirect(`/moradores/${req.params.id}`); }
  const extras = b.tem_extras === '1' ? { telefones_extras: nums.extras } : {};
  const r = await db.from('moradores').update({
    ...extras, nome: b.nome, telefone: nums.principal, email: b.email || null, tipo: b.tipo, vaga: (b.vaga || '').trim() || null,
    ativo: b.ativo === 'on', aceita_avisos: b.aceita_avisos === 'on', resumo_perfil: b.resumo_perfil || null,
    unidade_id: await unidadeId(b.bloco, b.numero),
  }).eq('id', req.params.id);
  avisar(req, r.error ? (semColunaExtras(r.error) ? 'O banco ainda não aceita mais de um número por morador (falta a migração 017).' : r.error.message) : `Dados salvos.${avisoNumeros(nums, informados)}`, r.error ? 'erro' : 'ok');
  res.redirect(`/moradores/${req.params.id}`);
}));

router.post('/moradores/:id/boas-vindas', admin, a(async (req, res) => {
  const m = ok(await db.from('moradores').select('*, unidade:unidades(*)').eq('id', req.params.id).single());
  const enviado = await enviarBoasVindas(m);
  avisar(req, enviado ? 'Boas-vindas enviadas no WhatsApp.' : 'Não foi possível enviar agora. Confira a conexão do WhatsApp.', enviado ? 'ok' : 'erro');
  res.redirect(`/moradores/${req.params.id}`);
}));

router.post('/moradores/:id/excluir', admin, a(async (req, res) => {
  ok(await db.from('moradores').delete().eq('id', req.params.id));
  avisar(req, 'Morador excluído, com a memória e as mensagens dele.');
  res.redirect('/moradores');
}));

// A memória não tem condomínio próprio: só mexe na de moradores do condomínio da vez
async function moradorDaqui(id) {
  const r = ok(await db.from('moradores').select('id').eq('id', id).limit(1));
  return r.length > 0;
}

router.post('/moradores/:id/memoria', admin, a(async (req, res) => {
  if (!(await moradorDaqui(req.params.id))) return res.redirect('/moradores');
  if (req.body.fato) ok(await db.from('memoria').insert({ morador_id: req.params.id, fato: req.body.fato.slice(0, 300), origem: 'administracao' }));
  res.redirect(`/moradores/${req.params.id}#memoria`);
}));

router.post('/memoria/:id/excluir', admin, a(async (req, res) => {
  const [f] = ok(await db.from('memoria').select('morador_id').eq('id', req.params.id).limit(1));
  if (!f || !(await moradorDaqui(f.morador_id))) return res.redirect('/moradores');
  ok(await db.from('memoria').delete().eq('id', req.params.id));
  res.redirect(`/moradores/${f.morador_id}#memoria`);
}));

// ---------- Documentos que o assistente consulta ----------
router.get('/documentos', admin, a(async (req, res) => {
  const docs = ok(await db.from('documentos').select('*').order('criado_em'));
  const editar = req.query.editar ? docs.find((d) => d.id === req.query.editar) : null;
  res.render('documentos', { titulo: 'Documentos do prédio', docs, editar });
}));

router.post('/documentos', admin, a(async (req, res) => {
  const { id, titulo, conteudo } = req.body;
  if (!titulo || !conteudo) { avisar(req, 'Preencha título e conteúdo.', 'erro'); return res.redirect('/documentos'); }
  if (id) ok(await db.from('documentos').update({ titulo, conteudo, ativo: req.body.ativo === 'on' }).eq('id', id));
  else ok(await db.from('documentos').insert({ titulo, conteudo }));
  avisar(req, 'Documento salvo. O assistente já usa o novo texto.');
  res.redirect('/documentos');
}));

router.post('/documentos/:id/excluir', admin, a(async (req, res) => {
  ok(await db.from('documentos').delete().eq('id', req.params.id));
  res.redirect('/documentos');
}));

// ---------- Equipe (usuários do painel) ----------
// Cada pessoa da equipe é ligada a um ou mais condomínios (usuario_condominios).
// A tela mostra só a equipe do condomínio da vez. Excluir tira a pessoa deste condomínio;
// ela só é apagada de vez quando não atende mais nenhum.
const { dbGlobal } = require('../db');
const { condominioAtual } = require('../contexto');

async function equipeDoCondominio() {
  let links = await dbGlobal.from('usuario_condominios').select('usuario_id, turno').eq('condominio_id', condominioAtual());
  if (links.error) links = await dbGlobal.from('usuario_condominios').select('usuario_id').eq('condominio_id', condominioAtual()); // antes da migração 014
  const turnos = Object.fromEntries(ok(links).map((l) => [l.usuario_id, l.turno || null]));
  const ids = Object.keys(turnos);
  if (!ids.length) return [];
  // O super admin (dono) não aparece na equipe de nenhum condomínio
  const lista = ok(await dbGlobal.from('usuarios').select('id, nome, email, perfil, telefone, ativo, dono, criado_em').in('id', ids).eq('dono', false).order('nome'));
  return lista.map((x) => ({ ...x, turno: turnos[x.id] }));
}

// Horário de trabalho da manutenção vindo do formulário (dias marcados + das/às)
function turnoDoFormulario(body) {
  const dias = [].concat(body.dias || []).map(Number).filter((n) => n >= 0 && n <= 6);
  const hora = (v) => (/^\d{2}:\d{2}$/.test(String(v || '')) ? v : null);
  if (!dias.length || !hora(body.turno_inicio) || !hora(body.turno_fim)) return null;
  return { dias: [...new Set(dias)].sort(), inicio: body.turno_inicio, fim: body.turno_fim };
}

async function salvarTurno(usuarioId, perfil, body) {
  if (perfil !== 'zelador') return;
  const r = await dbGlobal.from('usuario_condominios').update({ turno: turnoDoFormulario(body) }).eq('usuario_id', usuarioId).eq('condominio_id', condominioAtual());
  if (r.error) console.error('[turno]', r.error.message); // migração 014 ainda não rodou
}

const PERFIS = ['sindico', 'admin', 'zelador', 'portaria', 'conselho'];

// Proteção da equipe: só o síndico (ou o super admin) cria ou altera um síndico, e só ele troca
// e-mail ou senha de quem também atende outro condomínio. Devolve o motivo do bloqueio, ou null.
async function bloqueioNaEquipe(req, alvoId, perfilNovo, mudaLogin) {
  const gestor = require('./comum').ehGestor(req.session.usuario);
  if (perfilNovo && !PERFIS.includes(perfilNovo)) return 'Perfil inválido.';
  if (gestor) return null;
  if (perfilNovo === 'sindico') return 'Só o síndico pode cadastrar ou alterar o acesso de um síndico.';
  if (!alvoId) return null;
  const [alvo] = ok(await dbGlobal.from('usuarios').select('perfil').eq('id', alvoId).limit(1));
  if (alvo?.perfil === 'sindico') return 'Só o síndico pode alterar ou excluir o acesso de um síndico.';
  if (mudaLogin) {
    const outros = ok(await dbGlobal.from('usuario_condominios').select('condominio_id').eq('usuario_id', alvoId).neq('condominio_id', condominioAtual()).limit(1));
    if (outros.length) return 'Esta pessoa também atende outro condomínio: só o síndico pode trocar o e-mail ou a senha dela.';
  }
  return null;
}

async function daEquipe(usuarioId) {
  const r = ok(await dbGlobal.from('usuario_condominios').select('usuario_id').eq('usuario_id', usuarioId).eq('condominio_id', condominioAtual()).limit(1));
  return r.length > 0;
}

router.get('/equipe', admin, a(async (req, res) => {
  res.render('equipe', { titulo: 'Equipe e acessos', usuarios: await equipeDoCondominio() });
}));

// Gera um link de acesso sem senha (bom para o zelador) e manda pelo WhatsApp
router.post('/equipe/:id/link', admin, a(async (req, res) => {
  if (!(await daEquipe(req.params.id))) return res.redirect('/equipe');
  const [alvo] = ok(await dbGlobal.from('usuarios').select('perfil').eq('id', req.params.id).limit(1));
  if (alvo?.perfil !== 'zelador') { avisar(req, 'O link sem senha é só para a equipe de manutenção. Os outros perfis entram com e-mail e senha.', 'erro'); return res.redirect('/equipe'); }
  const token = crypto.randomBytes(24).toString('hex');
  const u = ok(await dbGlobal.from('usuarios').update({ token_acesso: token }).eq('id', req.params.id).select('nome, telefone, perfil').single());
  const cfg = await getConfig();
  const link = `${env.APP_URL}/entrar/${token}`;
  let enviado = false;
  if (u.telefone) {
    // O link vai só no botão; aparece escrito apenas se o botão falhar (plano B)
    enviado = await enviarBotoes(u.telefone,
      `Olá, ${u.nome.split(' ')[0]}! Este é o seu acesso ao app ${u.perfil === 'zelador' ? 'da manutenção' : 'do condomínio'} do ${cfg.nome_predio}.\n\nToque no botão abaixo para entrar. Depois, no menu do navegador, escolha "Adicionar à tela inicial" para ter o ícone no celular. Não encaminhe esta mensagem para ninguém.`,
      [`🔑 Entrar no app|${link}`], { rodape: u.perfil === 'zelador' ? 'App da manutenção' : cfg.nome_predio, planoB: `👉 ${link}`, rotulo: u.perfil === 'zelador' ? 'zelador' : '' });
  }
  avisar(req, enviado ? `Link enviado para o WhatsApp de ${u.nome}. Links antigos deixaram de funcionar.` : `Link de ${u.nome} (cadastre o WhatsApp para enviar automaticamente): ${link}`, enviado ? 'ok' : 'erro');
  res.redirect('/equipe');
}));

router.post('/equipe/:id/excluir', admin, a(async (req, res) => {
  if (req.params.id === req.session.usuario.id) { avisar(req, 'Você não pode excluir o seu próprio acesso.', 'erro'); return res.redirect('/equipe'); }
  if (!(await daEquipe(req.params.id))) return res.redirect('/equipe');
  const bloqueio = await bloqueioNaEquipe(req, req.params.id, null, false);
  if (bloqueio) { avisar(req, bloqueio, 'erro'); return res.redirect('/equipe'); }
  ok(await dbGlobal.from('usuario_condominios').delete().eq('usuario_id', req.params.id).eq('condominio_id', condominioAtual()));
  const resta = ok(await dbGlobal.from('usuario_condominios').select('condominio_id').eq('usuario_id', req.params.id).limit(1));
  const u = resta.length
    ? ok(await dbGlobal.from('usuarios').select('nome').eq('id', req.params.id).single())
    : ok(await dbGlobal.from('usuarios').delete().eq('id', req.params.id).eq('dono', false).select('nome').maybeSingle()) || { nome: 'a pessoa' };
  avisar(req, resta.length ? `${u.nome} não faz mais parte da equipe deste condomínio (continua nos outros que atende).` : `Acesso de ${u.nome} excluído.`);
  res.redirect('/equipe');
}));

router.post('/equipe', admin, a(async (req, res) => {
  const { id, nome, perfil, telefone } = req.body;
  let { email, senha } = req.body;
  // O zelador pode entrar só pelo link: e-mail e senha viram opcionais para ele
  if (!id && perfil === 'zelador') {
    if (!email) email = `zelador.${crypto.randomBytes(4).toString('hex')}@sem-email.local`;
    if (!senha) senha = crypto.randomBytes(12).toString('hex');
  }
  const dados = { nome, email: String(email || '').trim().toLowerCase(), perfil, telefone: normalizarTelefone(telefone) || null };
  let jaExistia = false;
  if (id) {
    if (!(await daEquipe(id))) return res.redirect('/equipe');
    const [atual] = ok(await dbGlobal.from('usuarios').select('email').eq('id', id).limit(1));
    const bloqueio = await bloqueioNaEquipe(req, id, perfil, Boolean(senha) || (atual && atual.email !== dados.email));
    if (bloqueio) { avisar(req, bloqueio, 'erro'); return res.redirect('/equipe'); }
    dados.ativo = req.body.ativo === 'on';
    if (senha) dados.senha_hash = await bcrypt.hash(senha, 10);
    if (id === req.session.usuario.id && (!dados.ativo || !['admin', 'sindico'].includes(perfil))) { avisar(req, 'Você não pode tirar o seu próprio acesso de administrador.', 'erro'); return res.redirect('/equipe'); }
    ok(await dbGlobal.from('usuarios').update(dados).eq('id', id));
    await salvarTurno(id, perfil, req.body);
  } else {
    const bloqueio = await bloqueioNaEquipe(req, null, perfil, false);
    if (bloqueio) { avisar(req, bloqueio, 'erro'); return res.redirect('/equipe'); }
    // E-mail que já tem acesso (ex.: síndico profissional de outro prédio): só liga ao condomínio da vez
    const [existe] = ok(await dbGlobal.from('usuarios').select('id, nome, dono').eq('email', dados.email).limit(1));
    if (existe?.dono) { avisar(req, 'Este e-mail é do super admin, que já vê todos os condomínios sem fazer parte de equipe.', 'erro'); return res.redirect('/equipe'); }
    let novoId = existe?.id;
    if (existe) jaExistia = true;
    else {
      if (!dados.email || !dados.email.includes('@')) { avisar(req, 'Informe o e-mail: este perfil entra com e-mail e senha.', 'erro'); return res.redirect('/equipe'); }
      if (!senha || senha.length < 8) { avisar(req, 'A senha precisa de pelo menos 8 caracteres.', 'erro'); return res.redirect('/equipe'); }
      const r = await dbGlobal.from('usuarios').insert({ ...dados, senha_hash: await bcrypt.hash(senha, 10), condominio_atual: condominioAtual() }).select('id').single();
      if (r.error) { avisar(req, r.error.message, 'erro'); return res.redirect('/equipe'); }
      novoId = r.data.id;
    }
    ok(await dbGlobal.from('usuario_condominios').upsert({ usuario_id: novoId, condominio_id: condominioAtual() }, { onConflict: 'usuario_id,condominio_id' }));
    await salvarTurno(novoId, perfil, req.body);
  }
  // O síndico cadastrado com WhatsApp passa a receber os alertas do síndico
  avisar(req, jaExistia
    ? `Este e-mail já tinha acesso: a pessoa passou a fazer parte da equipe deste condomínio também (com a mesma senha).`
    : perfil === 'sindico' && dados.telefone ? 'Acesso salvo. Este número passa a receber os alertas do síndico e pode usar o assistente no WhatsApp.' : 'Acesso salvo.');
  res.redirect('/equipe');
}));

// ---------- Configurações do prédio ----------
router.get('/configuracoes', admin, a(async (req, res) => {
  // Quem recebe os alertas: a equipe cadastrada, por perfil
  const equipe = await equipeDoCondominio();
  const papel = (p) => equipe.filter((x) => x.ativo && x.perfil === p);
  const sindicos = papel('sindico').length ? papel('sindico') : papel('admin');
  res.render('configuracoes', { titulo: 'Configurações', emailLigado: require('../arquivo').emailLigado(), c: await getConfig(), alertas: { sindico: sindicos, zelador: papel('zelador'), portaria: papel('portaria') } });
}));

router.post('/configuracoes', admin, a(async (req, res) => {
  const campos = ['grupo_convite', 'nome_predio', 'nome_assistente', 'horario_administracao', 'instrucoes_extras', 'horario_obras', 'horario_mudancas', 'horario_silencio',
    'regra_lixo', 'regra_encomendas', 'regra_reservas', 'regra_lazer', 'regra_outros', 'adm_nome', 'adm_contato', 'adm_telefone', 'adm_whatsapp', 'adm_email', 'adm_portal', 'adm_horario', 'adm_observacoes'];
  const v = {};
  for (const c of campos) v[c] = c.startsWith('telefone_') ? normalizarTelefone(req.body[c]) : (req.body[c] || '').trim();
  v.grupo_chamar_privado = req.body.grupo_chamar_privado === 'on' ? '1' : '0';
  v.autocadastro = req.body.autocadastro === 'on' ? '1' : '0';
  v.manutencao_envio = req.body.manutencao_envio === 'horario' ? 'horario' : 'todos';
  v.encomenda_prazo_dias = String(Math.min(30, Math.max(1, parseInt(req.body.encomenda_prazo_dias, 10) || 7)));
  v.fora_assunto_limite = String(Math.min(10, Math.max(0, parseInt(req.body.fora_assunto_limite, 10) || 0)));
  v.fora_assunto_horas = String(Math.min(168, Math.max(1, parseInt(req.body.fora_assunto_horas, 10) || 12)));
  v.autocadastro_reclamacao_conferido = req.body.autocadastro_reclamacao_conferido === 'on' ? '1' : '0';
  v.unidades_validas = String(req.body.unidades_validas || '').replace(/\s*\n\s*/g, ', ').trim();
  v.avisar_autor_reclamacao = req.body.avisar_autor_reclamacao === 'on' ? '1' : '0';
  v.sindico_reclamacoes = ['todas', 'reincidencia', 'nenhuma'].includes(req.body.sindico_reclamacoes) ? req.body.sindico_reclamacoes : 'todas';
  v.sindico_reincidencia_minima = String(Math.min(5, Math.max(2, Number(req.body.sindico_reincidencia_minima) || 3)));
  // Relatório de fotos por e-mail
  const arq = require('../arquivo');
  const emails = arq.emailsDe(req.body.fotos_email);
  const emailRuim = emails.length > 3 || emails.some((e) => !arq.emailValido(e));
  if (!emailRuim) {
    v.fotos_email = emails.join(', ');
    // Endereço novo: o primeiro envio automático é no próximo dia 1º (antes disso, só pelo botão)
    if (emails.length && !(await getConfig()).fotos_email) v.fotos_email_mes = agoraBR().dataISO.slice(0, 7);
  }
  await setConfig(v);
  if (emailRuim) { avisar(req, 'As configurações foram salvas, menos o e-mail do relatório de fotos: confira o endereço (até 3, separados por vírgula).', 'erro'); return res.redirect('/configuracoes#fotos'); }
  if (req.body.enviar_fotos) {
    // Com muitas fotos demora: depois de 25 segundos a tela volta e o envio continua
    const envio = arq.enviarRelatorio().then(async (r) => { await setConfig({ fotos_erro: '' }); return r; });
    try {
      const r = await Promise.race([envio, new Promise((s) => { setTimeout(() => s(null), 25000); })]);
      avisar(req, !r ? 'O relatório está sendo enviado. Confira o e-mail em alguns minutos.' : !r.emails ? 'Não há foto nova de registro encerrado para enviar.'
        : `Relatório enviado para ${emails.join(', ')}: ${r.registros} registro(s) em ${r.emails} e-mail(s).${r.falta ? ' Ainda há mais: toque de novo para enviar o restante.' : ''}`);
    } catch (e) {
      if (!e.recusa) { console.error('[fotos] e-mail', e.message); await setConfig({ fotos_erro: agoraBR().dataISO }); }
      avisar(req, e.recusa ? e.message : 'O e-mail não saiu. Confira o endereço e tente de novo. Nenhuma foto foi apagada.', 'erro');
    }
    envio.catch((e) => console.error('[fotos] e-mail', e.message));
    return res.redirect('/configuracoes#fotos');
  }
  avisar(req, 'Configurações salvas.');
  res.redirect('/configuracoes');
}));

module.exports = router;
