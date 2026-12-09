import { SESSION } from '../config/storageKeys'

/** JWT da sessão actual. Vazio se não houver sessão ou o storage estiver bloqueado. */
export function readSessionJwt() {
  try {
    if (typeof sessionStorage === 'undefined') return ''
    return sessionStorage.getItem(SESSION.API_TOKEN) || ''
  } catch {
    return ''
  }
}
