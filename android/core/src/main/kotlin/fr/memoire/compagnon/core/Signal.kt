package fr.memoire.compagnon.core

// Signal « un WhatsApp vient d'arriver » : le nom affiché par la notification, jamais le texte du message.
object Signal {
    private val PACKAGES = setOf("com.whatsapp", "com.whatsapp.w4b")
    private val COUNT = Regex("\\s*\\(\\d+ [^)]*\\)")

    fun isWhatsApp(pkg: String): Boolean = pkg in PACKAGES

    // « Lucie (2 messages) » donne « Lucie ». Les notifications de WhatsApp lui-même (sauvegarde, vérification…) sont écartées.
    fun title(title: String?, conversation: String?): String? {
        val parts = listOfNotNull(conversation, title).map { it.replace(COUNT, "").trim() }.filter { it.isNotEmpty() }.distinct()
        val t = if (parts.size == 2 && parts[1].contains(parts[0])) parts[1] else parts.joinToString(": ")
        return t.takeIf { it.isNotEmpty() && !it.startsWith("WhatsApp") }?.take(200)
    }

    fun body(listening: Boolean, titles: Collection<String>): String =
        "{\"ecoute\":$listening,\"titres\":" + titles.joinToString(",", "[", "]") { Json.str(it) } + "}"
}
