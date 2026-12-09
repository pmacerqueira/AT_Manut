/** Password de administração lida do ambiente. Nunca a grave no código. */
export function requireAdminPassword() {
  const password = String(process.env.ATM_ADMIN_PASSWORD || '').trim()
  if (!password) {
    throw new Error('Defina ATM_ADMIN_PASSWORD no ambiente. A password de produção não fica no código.')
  }
  return password
}
