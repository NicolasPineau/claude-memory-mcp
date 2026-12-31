package fr.memoire.compagnon.core

// Autorisation d'accessibilité remise par Coach (VoiceRight) : liste d'Android (« appli/service:appli/service ») et garde-fou.
object Restore {
    const val MAX = 5
    const val WINDOW_MS = 3600_000L

    private fun items(list: String?) = list.orEmpty().split(':').filter { it.isNotBlank() && it != "null" }

    fun has(list: String?, pkg: String) = items(list).any { it.startsWith("$pkg/") }

    // Les services des autres applis restent toujours en place, dans le même ordre.
    fun without(list: String?, pkg: String) = items(list).filterNot { it.startsWith("$pkg/") }.joinToString(":")
    fun with(list: String?, pkg: String, service: String) = (items(list).filterNot { it.startsWith("$pkg/") } + service).joinToString(":")

    // Un téléphone qui la coupe sans arrêt : MAX remises par heure, ensuite l'utilisateur est prévenu. Renvoie les dates à
    // garder (celle-ci comprise), ou null si le plafond est atteint.
    fun allow(times: List<Long>, now: Long): List<Long>? {
        val recent = times.filter { it <= now && now - it < WINDOW_MS }
        return if (recent.size >= MAX) null else recent + now
    }
}
