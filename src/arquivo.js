// Prazo das fotos e dos vídeos: ficam 30 dias depois do encerramento do chamado, da reserva ou da encomenda.
// Ao completar o prazo, um PDF com as fotos vai para o e-mail da administração. Só é apagado o que já saiu por
// e-mail. Para não apagar nada, FOTOS_EXCLUIR=0 na hospedagem.
const PDFDocument = require('pdfkit');
const nodemailer = require('nodemailer');
const { db, ok, getConfig, setConfig } = require('./db');
const { condominioAtual } = require('./contexto');
const { env } = require('./config');
const { lerFoto, apagarArquivo } = require('./fotos');
const { agoraBR, dataHora, rotuloUnidade } = require('./util');

const DIAS = 30;
const LIMITE_EMAIL = 12 * 1024 * 1024; // fotos por e-mail; o que passar vai em outro
const EMAILS_POR_VEZ = 8;
const EXTRA = /^\[midia:(foto|video):([\w-]+)\]\s*/;
const STATUS = {
  aberto: 'Aberto', em_andamento: 'Em andamento', resolvido: 'Resolvido', cancelado: 'Cancelado',
  agendada: 'Agendada', em_uso: 'Em uso', concluida: 'Concluída', cancelada: 'Cancelada',
  aguardando: 'Aguardando retirada', retirada: 'Retirada', devolvida: 'Devolvida',
};

const recusar = (mensagem) => Object.assign(new Error(mensagem), { recusa: true }); // erro que pode aparecer na tela
const listaDe = (v) => { try { const l = JSON.parse(v || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
const venceu = (r, agora = Date.now()) => Boolean(r.fim) && agora - new Date(r.fim).getTime() > DIAS * 86400000;
const guardados = (cfg) => new Set(listaDe(cfg.fotos_guardadas));
const emailsDe = (texto) => [...new Set(String(texto || '').split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
const emailValido = (e) => e.length <= 200 && /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(e);
const emailLigado = () => Boolean(env.SMTP_USER && env.SMTP_PASS);

// ---------- Leitura: cada registro com os textos e as mídias ----------
// { chave, titulo, linhas, midias: [{ id, tipo, rotulo }], fim } (fim = quando encerrou; null = ainda aberto)
function doChamado(c, historico) {
  const midias = [];
  if (c.foto) midias.push({ id: c.foto, tipo: 'foto', rotulo: 'Foto do problema' });
  if (c.video) midias.push({ id: c.video, tipo: 'video', rotulo: 'Vídeo do problema' });
  for (const h of historico) {
    const m = EXTRA.exec(h.acao);
    if (m) midias.push({ id: m[2], tipo: m[1], rotulo: `Enviado em ${dataHora(h.criado_em)}` });
  }
  if (c.foto_conclusao) midias.push({ id: c.foto_conclusao, tipo: 'foto', rotulo: 'Serviço pronto' });
  return {
    chave: `chamado:${c.id}`, titulo: `Chamado nº ${c.id}: ${c.titulo}`, midias,
    fim: c.status === 'resolvido' ? c.resolvido_em || c.atualizado_em : c.status === 'cancelado' ? c.atualizado_em : null,
    linhas: [
      ['Situação', STATUS[c.status]], ['Aberto em', dataHora(c.criado_em)], ['Resolvido em', c.status === 'resolvido' && dataHora(c.resolvido_em)],
      ['Local', c.local], ['Aberto por', c.morador ? `${c.morador.nome} (${rotuloUnidade(c.morador.unidade)})` : c.aberto_por],
      ['Descrição', c.descricao], ['Observação da equipe', c.observacao_equipe], ['Nota do morador', c.avaliacao && `${c.avaliacao} de 5`],
    ],
    historico: historico.map((h) => `${dataHora(h.criado_em)}  ${h.acao.replace(EXTRA, '')}${h.usuario_nome ? ` (${h.usuario_nome})` : ''}`),
  };
}

function daReserva(r) {
  const midias = []; const historico = [];
  for (const [etapa, nome] of [['entrada', 'Check-in'], ['saida', 'Check-out']]) {
    for (const x of r[etapa] || []) {
      historico.push(`${nome}: ${x.texto} - ${x.ok ? 'OK' : 'Problema'}${x.obs ? ` (${x.obs})` : ''}`);
      if (x.foto) midias.push({ id: x.foto, tipo: 'foto', rotulo: `${nome}: ${x.texto}` });
    }
  }
  const acabou = r.status === 'cancelada' || r.status === 'concluida' || new Date(r.fim).getTime() < Date.now();
  return {
    chave: `reserva:${r.id}`, titulo: `Reserva nº ${r.id}: ${r.espaco?.nome || 'Espaço'}`, midias, historico,
    fim: acabou ? r.saida_em || r.fim : null,
    linhas: [
      ['Situação', STATUS[r.status]], ['Início', dataHora(r.inicio)], ['Fim', dataHora(r.fim)],
      ['Morador', r.morador && `${r.morador.nome} (${rotuloUnidade(r.morador.unidade)})`],
      ['Check-in feito em', r.entrada_em && dataHora(r.entrada_em)], ['Check-out feito em', r.saida_em && dataHora(r.saida_em)],
      ['Piorou durante a reserva', r.problemas], ['Observação', r.observacao],
    ],
  };
}

const daEncomenda = (e) => ({
  chave: `encomenda:${e.id}`, titulo: `Encomenda nº ${e.id}`, historico: [],
  midias: e.foto ? [{ id: e.foto, tipo: 'foto', rotulo: 'Foto da encomenda' }] : [],
  fim: e.status === 'aguardando' ? null : e.retirada_em || e.recebida_em,
  linhas: [
    ['Situação', STATUS[e.status]], ['Apartamento', e.unidade && rotuloUnidade(e.unidade)], ['Observação', e.observacao],
    ['Chegou em', dataHora(e.recebida_em)], ['Recebida por', e.recebida_por],
    [e.status === 'devolvida' ? 'Devolvida em' : 'Retirada em', e.retirada_em && dataHora(e.retirada_em)], ['Baixa feita por', e.retirada_por],
  ],
});

const SELECTS = {
  chamado: ['chamados', '*, morador:moradores(nome, unidade:unidades(bloco, numero))'],
  reserva: ['reservas', '*, espaco:espacos(nome), morador:moradores(nome, unidade:unidades(bloco, numero))'],
  encomenda: ['encomendas', '*, unidade:unidades(bloco, numero)'],
};

async function historicoDe(ids) {
  const porChamado = new Map(ids.map((id) => [String(id), []]));
  for (let i = 0; i < ids.length; i += 10) {
    const lote = ids.slice(i, i + 10);
    for (let depois = 0; ;) {
      const l = ok(await db.from('chamado_historico').select('*').in('chamado_id', lote).gt('id', depois).order('id').limit(500));
      for (const h of l) porChamado.get(String(h.chamado_id)).push(h);
      if (l.length < 500) break;
      depois = l[l.length - 1].id;
    }
  }
  return porChamado;
}

async function montarRegistros(tipo, linhas) {
  if (tipo === 'reserva') return linhas.map(daReserva);
  if (tipo === 'encomenda') return linhas.map(daEncomenda);
  const h = await historicoDe(linhas.map((c) => c.id));
  return linhas.map((c) => doChamado(c, h.get(String(c.id))));
}

async function carregar(tipo, id) {
  const [tabela, campos] = SELECTS[tipo];
  const linha = ok(await db.from(tabela).select(campos).eq('id', id).maybeSingle());
  return linha ? (await montarRegistros(tipo, [linha]))[0] : null;
}

// Todos os registros com foto ou vídeo deste condomínio
async function comMidia() {
  const saida = [];
  for (const tipo of Object.keys(SELECTS)) {
    const [tabela, campos] = SELECTS[tipo];
    for (let depois = 0; ;) {
      const l = ok(await db.from(tabela).select(campos).gt('id', depois).order('id').limit(200));
      saida.push(...(await montarRegistros(tipo, l)).filter((r) => r.midias.length));
      if (l.length < 200) break;
      depois = l[l.length - 1].id;
    }
  }
  return saida;
}

// ---------- PDF ----------
// As letras do PDF não têm emoji: sai o que não dá para escrever
const limpo = (t) => String(t ?? '').replace(/[\u2013\u2014]/g, '-').replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'")
  .replace(/[^\n\x20-\x7e\u00a0-\u00ff•…€]/g, '').replace(/ {2,}/g, ' ').trim();

// registros: midias com { buffer, mime } ou { falta: true }. Devolve { pdf, foraDoPdf: ids que não couberam no formato }
function gerarPdf(registros, { predio, titulo }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, bufferPages: true, info: { Title: limpo(titulo), Author: limpo(predio) } });
    const partes = []; const foraDoPdf = new Set();
    doc.on('data', (d) => partes.push(d)); doc.on('error', reject);
    doc.on('end', () => resolve({ pdf: Buffer.concat(partes), foraDoPdf }));
    const largura = doc.page.width - 96; const base = () => doc.page.height - 64;
    registros.forEach((r, i) => {
      if (i) doc.addPage();
      doc.font('Helvetica').fontSize(10).fillColor('#5b6b73').text(limpo(predio));
      doc.moveDown(0.3).font('Helvetica-Bold').fontSize(17).fillColor('#0c1b1f').text(limpo(r.titulo));
      doc.moveDown(0.6).fontSize(10.5);
      for (const [nome, valor] of r.linhas) {
        if (!valor) continue;
        doc.font('Helvetica-Bold').fillColor('#0c1b1f').text(`${nome}: `, { continued: true }).font('Helvetica').text(limpo(valor));
        doc.moveDown(0.15);
      }
      if (r.historico.length) {
        doc.moveDown(0.6).font('Helvetica-Bold').fontSize(12).text('Histórico').moveDown(0.2).font('Helvetica').fontSize(9.5);
        for (const h of r.historico) doc.text(limpo(h)).moveDown(0.1);
      }
      if (r.midias.length) {
        if (doc.y > base() - 300) doc.addPage();
        doc.moveDown(0.8).font('Helvetica-Bold').fontSize(12).text('Fotos', 48);
        doc.moveDown(0.4);
        // Duas por linha
        const l = (largura - 16) / 2; const alt = 230; let y = doc.y; let col = 0;
        for (const m of r.midias) {
          if (col === 0 && y + alt + 34 > base()) { doc.addPage(); y = 48; }
          const x = 48 + col * (l + 16);
          let aviso = m.falta ? 'Arquivo não encontrado.' : m.tipo === 'video' ? 'Vídeo: não cabe no PDF. Abra no painel para ver ou baixar.' : '';
          if (!aviso) {
            try { doc.image(m.buffer, x, y, { fit: [l, alt], align: 'center', valign: 'center' }); } catch { foraDoPdf.add(m.id); aviso = 'Esta foto não cabe no formato do PDF. Abra no painel para ver.'; }
          }
          if (aviso) doc.rect(x, y, l, alt).strokeColor('#c9d2d6').stroke().font('Helvetica').fontSize(10).fillColor('#5b6b73').text(aviso, x + 16, y + alt / 2 - 14, { width: l - 32, align: 'center' });
          doc.font('Helvetica').fontSize(9).fillColor('#0c1b1f').text(limpo(m.rotulo).slice(0, 90), x, y + alt + 5, { width: l, height: 24, ellipsis: true });
          col = 1 - col;
          if (col === 0) y += alt + 40;
        }
      }
    });
    const total = doc.bufferedPageRange().count;
    for (let p = 0; p < total; p++) {
      doc.switchToPage(p); doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(8.5).fillColor('#5b6b73').text(`Gerado em ${dataHora(new Date().toISOString())} - página ${p + 1} de ${total}`, 48, doc.page.height - 36, { width: largura, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}

// Lê os arquivos. Só "não encontrado" conta como falta; outro erro para tudo, para não dar como enviado o que não foi lido.
async function comArquivos(midias) {
  const saida = [];
  for (const m of midias) {
    if (m.tipo === 'video') { saida.push(m); continue; }
    try { saida.push({ ...m, ...(await lerFoto(m.id)) }); } catch (e) {
      if (!/não encontrado/i.test(e.message)) throw e;
      saida.push({ ...m, falta: true });
    }
  }
  return saida;
}

async function pdfDe(tipo, id) {
  const r = await carregar(tipo, id);
  if (!r) return null;
  const cfg = await getConfig();
  return (await gerarPdf([{ ...r, midias: await comArquivos(r.midias) }], { predio: cfg.nome_predio, titulo: r.titulo })).pdf;
}

// ---------- E-mail ----------
let transporte = null;
const _teste = { transporte: null };
function correio() {
  if (_teste.transporte) return _teste.transporte;
  transporte ||= nodemailer.createTransport({
    host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_PORT === 465, requireTLS: env.SMTP_PORT !== 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 120000, disableFileAccess: true, disableUrlAccess: true,
  });
  return transporte;
}

async function enviarLote(lote, cfg, para, vencidos) {
  const [ano, mes, dia] = agoraBR().dataISO.split('-');
  const { pdf, foraDoPdf } = await gerarPdf(lote, { predio: cfg.nome_predio, titulo: `Relatório de fotos - ${cfg.nome_predio}` });
  const todas = lote.flatMap((r) => r.midias);
  const videos = lote.filter((r) => r.midias.some((m) => m.tipo === 'video')).map((r) => r.titulo);
  const texto = [
    vencidos ? `Olá! Passaram ${DIAS} dias do encerramento destes registros do ${cfg.nome_predio}. Segue o relatório com as fotos.`
      : `Olá! Segue o relatório com as fotos dos chamados, das reservas e das encomendas já encerrados do ${cfg.nome_predio}.`,
    `Guarde este arquivo. No sistema, as fotos e os vídeos ficam por ${DIAS} dias depois do encerramento e são apagados depois deste e-mail.`,
    `Neste arquivo: ${lote.length === 1 ? '1 registro' : `${lote.length} registros`}.`,
    videos.length && `Estes registros têm vídeo, que não cabe no PDF. Se quiser guardar, baixe pelo painel:\n${videos.map((v) => `- ${v}`).join('\n')}`,
    'Se precisar que uma foto continue no sistema (dano, briga ou seguro), abra o registro no painel e toque em "Guardar fotos".',
    env.APP_URL && `Painel: ${env.APP_URL}`,
    'O arquivo tem dados de moradores. Não encaminhe para quem não cuida do condomínio.',
  ].filter(Boolean).join('\n\n');
  const r = await correio().sendMail({
    from: { name: cfg.nome_predio, address: env.SMTP_USER }, to: para, subject: `Relatório de fotos: ${cfg.nome_predio} (${dia}/${mes}/${ano})`, text: texto,
    attachments: [
      { filename: `fotos-${ano}-${mes}-${dia}.pdf`, content: pdf, contentType: 'application/pdf' },
      ...todas.filter((m) => foraDoPdf.has(m.id)).map((m, i) => ({ filename: `foto-${i + 1}.${(m.mime.split('/')[1] || 'img').replace(/\W/g, '')}`, content: m.buffer, contentType: m.mime })),
    ],
  });
  if (!r.accepted?.length || r.rejected?.length) throw new Error('O servidor de e-mail recusou um destinatário');
  // Marca o que saiu (lê de novo: outra gravação pode ter acontecido durante o envio)
  const enviadas = new Set(listaDe((await getConfig()).fotos_enviadas));
  for (const m of todas) enviadas.add(m.id);
  await setConfig({ fotos_enviadas: JSON.stringify([...enviadas]) });
}

const enviando = new Set();
// Manda por e-mail o que encerrou e ainda não foi enviado (vencidos: só o que completou o prazo e não está guardado). Devolve { emails, registros, falta }
async function enviarRelatorio({ vencidos = false } = {}) {
  const id = condominioAtual();
  if (!emailLigado() && !_teste.transporte) throw recusar('O envio de e-mail ainda não foi ligado na hospedagem.');
  const cfg = await getConfig();
  const para = emailsDe(cfg.fotos_email).filter(emailValido);
  if (!para.length) throw recusar('Informe o e-mail que recebe o relatório e salve.');
  if (enviando.has(id)) throw recusar('O relatório já está sendo enviado. Aguarde alguns minutos.');
  enviando.add(id);
  try {
    const enviadas = new Set(listaDe(cfg.fotos_enviadas)); const guardar = guardados(cfg);
    const pendentes = (await comMidia()).filter((r) => (vencidos ? venceu(r) && !guardar.has(r.chave) : r.fim)).map((r) => ({ ...r, midias: r.midias.filter((m) => !enviadas.has(m.id)) })).filter((r) => r.midias.length);
    let emails = 0; let lote = []; let tamanho = 0; const feitos = new Set();
    const despachar = async () => { if (!lote.length) return; await enviarLote(lote, cfg, para, vencidos); emails++; for (const r of lote) feitos.add(r.chave); lote = []; tamanho = 0; };
    for (const r of pendentes) {
      let parte = null;
      for (const m of r.midias) {
        const [pronta] = await comArquivos([m]);
        if (pronta.falta) continue; // não achou o arquivo: não conta como enviado, então nunca é apagado
        const peso = pronta.buffer?.length || 0;
        if (tamanho && tamanho + peso > LIMITE_EMAIL) {
          await despachar(); parte = null;
          if (emails >= EMAILS_POR_VEZ) return { emails, registros: feitos.size, falta: true };
        }
        if (!parte) { parte = { ...r, midias: [] }; lote.push(parte); }
        parte.midias.push(pronta); tamanho += peso;
      }
      // Muitos registros com fotos pequenas: o PDF não fica com centenas de páginas
      if (lote.length >= 100) { await despachar(); if (emails >= EMAILS_POR_VEZ) return { emails, registros: feitos.size, falta: true }; }
    }
    await despachar();
    return { emails, registros: feitos.size, falta: false };
  } finally { enviando.delete(id); }
}

// ---------- Exclusão ----------
// Só apaga: encerrado há mais de 30 dias, não guardado, já enviado por e-mail e sem uso em outro registro
function paraApagar(registros, cfg, agora = Date.now()) {
  const guardar = guardados(cfg); const enviadas = new Set(listaDe(cfg.fotos_enviadas));
  const vencido = (r) => venceu(r, agora) && !guardar.has(r.chave);
  const emUso = new Set(registros.filter((r) => !vencido(r)).flatMap((r) => r.midias.map((m) => m.id)));
  return registros.filter(vencido).map((r) => ({ ...r, midias: r.midias.filter((m) => enviadas.has(m.id) && !emUso.has(m.id)) })).filter((r) => r.midias.length);
}

async function apagarDoRegistro(r) {
  const [tipo, id] = r.chave.split(':'); const ids = new Set(r.midias.map((m) => m.id));
  // O arquivo sai primeiro: se algo falhar no meio, a próxima vez termina o serviço
  for (const x of ids) await apagarArquivo(x);
  if (tipo === 'encomenda') { ok(await db.from('encomendas').update({ foto: null }).eq('id', id)); return; }
  if (tipo === 'reserva') {
    const l = ok(await db.from('reservas').select('entrada, saida').eq('id', id).single()); const patch = {};
    for (const e of ['entrada', 'saida']) if (l[e]) patch[e] = l[e].map((x) => (ids.has(x.foto) ? { ...x, foto: null, foto_apagada: true } : x));
    ok(await db.from('reservas').update(patch).eq('id', id)); return;
  }
  const c = ok(await db.from('chamados').select('foto, foto_conclusao, video').eq('id', id).single()); const patch = {};
  for (const campo of ['foto', 'foto_conclusao', 'video']) if (ids.has(c[campo])) patch[campo] = null;
  for (const h of (await historicoDe([id])).get(String(id))) {
    const m = EXTRA.exec(h.acao);
    if (m && ids.has(m[2])) ok(await db.from('chamado_historico').update({ acao: h.acao.replace(EXTRA, '') }).eq('id', h.id));
  }
  if (Object.keys(patch).length) ok(await db.from('chamados').update(patch).eq('id', id));
  ok(await db.from('chamado_historico').insert({ chamado_id: Number(id), acao: `Fotos e vídeos apagados: passaram ${DIAS} dias do encerramento (o relatório foi por e-mail)`, usuario_nome: 'Rotina automática' }));
}

async function apagarVencidas() {
  if (!env.FOTOS_EXCLUIR) return 0;
  const cfg = await getConfig();
  if (!listaDe(cfg.fotos_enviadas).length) return 0;
  const apagadas = new Set();
  for (const r of paraApagar(await comMidia(), cfg)) {
    // "Guardar" tocado agora há pouco também vale
    if (guardados(await getConfig()).has(r.chave)) continue;
    await apagarDoRegistro(r);
    for (const m of r.midias) apagadas.add(m.id);
  }
  if (apagadas.size) await setConfig({ fotos_enviadas: JSON.stringify(listaDe((await getConfig()).fotos_enviadas).filter((x) => !apagadas.has(x))) });
  return apagadas.size;
}

// ---------- Painel e rotina ----------
async function alternarGuardar(chave) {
  const g = guardados(await getConfig());
  const agora = !g.has(chave);
  if (agora) g.add(chave); else g.delete(chave);
  await setConfig({ fotos_guardadas: JSON.stringify([...g]) });
  return agora;
}

// Todo dia, das 9h às 20h: manda por e-mail o que completou o prazo e depois apaga (a menos que FOTOS_EXCLUIR seja 0).
// Se o e-mail falhar, nada do que faltou é apagado e a próxima volta tenta de novo.
async function rotina() {
  const { hora, dataISO } = agoraBR();
  if (hora < 9 || hora >= 20) return;
  const cfg = await getConfig();
  if (cfg.fotos_rotina_em === dataISO) return;
  // Durante uma troca de versão, duas cópias do sistema podem estar abertas: só uma faz o serviço
  if (Number(cfg.fotos_ocupado_ate || 0) > Date.now()) return;
  const temEmail = emailLigado() && emailsDe(cfg.fotos_email).length > 0;
  await setConfig({ fotos_ocupado_ate: String(Date.now() + 25 * 60000) });
  try {
    const r = temEmail ? await enviarRelatorio({ vencidos: true }) : { falta: false };
    await apagarVencidas();
    await setConfig({ ...(temEmail ? { fotos_erro: '' } : {}), ...(r.falta ? {} : { fotos_rotina_em: dataISO }) });
  } catch (e) {
    console.error('[fotos] e-mail', e.message);
    if (e.recusa) return;
    await setConfig({ fotos_erro: dataISO });
    if (cfg.fotos_falha_avisada !== dataISO.slice(0, 7)) {
      await setConfig({ fotos_falha_avisada: dataISO.slice(0, 7) });
      for (const tel of await require('./duvidas').telefonesDaAdministracao()) {
        await require('./servicos').enviar(tel, `⚠️ O e-mail com as fotos que completaram ${DIAS} dias não saiu. O que faltou enviar não será apagado, e o sistema vai tentar de novo. Confira o endereço em *Ajustes do prédio > Fotos e vídeos*.`, null, 'síndico');
      }
    }
  } finally { await setConfig({ fotos_ocupado_ate: '0' }); }
}

module.exports = { DIAS, emailsDe, emailValido, emailLigado, pdfDe, enviarRelatorio, paraApagar, apagarVencidas, alternarGuardar, rotina, _teste };
