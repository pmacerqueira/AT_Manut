/**
 * Fila única da cópia local (localStorage / IndexedDB).
 *
 * Um recarregamento que já chegou ao servidor grava essa fotografia, mesmo que
 * outro tenha começado entretanto e falhado antes de gravar. Uma gravação feita
 * cá (sincronizar agenda, apagar clientes) não é substituída por um
 * recarregamento que tinha começado antes dela.
 */

export function createCacheWriteQueue() {
  let fetchGen = 0
  let newestFetchSave = 0
  let localEpoch = 0
  let chain = Promise.resolve()

  function run(pacote, save, allow) {
    const job = chain
      .catch(() => {})
      .then(async () => {
        if (!allow()) return false
        await save(pacote)
        return true
      })
    chain = job
    return job
  }

  return {
    /** Marca o início de um recarregamento. O ecrã só fica com o mais recente. */
    beginFetch() {
      fetchGen += 1
      const ticket = { fetchGen, localEpoch }
      return {
        ticket,
        isCurrent: () => ticket.fetchGen === fetchGen,
      }
    },

    /**
     * Grava a resposta de um recarregamento que correu bem.
     * Não grava se um recarregamento mais recente já pediu a sua cópia,
     * nem se uma gravação local foi pedida depois deste recarregamento começar.
     */
    saveFromFetch(pacote, ticket, save) {
      if (!ticket || ticket.fetchGen < newestFetchSave) return Promise.resolve(false)
      if (localEpoch !== ticket.localEpoch) return Promise.resolve(false)
      newestFetchSave = ticket.fetchGen
      const gen = ticket.fetchGen
      const epoch = ticket.localEpoch
      return run(pacote, save, () => gen >= newestFetchSave && localEpoch === epoch)
    },

    /** Gravação decidida neste telemóvel. Fica à frente dos recarregamentos anteriores. */
    saveLocal(pacote, save) {
      localEpoch += 1
      return run(pacote, save, () => true)
    },
  }
}
