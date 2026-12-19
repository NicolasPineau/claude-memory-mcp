package fr.memoire.compagnon.core

import java.security.MessageDigest

// Conversion des SMS, appels manqués et notifications en messages normalisés.
object Convert {
    const val OUTLOOK_PACKAGE = "com.microsoft.office.outlook"

    // Numéro au format E.164, France par défaut : « 06 12 34 56 78 » → « +33612345678 », « 0033… » → « +33… ».
    // Un expéditeur alphanumérique (« NETFLIX ») est gardé tel quel.
    fun e164(raw: String, country: String = "33"): String {
        val s = raw.trim()
        if (s.any { it.isLetter() }) return s
        val digits = s.filter { it.isDigit() }
        return when {
            s.startsWith("+") -> "+$digits"
            digits.startsWith("00") -> "+" + digits.drop(2)
            digits.length == 10 && digits.startsWith("0") -> "+$country" + digits.drop(1)
            else -> digits.ifEmpty { s }
        }
    }

    fun hash(vararg parts: String): String {
        val md = MessageDigest.getInstance("SHA-256")
        parts.forEach { md.update(it.toByteArray()); md.update(0) }
        return md.digest().take(12).joinToString("") { "%02x".format(it) }
    }

    fun fromSms(address: String, body: String, sentAtMs: Long, contactName: String?): Message {
        val num = e164(address)
        val name = contactName?.takeIf { it.isNotBlank() } ?: num
        return Message(
            channel = "sms", sourceId = "sms:$num:$sentAtMs:" + hash(body),
            chat = Chat(num, name), author = Author(num, name), fromMe = false, sentAtMs = sentAtMs, text = body.ifBlank { "[vide]" },
        )
    }

    fun fromMissedCall(number: String, atMs: Long, contactName: String?): Message {
        val num = e164(number).ifBlank { "inconnu" }
        val name = contactName?.takeIf { it.isNotBlank() } ?: num
        return Message(
            channel = "call", sourceId = "call:$num:$atMs",
            chat = Chat(num, name), author = Author(num, name), fromMe = false, sentAtMs = atMs, text = "[appel manqué]", kind = "appel_manque",
        )
    }

    /**
     * Notification → message. `title` : expéditeur ou titre ; `text` : texte court ; `bigText` : texte complet s'il existe.
     * Outlook : canal « outlook », expéditeur = titre (nom affiché, en minuscules comme adresse), texte = « objet\n\naperçu ».
     * Le Worker ne garde que les expéditeurs suivis et n'envoie que l'objet à l'API Claude (sauf réglage contraire).
     * Autres applis : canal « notification », conversation = appli + titre.
     */
    fun fromNotification(pkg: String, appLabel: String, title: String?, text: String?, bigText: String?, postedAtMs: Long): Message? {
        val t = title?.trim().orEmpty()
        val short = text?.trim().orEmpty()
        val full = bigText?.trim().orEmpty().ifEmpty { short }
        if (t.isEmpty() && full.isEmpty()) return null
        if (pkg == OUTLOOK_PACKAGE) {
            if (t.isEmpty()) return null
            val subject = short.ifEmpty { full.lineSequence().firstOrNull().orEmpty() }
            val preview = full.removePrefix(subject).trim()
            val sender = t.lowercase()
            return Message(
                channel = "outlook", sourceId = "outlook:" + hash(sender, subject, preview),
                chat = Chat(sender, t), author = Author(sender, t), fromMe = false, sentAtMs = postedAtMs,
                text = if (preview.isEmpty()) subject else "$subject\n\n$preview",
            )
        }
        val label = appLabel.ifBlank { pkg }
        return Message(
            channel = "notification", sourceId = "notif:$pkg:" + hash(t, full),
            chat = Chat("$pkg/$t", if (t.isEmpty()) label else "$label · $t"), author = Author(pkg, t.ifEmpty { label }),
            fromMe = false, sentAtMs = postedAtMs, text = full.ifEmpty { t },
        )
    }
}
