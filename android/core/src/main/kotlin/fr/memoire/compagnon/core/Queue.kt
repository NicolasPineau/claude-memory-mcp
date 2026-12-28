package fr.memoire.compagnon.core

// Règles de la file d'envoi (la file elle-même est dans l'appli) : lots de 100 messages et 256 Ko au plus, messages gardés
// 7 jours, nouvel essai avec délai croissant de 1 min à 6 h.
object QueueRules {
    const val MAX_MESSAGES = 100
    const val MAX_BYTES = 250 * 1024 // un peu sous les 256 Ko acceptés par le Worker (enveloppe JSON comprise)
    const val KEEP_MS = 7L * 24 * 3600 * 1000
    const val MIN_DELAY_MS = 60_000L
    const val MAX_DELAY_MS = 6L * 3600 * 1000

    // Découpe une liste de messages encodés en lots ; un message seul trop gros (impossible : texte ≤ 4 000 car.) part seul.
    fun batches(items: List<String>, maxCount: Int = MAX_MESSAGES, maxBytes: Int = MAX_BYTES): List<List<String>> {
        val out = mutableListOf<List<String>>()
        var cur = mutableListOf<String>()
        var size = 0
        for (it in items) {
            val n = it.toByteArray().size + 1
            if (cur.isNotEmpty() && (cur.size >= maxCount || size + n > maxBytes)) {
                out += cur; cur = mutableListOf(); size = 0
            }
            cur += it; size += n
        }
        if (cur.isNotEmpty()) out += cur
        return out
    }

    fun backoffMs(attempt: Int): Long {
        if (attempt <= 0) return 0
        val d = MIN_DELAY_MS shl minOf(attempt - 1, 20)
        return minOf(d, MAX_DELAY_MS)
    }

    fun expired(addedAtMs: Long, nowMs: Long): Boolean = nowMs - addedAtMs > KEEP_MS
}

// Réponse du Worker : que faire du lot envoyé ?
enum class Outcome { DONE, DROP, REVOKED, RETRY }

object Responses {
    fun outcome(status: Int): Outcome = when (status) {
        200 -> Outcome.DONE
        401 -> Outcome.REVOKED // clé inconnue ou révoquée : l'appli s'arrête et l'affiche
        400, 413 -> Outcome.DROP // lot refusé tel quel : le renvoyer ne servirait à rien
        else -> Outcome.RETRY // 429, 5xx, réseau
    }
}

// Contenu du QR code affiché par /admin : {"url":"https://…","key":"<64 hex>"}.
object Config {
    data class Device(val url: String, val key: String)

    private val URL_RE = Regex("\"url\"\\s*:\\s*\"(https://[^\"]+)\"")
    private val KEY_RE = Regex("\"key\"\\s*:\\s*\"([0-9a-f]{64})\"")

    fun parseQr(text: String): Device? {
        val url = URL_RE.find(text)?.groupValues?.get(1) ?: return null
        val key = KEY_RE.find(text)?.groupValues?.get(1) ?: return null
        return Device(url.trimEnd('/'), key)
    }

    fun valid(url: String, key: String): Boolean = url.startsWith("https://") && Regex("^[0-9a-f]{64}$").matches(key)

    fun endpoint(url: String): String = url.trimEnd('/') + "/comm/ingest"

    fun appEndpoint(url: String, path: String): String = url.trimEnd('/') + "/app/" + path

    fun callEndpoint(url: String): String = url.trimEnd('/') + "/appel/etat"

    fun signalEndpoint(url: String): String = url.trimEnd('/') + "/comm/signal"
}
