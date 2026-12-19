package fr.memoire.compagnon.core

// Ce qui n'est jamais envoyé au Worker (décision du 19/12) : l'appli ntfy (sinon chaque alerte reviendrait), les applis déjà
// couvertes par un autre canal (WhatsApp, Gmail ; SMS et appels, lus directement), les applis bancaires, et toute
// notification ou tout SMS qui contient un code de validation. V2 : Outlook est retiré (plus aucun canal pro) et exclu
// par défaut.
const val OUTLOOK_PACKAGE = "com.microsoft.office.outlook"

object Filters {
    val DEFAULT_EXCLUDED: Set<String> = setOf(
        // ntfy
        "io.heckel.ntfy",
        // V2 : Outlook retiré
        OUTLOOK_PACKAGE,
        // canaux déjà couverts
        "com.whatsapp", "com.whatsapp.w4b", "com.google.android.gm",
        "com.google.android.apps.messaging", "com.samsung.android.messaging", "com.android.mms",
        "com.google.android.dialer", "com.samsung.android.dialer", "com.android.dialer", "com.android.server.telecom",
        // système
        "android", "com.android.systemui", "com.android.providers.downloads",
        // banques et paiement (liste à compléter dans l'appli ; les noms contenant « bank » ou « banque » sont aussi écartés)
        "net.bnpparibas.mescomptes", "fr.lcl.android.customerarea", "com.boursorama.android.clients",
        "mobi.societegenerale.mobile.lappli", "fr.creditagricole.androidapp", "com.caisseepargne.android.mobilebanking",
        "fr.banquepopulaire.cyberplus", "com.cm_prod.bad", "fr.laposte.lapostemobile", "com.fortuneo.android",
        "com.revolut.revolut", "de.number26.android", "com.paypal.android.p2pmobile", "com.lydia",
    )

    private val BANK_WORDS = listOf("bank", "banque", "banking", "bancaire")

    fun isExcluded(pkg: String, excluded: Set<String>, ownPackage: String): Boolean {
        if (pkg == ownPackage || pkg in excluded) return true
        val p = pkg.lowercase()
        return BANK_WORDS.any { it in p }
    }

    // Code de validation : un mot-clé (code, OTP, vérification…) et un nombre de 4 à 8 chiffres, ou « G-123456 ».
    private val CODE_WORDS = Regex("(?i)\\b(code|otp|mot de passe|password|passcode|v[ée]rification|validation|s[ée]curit[ée]|authentification|confirm)")
    private val DIGITS = Regex("(?<![\\d])\\d{4,8}(?![\\d])|\\b[A-Z]-\\d{4,8}\\b")

    fun containsValidationCode(text: String): Boolean = CODE_WORDS.containsMatchIn(text) && DIGITS.containsMatchIn(text)

    // Liste d'exclusions enregistrée avant la V2 : Outlook y est ajouté une fois (l'utilisateur peut l'en retirer ensuite).
    fun withV2Defaults(text: String): String =
        if (parse(text).contains(OUTLOOK_PACKAGE)) text else text.trimEnd() + "\n" + OUTLOOK_PACKAGE

    // Liste d'exclusions modifiable : un nom de paquet par ligne.
    fun parse(text: String): Set<String> = text.lines().map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("#") }.toSet()
}
