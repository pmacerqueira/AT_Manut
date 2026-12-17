import { test, expect } from '@playwright/test'
import {
  buildMc,
  doLoginAdmin,
  doLoginTecnico,
  setupApiMock,
} from './helpers.js'

const CHAPA = 'Tire uma foto da chapa de identificação do equipamento.'
const EMAIL_ACEITE = 'oficina@lapadana.pt'

test('corrigir um relatório por enviar mostra o email aceite e não pede a chapa', async ({ page }) => {
  const base = buildMc()
  const rel = {
    ...base.relatorios[0],
    assinadoPeloCliente: false,
    assinaturaDigital: null,
    dataAssinatura: null,
    notas: 'Revisão anual sem anomalias relevantes no equipamento.',
    fotos: ['data:image/jpeg;base64,abc'],
    ultimoEnvio: { destinatarioAceite: EMAIL_ACEITE },
    checklistSnapshot: {
      itens: [],
      emissao: {
        modelo: 'elevador-preventiva-2026-10',
        pedidoReparacao: 'nao',
        correcaoRelevante: 'nao',
      },
    },
  }
  const updates = []
  let emails = 0
  page.on('request', (req) => {
    const url = req.url()
    if (url.includes('send-email') || url.includes('send-report')) emails += 1
    if (!url.includes('data.php') || req.method() !== 'POST') return
    const body = req.postDataJSON()
    if (body?.action === 'update' && body?.r === 'relatorios') updates.push(body.data ?? body)
  })

  await setupApiMock(page, { customData: { relatorios: [rel] } })
  await doLoginAdmin(page)
  await page.goto('/manut/manutencoes?filter=executadas')
  await page.waitForLoadState('domcontentloaded')
  await page.getByRole('button', { name: 'Expandir todos' }).click()
  await page.locator('.manutencoes-table button[title="Mais acções"]').first().click()
  await page.locator('.actions-overflow-menu').getByRole('button', { name: 'Editar' }).click()
  await expect(page.getByRole('heading', { name: 'Corrigir relatório' })).toBeVisible()
  await expect(page.getByText('Sem assinatura registada.')).toBeVisible()
  await page.getByTestId('abrir-janela-assinatura').click()
  await expect(page.getByRole('heading', { name: 'Recolher assinatura do cliente' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancelar' }).last().click()
  await expect(page.getByRole('heading', { name: 'Recolher assinatura do cliente' })).toBeHidden()
  await expect(page.getByTestId('email-aceite-correcao').locator('input')).toHaveValue(EMAIL_ACEITE)
  await expect(page.getByText('Foto da chapa de identificação (opcional)')).toBeVisible()
  await expect(page.getByText(CHAPA)).toHaveCount(0)

  await page.getByRole('button', { name: 'Guardar alterações' }).click()
  await expect(page.getByText(CHAPA)).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Corrigir relatório' })).toBeHidden({ timeout: 8000 })
  expect(emails).toBe(0)
  expect(updates.some(u => u.ultimoEnvio?.destinatarioAceite === EMAIL_ACEITE)).toBe(true)
  expect(updates.some(u => u.enviadoParaCliente)).toBe(false)
})

test('técnico abre a janela de assinatura ao corrigir um relatório por enviar', async ({ page }) => {
  const base = buildMc()
  const rel = {
    ...base.relatorios[0],
    assinadoPeloCliente: false,
    assinaturaDigital: null,
    dataAssinatura: null,
    notas: 'Revisão anual sem anomalias relevantes no equipamento.',
    fotos: ['data:image/jpeg;base64,abc'],
  }
  await setupApiMock(page, { customData: { relatorios: [rel] } })
  await doLoginTecnico(page)
  await page.goto('/manut/manutencoes?filter=executadas')
  await page.waitForLoadState('domcontentloaded')
  await page.getByRole('button', { name: 'Expandir todos' }).click()
  await page.locator('.manutencoes-table button[title="Mais acções"]').first().click()
  await page.locator('.actions-overflow-menu').getByRole('button', { name: 'Editar' }).click()
  await expect(page.getByRole('heading', { name: 'Corrigir relatório' })).toBeVisible()
  await expect(page.getByText('Sem assinatura registada.')).toBeVisible()
  await page.getByTestId('abrir-janela-assinatura').click()
  await expect(page.getByRole('heading', { name: 'Recolher assinatura do cliente' })).toBeVisible()
  await expect(page.locator('.modal-recolher-assinatura canvas, .modal-recolher-assinatura .signature-pad, .modal-recolher-assinatura .assinatura-canvas-label').first()).toBeVisible()
})
