package fr.memoire.compagnon.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ConvertTest {
    private val t = 1_766_052_000_000L // 2025-12-18T10:00:00Z

    @Test
    fun numeros() {
        assertEquals("+33612345678", Convert.e164("06 12 34 56 78"))
        assertEquals("+33612345678", Convert.e164("0033 6.12.34.56.78"))
        assertEquals("+33612345678", Convert.e164("+33 6 12 34 56 78"))
        assertEquals("NETFLIX", Convert.e164("NETFLIX"))
    }

    @Test
    fun sms() {
        val m = Convert.fromSms("06 12 34 56 78", "Tu peux \"me\" rappeler ?\nMerci", t, "Paul")
        assertEquals("sms", m.channel)
        assertEquals(Chat("+33612345678", "Paul"), m.chat)
        assertEquals(Author("+33612345678", "Paul"), m.author)
        assertTrue(m.sourceId.startsWith("sms:+33612345678:$t:"))
        assertEquals(m.sourceId, Convert.fromSms("0612345678", "Tu peux \"me\" rappeler ?\nMerci", t, null).sourceId)
        assertEquals(
            "{\"channel\":\"sms\",\"source_id\":\"${m.sourceId}\",\"chat\":{\"source_id\":\"+33612345678\",\"name\":\"Paul\",\"kind\":\"prive\"}," +
                "\"author\":{\"address\":\"+33612345678\",\"name\":\"Paul\"},\"from_me\":false,\"sent_at\":\"2025-12-18T10:00:00Z\"," +
                "\"text\":\"Tu peux \\\"me\\\" rappeler ?\\nMerci\",\"kind\":\"texte\"}",
            m.toJson(),
        )
        assertEquals("+33612345678", Convert.fromSms("0612345678", "x", t, " ").author.name)
    }

    @Test
    fun appelManque() {
        val m = Convert.fromMissedCall("0612345678", t, null)
        assertEquals("call", m.channel)
        assertEquals("appel_manque", m.kind)
        assertEquals("[appel manqué]", m.text)
        assertEquals("call:+33612345678:$t", m.sourceId)
    }

    @Test
    fun notifications() {
        val n = Convert.fromNotification("com.linkedin.android", "LinkedIn", "Marie Curie", "Bonjour", "Bonjour, êtes-vous disponible ?", t)!!
        assertEquals("notification", n.channel)
        assertEquals(Chat("com.linkedin.android/Marie Curie", "LinkedIn · Marie Curie"), n.chat)
        assertEquals("Bonjour, êtes-vous disponible ?", n.text)
        // Même contenu reposté : même identifiant (dédoublonné par le Worker).
        assertEquals(n.sourceId, Convert.fromNotification("com.linkedin.android", "LinkedIn", "Marie Curie", "Bonjour", "Bonjour, êtes-vous disponible ?", t + 5000)!!.sourceId)
        assertNull(Convert.fromNotification("x", "X", " ", null, "", t))
    }

    @Test
    fun outlook() {
        val o = Convert.fromNotification(Convert.OUTLOOK_PACKAGE, "Outlook", "Jean Dupont", "Devis projet", "Devis projet\nVoici le devis demandé…", t)!!
        assertEquals("outlook", o.channel)
        assertEquals(Author("jean dupont", "Jean Dupont"), o.author)
        assertEquals("jean dupont", o.chat.sourceId)
        assertEquals("Devis projet\n\nVoici le devis demandé…", o.text)
        assertEquals("Devis projet", Convert.fromNotification(Convert.OUTLOOK_PACKAGE, "Outlook", "Jean Dupont", "Devis projet", null, t)!!.text)
        assertNotEquals(o.sourceId, Convert.fromNotification(Convert.OUTLOOK_PACKAGE, "Outlook", "Jean Dupont", "Autre", null, t)!!.sourceId)
    }

    @Test
    fun filtres() {
        val own = "fr.memoire.compagnon"
        val ex = Filters.DEFAULT_EXCLUDED
        assertTrue(Filters.isExcluded("io.heckel.ntfy", ex, own))
        assertTrue(Filters.isExcluded("com.whatsapp", ex, own))
        assertTrue(Filters.isExcluded("com.google.android.gm", ex, own))
        assertTrue(Filters.isExcluded("fr.mabanque.mobile", ex, own))
        assertTrue(Filters.isExcluded(own, ex, own))
        assertFalse(Filters.isExcluded(Convert.OUTLOOK_PACKAGE, ex, own))
        assertFalse(Filters.isExcluded("com.linkedin.android", ex, own))
        assertTrue(Filters.containsValidationCode("Votre code de vérification est 483920"))
        assertTrue(Filters.containsValidationCode("G-123456 est votre code de validation Google"))
        assertTrue(Filters.containsValidationCode("OTP: 1234"))
        assertFalse(Filters.containsValidationCode("Rendez-vous le 12/03 à 18h, salle 2024"))
        assertFalse(Filters.containsValidationCode("Le code de la porte a changé"))
        assertEquals(setOf("a.b", "c.d"), Filters.parse("a.b\n# commentaire\n\n c.d "))
    }

    @Test
    fun lots() {
        val items = List(250) { "{\"i\":$it}" }
        assertEquals(listOf(100, 100, 50), QueueRules.batches(items).map { it.size })
        val big = List(5) { "x".repeat(100_000) }
        assertEquals(listOf(2, 2, 1), QueueRules.batches(big).map { it.size })
        assertEquals("{\"messages\":[{\"i\":0},{\"i\":1}]}", Json.batch(items.take(2)))
    }

    @Test
    fun reprises() {
        assertEquals(0, QueueRules.backoffMs(0))
        assertEquals(60_000, QueueRules.backoffMs(1))
        assertEquals(120_000, QueueRules.backoffMs(2))
        assertEquals(6L * 3600 * 1000, QueueRules.backoffMs(30))
        assertTrue(QueueRules.expired(0, 8L * 24 * 3600 * 1000))
        assertFalse(QueueRules.expired(0, 6L * 24 * 3600 * 1000))
        assertEquals(Outcome.DONE, Responses.outcome(200))
        assertEquals(Outcome.REVOKED, Responses.outcome(401))
        assertEquals(Outcome.DROP, Responses.outcome(413))
        assertEquals(Outcome.RETRY, Responses.outcome(429))
        assertEquals(Outcome.RETRY, Responses.outcome(503))
    }

    @Test
    fun qrCode() {
        val key = "a".repeat(64)
        assertEquals(Config.Device("https://memory.exemple.dev", key), Config.parseQr("{\"url\":\"https://memory.exemple.dev/\",\"key\":\"$key\"}"))
        assertNull(Config.parseQr("{\"url\":\"http://memory.exemple.dev\",\"key\":\"$key\"}"))
        assertNull(Config.parseQr("n'importe quoi"))
        assertEquals("https://m.dev/comm/ingest", Config.endpoint("https://m.dev/"))
        assertFalse(Config.valid("https://m.dev", "ABC"))
    }
}
