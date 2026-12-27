// Relatório em PDF de cada chamado, reserva e encomenda, e o botão "Guardar fotos"
const router = require('express').Router();
const arquivo = require('../arquivo');
const { a, exigir, avisar } = require('./comum');

const admin = exigir('admin');
const TIPOS = { chamados: 'chamado', reservas: 'reserva', encomendas: 'encomenda' };
const numero = (v) => /^\d{1,15}$/.test(String(v));

router.get('/:area(chamados|reservas|encomendas)/:id/pdf', admin, a(async (req, res) => {
  const tipo = TIPOS[req.params.area];
  const pdf = numero(req.params.id) ? await arquivo.pdfDe(tipo, Number(req.params.id)) : null;
  if (!pdf) return res.status(404).render('erro', { titulo: 'Não encontrado', mensagem: 'Confira o endereço.' });
  res.set('Content-Type', 'application/pdf').set('Cache-Control', 'no-store')
    .set('Content-Disposition', `attachment; filename="${tipo}-${req.params.id}.pdf"`).send(pdf);
}));

router.post('/:area(chamados|reservas|encomendas)/:id/guardar', admin, a(async (req, res) => {
  const { area, id } = req.params;
  if (numero(id)) {
    const guardou = await arquivo.alternarGuardar(`${TIPOS[area]}:${Number(id)}`);
    avisar(req, guardou ? 'Fotos guardadas: elas não serão apagadas.' : `Estas fotos voltaram para o prazo de ${arquivo.DIAS} dias.`);
  }
  res.redirect(area === 'encomendas' || !numero(id) ? `/${area}` : `/${area}/${id}`);
}));

module.exports = router;
