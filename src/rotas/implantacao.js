// Implantação de um condomínio: a ficha (link sem senha) e a lista "Pronto para ativar" no painel
const router = require('express').Router();
const { db, getConfig, setConfig } = require('../db');
const { noCondominio } = require('../contexto');
const { env } = require('../config');
const imp = require('../implantacao');
const { a, exigir, avisar } = require('./comum');

// ---------- Painel ----------
router.get('/implantacao', exigir('admin'), a(async (req, res) => {
  const t = await imp.token();
  const cfg = await getConfig();
  const [feitas, lista] = await Promise.all([imp.partesFeitas(), imp.checklist()]);
  res.render('implantacao', {
    titulo: 'Implantação', link: t ? `${env.APP_URL}/ficha/${t}` : '', feitas, partes: imp.PARTES, lista,
    anexos: await imp.anexos(), tiposAnexo: imp.TIPOS_ANEXO, listaMoradores: cfg.ficha_moradores_lista || '',
    concluida: cfg.ficha_concluida_em || '', atualizada: cfg.ficha_atualizada_em || '', finalizada: cfg.implantacao_finalizada_em || '',
  });
}));

router.post('/implantacao/equipe', exigir('admin'), a(async (req, res) => {
  const criados = await imp.criarEquipeDaFicha();
  avisar(req, criados.length
    ? `Acessos criados: ${criados.join(', ')}. Em Equipe e acessos, defina a senha de quem entra com e-mail (síndico, administração e portaria) e envie o link para a manutenção.`
    : 'A equipe da ficha já estava cadastrada.');
  res.redirect('/implantacao');
}));

// Arquivos e lista de moradores enviados pela ficha (só para quem administra)
router.get('/implantacao/anexo/:id', exigir('admin'), a(async (req, res) => {
  const x = (await imp.anexos()).find((f) => f.id === req.params.id);
  if (!x) return res.status(404).send('Arquivo não encontrado');
  const { buffer, mime } = await require('../fotos').lerFoto(x.id);
  res.set('Content-Type', mime || 'application/octet-stream');
  res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(x.nome)}`);
  res.send(buffer);
}));
router.get('/implantacao/moradores.txt', exigir('admin'), a(async (req, res) => {
  res.set('Content-Type', 'text/plain; charset=utf-8');
  res.set('Content-Disposition', 'attachment; filename="moradores-da-ficha.txt"');
  res.send((await getConfig()).ficha_moradores_lista || '');
}));

// Finaliza a implantação: apaga o link da ficha de vez (não cria outro)
router.post('/implantacao/finalizar', exigir('admin'), a(async (req, res) => {
  await setConfig({ ficha_token: '', implantacao_finalizada_em: new Date().toISOString() });
  avisar(req, 'Implantação finalizada. O link da ficha foi apagado e não funciona mais.');
  res.redirect('/implantacao');
}));

router.post('/implantacao/novo-link', exigir('admin'), a(async (req, res) => {
  await setConfig({ ficha_token: '', implantacao_finalizada_em: '' });
  await imp.token();
  avisar(req, 'Novo link da ficha criado. O link antigo deixou de funcionar.');
  res.redirect('/implantacao');
}));

// ---------- Importação do documento em .md (enviado em partes), usada pela ficha e pela página Documentos ----------
const importacao = require('../importacao');
function rotasDeImportacao(base, protecao, envolver) {
  const h = (fn) => a(async (req, res) => envolver(req, res, () => fn(req, res)));
  router.post(`${base}/importacao`, protecao, h(async (req, res) => {
    const r = await importacao.criar(req.body.nome, req.body.paginas);
    res.json({ id: r.id, paginas: r.paginas });
  }));
  router.post(`${base}/importacao/:id/pagina`, protecao, h(async (req, res) => {
    try { res.json(await importacao.salvarPagina(Number(req.params.id), req.body.pagina, req.body)); } catch (e) { res.status(400).json({ erro: e.message }); }
  }));
  router.post(`${base}/importacao/:id/concluir`, protecao, h(async (req, res) => {
    // Roda em segundo plano (a leitura do documento inteiro leva até 1 minuto); a página acompanha pelo status
    importacao.concluir(Number(req.params.id)).catch(() => {});
    res.json({ ok: true });
  }));
  router.get(`${base}/importacao/:id`, protecao, h(async (req, res) => {
    const s = await importacao.situacao(Number(req.params.id));
    if (!s) return res.status(404).json({ erro: 'Importação não encontrada.' });
    res.json(s);
  }));
}
const livre = (req, res, next) => next();
rotasDeImportacao('/ficha/:token', livre, (req, res, fn) => comFicha(req, res, fn));
rotasDeImportacao('/documentos', exigir('admin'), (req, res, fn) => fn());

// ---------- Ficha (link sem senha) ----------
async function comFicha(req, res, fn) {
  const id = await imp.condominioDoToken(req.params.token);
  if (!id) return res.status(404).render('erro', { titulo: 'Link inválido', mensagem: 'Este link da ficha de implantação não existe mais. Peça um novo a quem enviou.' });
  return noCondominio(id, () => fn());
}

router.get('/ficha/:token', a(async (req, res) => comFicha(req, res, async () => {
  const cfg = await getConfig();
  const [feitas, manut, espacos] = await Promise.all([
    imp.partesFeitas(),
    Promise.resolve(imp.json(cfg.ficha_manutencoes, [])),
    db.from('espacos').select('nome, itens').eq('ativo', true).then((r) => (r.error ? [] : r.data)),
  ]);
  let numero = '';
  try { numero = await require('../orkesio').numeroDaInstancia(); } catch { /* sem conexão */ }
  res.render('ficha', {
    titulo: 'Ficha de implantação', token: req.params.token, cfg, feitas, partes: imp.PARTES, aberta: req.query.parte || '',
    equipe: imp.json(cfg.ficha_equipe, []), manut, areas: imp.json(cfg.ficha_areas, []), anexos: await imp.anexos(), sugeridas: imp.MANUTENCOES_SUGERIDAS, espacos, numero, salvo: req.query.salvo || '',
    sug: await importacao.sugestoesDaFicha(), PADRAO: require('../db').PADRAO,
  });
})));

// Arquivo enviado pela ficha (PDF, planilha, foto): vem em base64 pelo navegador
router.post('/ficha/:token/anexo', a(async (req, res) => comFicha(req, res, async () => {
  try { await imp.salvarAnexo(req.body || {}); res.json({ ok: true }); } catch (e) { res.status(400).json({ erro: e.message }); }
})));

router.post('/ficha/:token/concluir', a(async (req, res) => comFicha(req, res, async () => {
  await setConfig({ ficha_concluida_em: new Date().toISOString() });
  res.redirect(`/ficha/${req.params.token}?salvo=concluida`);
})));

router.post('/ficha/:token/:parte', a(async (req, res) => comFicha(req, res, async () => {
  const parte = imp.PARTES.find((p) => p.id === req.params.parte);
  if (!parte) return res.redirect(`/ficha/${req.params.token}`);
  await imp.salvarParte(parte.id, req.body);
  const proxima = imp.PARTES[imp.PARTES.indexOf(parte) + 1];
  res.redirect(`/ficha/${req.params.token}?salvo=${parte.id}${proxima ? `&parte=${proxima.id}` : ''}#${proxima ? proxima.id : 'fim'}`);
})));

module.exports = router;
