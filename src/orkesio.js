// Cliente da Orkesio (WhatsApp Web), que substituiu a Uazapi. Referência: https://orkesio.com/docs/
// Mantém os mesmos nomes de funções da integração antiga, então o resto do sistema não muda.
// Toda chamada leva o token da inbox e o id da inbox (cabeçalhos "token" e "inboxid").
const { env } = require('./config');
const { telefoneDoJid, soDigitos } = require('./util');

// Id da inbox: o da variável ORKESIO_INBOX_ID ou, se faltar, o primeiro que o token abre (GET /access/me)
let inboxDescoberta = '';
async function idDaInbox() {
  if (env.ORKESIO_INBOX_ID) return env.ORKESIO_INBOX_ID;
  if (inboxDescoberta) return inboxDescoberta;
  const res = await fetch(env.ORKESIO_URL + '/access/me', { headers: { token: env.ORKESIO_TOKEN, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  const json = await res.json().catch(() => ({}));
  const inbox = (json.inboxes || [])[0];
  const id = inbox?.inbox_id || inbox?.id || '';
  if (!res.ok || !id) throw new Error(`Não achei a inbox da Orkesio com este token (${res.status}).`);
  inboxDescoberta = id;
  return id;
}

async function chamar(caminho, { method = 'GET', body } = {}) {
  if (!env.ORKESIO_URL || !env.ORKESIO_TOKEN) throw new Error('Orkesio não configurada (ORKESIO_URL e ORKESIO_TOKEN).');
  const res = await fetch(env.ORKESIO_URL + caminho, {
    method,
    headers: { token: env.ORKESIO_TOKEN, inboxid: await idDaInbox(), 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const texto = await res.text();
  let json;
  try { json = texto ? JSON.parse(texto) : {}; } catch { json = { raw: texto }; }
  if (!res.ok) {
    const e = new Error(json.message || json.error || `Orkesio respondeu ${res.status}`);
    e.status = res.status;
    e.codigo = json.error || '';
    e.resposta = json;
    throw e;
  }
  return json;
}

// ---------- Conexão ----------
const qrComoImagem = (qr) => (!qr || typeof qr !== 'string' ? null : qr.startsWith('data:') ? qr : `data:image/png;base64,${qr}`);

function resumirStatus(inbox) {
  const estado = inbox.status || 'disconnected'; // connected | connecting | disconnected | hibernated
  return {
    estado,
    conectado: estado === 'connected',
    qrcode: qrComoImagem(inbox.qr_code),
    paircode: inbox.pair_code || null,
    numero: soDigitos(inbox.phone || ''),
    perfil: inbox.profile_name || '',
    ultimoMotivo: inbox.last_disconnect_reason || inbox.reason || '',
  };
}

async function status() {
  const s = resumirStatus(await chamar('/inbox/status'));
  // O link "Quero me cadastrar" sempre usa o número lido no QR code: atualiza na hora a cada consulta
  cacheNumero = s.conectado && s.numero ? { valor: s.numero, em: Date.now() } : { valor: '', em: 0 };
  return s;
}

// Sem telefone gera QR; com telefone gera código de pareamento.
// O QR vale 60 s e se renova sozinho: a página consulta o status para mostrar o mais novo.
async function conectar(telefone) {
  const body = telefone ? { phone: soDigitos(telefone) } : {};
  try {
    const s = resumirStatus(await chamar('/inbox/connect', { method: 'POST', body }));
    if (s.qrcode || s.paircode || s.conectado) return s;
  } catch (e) {
    if (e.status !== 409) throw e; // conexão já em andamento: segue para o status
  }
  return status();
}

async function desconectar() {
  return chamar('/inbox/disconnect', { method: 'POST' });
}

// Cadastra o webhook do sistema. Se já existir um com o mesmo endereço, a Orkesio só atualiza.
// Os webhooks de outros sistemas na mesma inbox ficam intocados.
// "sent_by_api" tira as cópias do que o próprio sistema enviou.
async function configurarWebhook(url) {
  return chamar('/webhooks', {
    method: 'POST',
    body: { name: 'Assistente do condomínio', url, events: ['message.received', 'message.sent', 'inbox.status'], exclude: ['sent_by_api'], retries: 3 },
  });
}

// ---------- Grupos ----------
async function listarGrupos() {
  const grupos = [];
  let cursor = '';
  for (let pagina = 0; pagina < 20; pagina++) {
    const json = await chamar(`/groups?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const g of json.groups || []) grupos.push({ jid: g.id, nome: g.name || '(sem nome)' });
    if (!json.next_cursor) break;
    cursor = json.next_cursor;
  }
  return grupos;
}

// Link de convite do grupo. O WhatsApp só entrega para administradores: se o número do assistente
// não for admin do grupo, devolve { link: '', admin: false }.
async function linkDoGrupo(jid) {
  const g = await chamar(`/groups/${String(jid).replace(/[^0-9a-z@.\-]/gi, "")}?participants=false&include=invite_link`);
  return { link: typeof g.invite_link === 'string' ? g.invite_link : '', admin: g.is_admin === true };
}

// Telefones de quem está no grupo (guardado por 2 minutos)
const cacheParticipantes = new Map(); // jid -> { em, tels }
// Quais números têm WhatsApp (POST /numbers/check). Devolve { número enviado: número certo no WhatsApp ou '' }.
// O WhatsApp corrige o nono dígito no id devolvido. Em lotes pequenos: verificar listas grandes de uma vez arrisca o número.
async function verificarNumeros(numeros) {
  const lista = [...new Set(numeros.map(soDigitos).filter((n) => n.length >= 10))];
  const res = {};
  for (let i = 0; i < lista.length; i += 40) {
    if (i) await new Promise((r) => setTimeout(r, 3000));
    const json = await chamar('/numbers/check', { method: 'POST', body: { numbers: lista.slice(i, i + 40) } });
    for (const r of json.results || []) res[soDigitos(r.query)] = r.on_whatsapp ? (telefoneDoJid(r.id || '') || soDigitos(r.query)) : '';
  }
  return res;
}

async function participantesDoGrupo(grupoJid) {
  const c = cacheParticipantes.get(grupoJid);
  if (c && Date.now() - c.em < 2 * 60000) return c.tels;
  const json = await chamar(`/groups/${encodeURIComponent(grupoJid)}?participants=true`);
  const tels = new Set((json.participants || []).map((p) => soDigitos(p.phone || '') || telefoneDoJid(p.id || '')).filter(Boolean));
  cacheParticipantes.set(grupoJid, { em: Date.now(), tels });
  return tels;
}

// ---------- Envio ----------
// Mensagens enviadas há pouco: na conversa consigo mesmo, evita que o sistema leia a própria resposta
const enviadasRecentes = new Map(); // chave (id ou texto) -> hora
const chaveId = (id) => 'id:' + String(id).split(':').pop();
const chaveTexto = (t) => 'tx:' + String(t).replace(/\s+/g, ' ').trim();
function limparAntigas() {
  const agora = Date.now();
  for (const [k, t] of enviadasRecentes) if (agora - t > 10 * 60000) enviadasRecentes.delete(k);
}
function lembrarTexto(texto) { limparAntigas(); if (texto) enviadasRecentes.set(chaveTexto(texto), Date.now()); }
function lembrarEnvio(json, texto) {
  limparAntigas();
  const id = idEnviado(json);
  if (id) enviadasRecentes.set(chaveId(id), Date.now());
  if (texto) enviadasRecentes.set(chaveTexto(texto), Date.now());
}
const foiEnviadaPeloSistema = (ids, texto) => ids.some((id) => id && enviadasRecentes.has(chaveId(id))) || Boolean(texto && enviadasRecentes.has(chaveTexto(texto)));

// Mensagem com link: sem prévia do link
const temLink = (texto) => /https?:\/\/|www\.|wa\.me\//i.test(String(texto || ''));
const semPrevia = (corpo, texto) => (temLink(texto) && corpo.type === 'text' ? { ...corpo, link_preview: false } : corpo);

async function enviarMensagem(corpo, texto) {
  lembrarTexto(texto);
  const json = await chamar('/messages', { method: 'POST', body: semPrevia(corpo, texto) });
  lembrarEnvio(json, texto);
  return json;
}

const ehPrivado = (alvo) => alvo && !alvo.includes('@g.us') && !alvo.includes('@newsletter');

// Envia texto para uma pessoa. Nunca escreve em grupo por aqui: o assistente só lê o grupo.
async function enviarTexto(numero, texto, { digitando = true } = {}) {
  const alvo = String(numero || '');
  if (!ehPrivado(alvo)) throw new Error('Envio bloqueado: o assistente só envia mensagens privadas.');
  const corpo = { to: soDigitos(alvo), type: 'text', text: texto };
  if (digitando) corpo.options = { delay_ms: Math.min(4000, 800 + texto.length * 15) };
  return enviarMensagem(corpo, texto);
}

// Botões ou lista. escolhas: "Texto|id" (resposta) ou "Texto|https://..." (abre o link).
// tipo "list" mostra uma lista. Quem chama tem plano B em texto se o envio falhar.
const limpar = (s) => String(s || '').replace(/[|\n\r]/g, ' ').trim();
function escolhaParaOrkesio(e) {
  const [titulo, valor = ''] = String(e).split(/\|(.*)/s);
  const title = limpar(titulo).slice(0, 72);
  if (/^https?:\/\//i.test(valor)) return { title, action: 'url', value: valor.trim() };
  return { id: limpar(valor || titulo).slice(0, 200), title };
}

async function enviarMenu(numero, texto, escolhas, { tipo = 'button', rodape = '', botaoLista = 'Ver opções' } = {}) {
  const alvo = String(numero || '');
  if (!ehPrivado(alvo)) throw new Error('Envio bloqueado: botões só no privado.');
  const corpo = { to: soDigitos(alvo), type: tipo === 'list' ? 'list' : 'buttons', text: texto, choices: escolhas.map(escolhaParaOrkesio) };
  if (rodape) corpo.footer = rodape;
  if (tipo === 'list') corpo.button_text = botaoLista;
  return enviarMensagem(corpo, texto);
}

// Foto (buffer) com legenda para uma pessoa
async function enviarFoto(numero, buffer, legenda = '') {
  const alvo = String(numero || '');
  if (!ehPrivado(alvo)) throw new Error('Envio bloqueado: fotos só no privado.');
  const corpo = { to: soDigitos(alvo), type: 'image', base64: buffer.toString('base64') };
  if (legenda) corpo.text = legenda;
  return enviarMensagem(corpo, legenda);
}

// Posta no grupo dos moradores. Só aceita o grupo configurado no painel.
async function enviarNoGrupo(grupoJid, texto) {
  if (!grupoJid || !grupoJid.endsWith('@g.us')) throw new Error('Nenhum grupo dos moradores configurado.');
  return enviarMensagem({ to: grupoJid, type: 'text', text: texto, options: { delay_ms: 1500 } }, texto);
}

// Imagem com legenda no grupo dos moradores (avisos com imagem). Sem legenda, vai só a imagem.
async function enviarImagemNoGrupo(grupoJid, buffer, legenda = '') {
  if (!grupoJid || !grupoJid.endsWith('@g.us')) throw new Error('Nenhum grupo dos moradores configurado.');
  const corpo = { to: grupoJid, type: 'image', base64: buffer.toString('base64') };
  if (legenda) corpo.text = legenda;
  return enviarMensagem(corpo, legenda);
}

// ---------- Mídia recebida ----------
// Baixa a mídia de uma mensagem (áudio em MP3). Para uma mensagem citada, o sistema já passa o id da
// própria mensagem citada (citadoId), então ela é baixada direto, sem a opção "quoted" da Orkesio.
async function baixarMidia(ids, { limiteBytes = 0 } = {}) {
  let ultimoErro;
  for (const id of ids.filter(Boolean)) {
    try {
      const body = { message_id: id, audio_format: 'mp3' };
      const json = await chamar('/messages/media', { method: 'POST', body });
      if (!json.url) throw new Error('Sem arquivo na resposta');
      const res = await fetch(json.url, { signal: AbortSignal.timeout(90000) });
      if (!res.ok) throw new Error(`Download respondeu ${res.status}`);
      const tamanho = Number(res.headers.get('content-length') || 0);
      if (limiteBytes && tamanho > limiteBytes) { const e = new Error('Arquivo grande demais'); e.grande = true; throw e; }
      return { buffer: Buffer.from(await res.arrayBuffer()), mime: json.mime_type || res.headers.get('content-type') || '' };
    } catch (e) { if (e.grande) throw e; ultimoErro = e; }
  }
  throw ultimoErro || new Error('Mensagem sem id');
}

// Tipo de mídia pelo "type" da mensagem
function tipoDeMidia(tipo) {
  const t = String(tipo || '').toLowerCase();
  if (['reaction', 'sticker', 'unknown', 'revoked', 'call', 'poll_update'].includes(t)) return 'ignorar';
  if (t === 'audio' || t === 'voice') return 'audio';
  if (t === 'video' || t === 'video_note') return 'video';
  if (t === 'image') return 'imagem';
  if (t === 'document') return 'documento';
  if (t === 'location' || t === 'live_location') return 'localizacao';
  if (t === 'contacts' || t === 'contact') return 'contato';
  return null;
}

// Id da mensagem que acabou de ser enviada (para reconhecer quando o morador responder em cima dela)
const idEnviado = (json) => json?.id || null;

// Número conectado na inbox (guardado por 10 minutos)
let cacheNumero = { valor: '', em: 0 };
async function numeroDaInstancia() {
  if (cacheNumero.valor && Date.now() - cacheNumero.em < 10 * 60000) return cacheNumero.valor;
  try { const s = await status(); if (s.numero) cacheNumero = { valor: s.numero, em: Date.now() }; } catch { /* mantém o anterior */ }
  return cacheNumero.valor;
}

// ---------- Webhook ----------
// Converte o evento da Orkesio em algo simples para o sistema (mesmo formato da integração antiga)
function lerWebhook(body) {
  const tipo = body?.type;
  const d = body?.data || {};
  if (tipo === 'inbox.status') return { tipo: 'conexao', estado: d.status || '', motivo: d.last_disconnect_reason || d.reason || '' };
  if (tipo !== 'message.received' && tipo !== 'message.sent') return { tipo: 'outro', bruto: tipo };
  const m = d.message || {};
  const chat = d.chat || {};
  if (m.sent_by === 'api') return { tipo: 'ignorar' }; // cópia do que o próprio sistema enviou
  const chatid = m.chat_id || chat.id || '';
  const ehGrupo = chat.type === 'group' || chatid.endsWith('@g.us');
  if (!ehGrupo && chat.type && chat.type !== 'direct') return { tipo: 'ignorar' }; // status, canais, listas de transmissão
  const autor = m.author || {};
  // Clique em botão ou item de lista: chega como interactive_reply com o id escolhido em option_id
  const botao = m.type === 'interactive_reply' ? String(m.option_id || '').trim() : '';
  const texto = (typeof m.text === 'string' ? m.text.trim() : '') || botao;
  let telefone = soDigitos(autor.phone || '') || telefoneDoJid(autor.id || '') || (!ehGrupo ? telefoneDoJid(chatid) : '');
  let proprio = false;
  if (m.direction === 'out') {
    // Escrita no celular do próprio número: só interessa na conversa consigo mesmo e no grupo dos moradores
    const dono = soDigitos(body.inbox?.phone || '');
    if (foiEnviadaPeloSistema([m.id], texto)) return { tipo: 'ignorar' };
    if (['buttons', 'list'].includes(m.type)) return { tipo: 'ignorar' }; // botões e listas só o sistema envia
    const alvoChat = telefoneDoJid(chatid);
    if (ehGrupo) { telefone = dono || telefone; proprio = true; }
    else if (alvoChat && (!dono || alvoChat === dono)) { telefone = alvoChat; proprio = true; }
    else return { tipo: 'ignorar', proprioOutraConversa: true };
  }
  return {
    tipo: 'mensagem',
    botao,
    proprio,
    ehGrupo,
    chatid,
    telefone,
    nome: autor.name || (!ehGrupo ? chat.name : '') || '',
    texto,
    tipoMensagem: m.type || '',
    midia: tipoDeMidia(m.type),
    ids: [m.id],
    waId: m.id || '',
    citadoId: m.reply_to || m.quoted?.id || '',
    citadoTexto: String(m.quoted?.preview || '').trim(),
    nomeArquivo: m.filename || '',
  };
}

module.exports = {
  verificarNumeros, linkDoGrupo, enviarImagemNoGrupo, participantesDoGrupo, numeroDaInstancia, status, conectar, desconectar, configurarWebhook, listarGrupos, enviarTexto, enviarMenu, enviarFoto, enviarNoGrupo, baixarMidia, lerWebhook, idEnviado, _teste: { escolhaParaOrkesio, tipoDeMidia } };
