/**
 * O pedido de email não volta a transportar fotografias nem assinaturas.
 * Esses ficheiros já estão na base de dados; o servidor lê-os ao gerar o PDF.
 * Um pedido pequeno passa no alojamento. Um pedido com as imagens era cortado
 * e o browser via «Failed to fetch», sem o email sair.
 */
export function camposAnexosEmail({
  relatorioId,
  assinaturaB64 = '',
  tecnicoAssinaturaB64 = '',
  photosJson = '[]',
  nFotos = 0,
} = {}) {
  const id = String(relatorioId ?? '').trim()
  if (!id) {
    return {
      relatorio_id: '',
      anexos_na_base: '0',
      assinatura_digital: assinaturaB64 || '',
      tecnico_assinatura_b64: tecnicoAssinaturaB64 || '',
      photos_json: photosJson || '[]',
      n_fotos: nFotos || 0,
    }
  }
  return {
    relatorio_id: id,
    anexos_na_base: '1',
    assinatura_digital: '',
    tecnico_assinatura_b64: '',
    photos_json: '[]',
    n_fotos: 0,
  }
}
