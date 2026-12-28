require('dotenv').config();

if (!process.env.TZ) process.env.TZ = 'America/Sao_Paulo';

const num = (v, d) => (v === undefined || v === '' || isNaN(Number(v)) ? d : Number(v));

// Modelos que a OpenAI desliga em 14/01/2027 (texto) e 26/02/2027 (áudio). Se a hospedagem ainda tiver
// o nome antigo na variável, o app usa o substituto em vez de parar de responder.
const APOSENTADOS = {
  'gpt-4.1': 'gpt-6-luna', 'gpt-4.1-mini': 'gpt-6-luna', 'gpt-4o': 'gpt-6-luna', 'gpt-4o-mini': 'gpt-6-luna',
  'gpt-4o-transcribe': 'gpt-transcribe', 'gpt-4o-mini-transcribe': 'gpt-transcribe', 'whisper-1': 'gpt-transcribe',
};
const modeloAtual = (nome) => APOSENTADOS[String(nome).trim().replace(/-20\d\d-\d\d-\d\d$/, '')] || String(nome).trim();

const env = {
  APP_URL: (process.env.APP_URL || '').replace(/\/+$/, ''),
  PORT: num(process.env.PORT, 3000),
  SESSION_SECRET: process.env.SESSION_SECRET || '',
  SUPABASE_URL: process.env.SUPABASE_URL || '',
  SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  // WhatsApp pela Orkesio: endereço da conta (https://<conta>.orkesio.dev), token e id da inbox
  // (os nomes antigos UAZAPI_URL e UAZAPI_TOKEN também valem; o id da inbox é descoberto pelo token se faltar)
  ORKESIO_URL: (process.env.ORKESIO_URL || process.env.UAZAPI_URL || '').replace(/\/+$/, ''),
  ORKESIO_TOKEN: process.env.ORKESIO_TOKEN || process.env.UAZAPI_TOKEN || '',
  ORKESIO_INBOX_ID: process.env.ORKESIO_INBOX_ID || '',
  WEBHOOK_SECRET: process.env.WEBHOOK_SECRET || '',
  OPENAI_API_KEY: process.env.OPENAI_API_KEY || '',
  OPENAI_MODEL: modeloAtual(process.env.OPENAI_MODEL || 'gpt-6-luna'),
  OPENAI_MODEL_FORTE: modeloAtual(process.env.OPENAI_MODEL_FORTE || 'gpt-6-luna'), // tarefas raras e difíceis (ex.: achar contradições na convenção)
  OPENAI_TRANSCRIBE_MODEL: modeloAtual(process.env.OPENAI_TRANSCRIBE_MODEL || 'gpt-transcribe'),
  // E-mail que manda o relatório de fotos ao completar 30 dias (uma caixa da hospedagem). Sem ele, o resto funciona igual.
  SMTP_HOST: process.env.SMTP_HOST || 'smtp.hostinger.com',
  SMTP_PORT: num(process.env.SMTP_PORT, 465),
  SMTP_USER: (process.env.SMTP_USER || '').trim(),
  SMTP_PASS: process.env.SMTP_PASS || '',
  // As fotos vencidas são apagadas (30 dias depois do encerramento e já enviadas por e-mail), a não ser com "0"
  FOTOS_EXCLUIR: String(process.env.FOTOS_EXCLUIR || '').trim() !== '0',
  ENVIO_INTERVALO_MIN: num(process.env.ENVIO_INTERVALO_MIN, 25),
  ENVIO_INTERVALO_MAX: num(process.env.ENVIO_INTERVALO_MAX, 60),
  ENVIO_HORA_INICIO: num(process.env.ENVIO_HORA_INICIO, 8),
  ENVIO_HORA_FIM: num(process.env.ENVIO_HORA_FIM, 21),
};

const faltando = ['SESSION_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'ORKESIO_URL', 'ORKESIO_TOKEN', 'WEBHOOK_SECRET', 'OPENAI_API_KEY', 'APP_URL']
  .filter((k) => !env[k]);

module.exports = { env, faltando };
