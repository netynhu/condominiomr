const OpenAI = require('openai');
const { env } = require('./config');

let cliente;
function openai() {
  if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY não configurada.');
  if (!cliente) cliente = new OpenAI({ apiKey: env.OPENAI_API_KEY });
  return cliente;
}

// Os modelos novos (gpt-5 em diante) pedem outros parâmetros: o limite se chama max_completion_tokens e a
// temperatura só vale sem raciocínio. As ferramentas do assistente também só funcionam com esforço "none".
const modeloAntigo = (modelo) => /^gpt-(3|4)/.test(modelo);
function opcoes(modelo, { temperatura, maxTokens, esforco = 'none' } = {}) {
  if (modeloAntigo(modelo)) return { model: modelo, temperature: temperatura, ...(maxTokens ? { max_tokens: maxTokens } : {}) };
  return {
    model: modelo,
    reasoning_effort: esforco,
    ...(esforco === 'none' ? { temperature: temperatura } : {}),
    ...(maxTokens ? { max_completion_tokens: maxTokens } : {}),
  };
}

// Marca o fim da parte fixa do prompt, que a OpenAI guarda e cobra mais barato nas próximas mensagens
function parteFixa(modelo, texto) {
  if (modeloAntigo(modelo)) return { role: 'system', content: texto };
  return { role: 'system', content: [{ type: 'text', text: texto, prompt_cache_breakpoint: { mode: 'explicit' } }] };
}

// Áudio -> texto em português
async function transcrever(arquivo) {
  const modelo = env.OPENAI_TRANSCRIBE_MODEL;
  const idioma = modelo === 'gpt-transcribe' ? { languages: ['pt'] } : { language: 'pt' };
  const r = await openai().audio.transcriptions.create({ file: arquivo, model: modelo, ...idioma });
  return (r.text || '').trim();
}

// Chamada simples: instrução + conteúdo -> texto
async function completar(sistema, usuario, { temperatura = 0.3, maxTokens = 1200 } = {}) {
  const r = await openai().chat.completions.create({
    ...opcoes(env.OPENAI_MODEL, { temperatura, maxTokens }),
    messages: [
      { role: 'system', content: sistema },
      { role: 'user', content: usuario },
    ],
  });
  return (r.choices[0]?.message?.content || '').trim();
}

// Descreve uma foto para o assistente "enxergar" o que o morador mandou
async function descreverImagem(buffer, mime = 'image/jpeg', contexto = '') {
  // Imagens minúsculas (miniaturas, ícones) fazem a IA inventar conteúdo: nem tenta
  if (!buffer || buffer.length < 4000) return 'Foto ilegível';
  const r = await openai().chat.completions.create({
    ...opcoes(env.OPENAI_MODEL, { temperatura: 0.2, maxTokens: 160 }),
    messages: [
      { role: 'system', content: 'Você descreve fotos enviadas por moradores de condomínio ao assistente do prédio. Em português, em até 2 frases objetivas: o que aparece e, se houver, qual problema (algo quebrado, vazamento, sujeira, carro mal parado, risco). Leia placas, números de vaga ou de apartamento se estiverem visíveis. Não identifique pessoas pelo rosto. Descreva só o que dá para ver com clareza: se a imagem estiver em branco, escura, muito pequena, borrada ou ilegível, responda apenas "Foto ilegível" e nunca invente o conteúdo.' },
      { role: 'user', content: [
        { type: 'text', text: contexto ? `Legenda ou contexto do morador: ${contexto}` : 'Descreva a foto.' },
        { type: 'image_url', image_url: { url: `data:${mime};base64,${buffer.toString('base64')}`, detail: 'auto' } },
      ] },
    ],
  });
  return (r.choices[0]?.message?.content || '').trim();
}

module.exports = { openai, completar, descreverImagem, opcoes, parteFixa, transcrever };
