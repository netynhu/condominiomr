require('dotenv').config();

if (!process.env.TZ) process.env.TZ = 'America/Sao_Paulo';

const num = (v, d) => (v === undefined || v === '' || isNaN(Number(v)) ? d : Number(v));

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
  OPENAI_MODEL: process.env.OPENAI_MODEL || 'gpt-4.1-mini',
  OPENAI_MODEL_FORTE: process.env.OPENAI_MODEL_FORTE || 'gpt-4.1', // tarefas raras e difíceis (ex.: achar contradições na convenção)
  OPENAI_TRANSCRIBE_MODEL: process.env.OPENAI_TRANSCRIBE_MODEL || 'gpt-4o-mini-transcribe',
  ENVIO_INTERVALO_MIN: num(process.env.ENVIO_INTERVALO_MIN, 25),
  ENVIO_INTERVALO_MAX: num(process.env.ENVIO_INTERVALO_MAX, 60),
  ENVIO_HORA_INICIO: num(process.env.ENVIO_HORA_INICIO, 8),
  ENVIO_HORA_FIM: num(process.env.ENVIO_HORA_FIM, 21),
};

const faltando = ['SESSION_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'ORKESIO_URL', 'ORKESIO_TOKEN', 'WEBHOOK_SECRET', 'OPENAI_API_KEY', 'APP_URL']
  .filter((k) => !env[k]);

module.exports = { env, faltando };
