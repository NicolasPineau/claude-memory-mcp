package fr.memoire.compagnon

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import fr.memoire.compagnon.core.Filters
import fr.memoire.compagnon.core.Message
import fr.memoire.compagnon.core.QueueRules
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// Réglages de l'appli. La clé d'appareil est chiffrée par une clé AES du Keystore Android (jamais en clair sur le disque).
object Prefs {
    private const val FILE = "compagnon"
    private const val ALIAS = "memory-device-key"

    private fun sp(c: Context) = c.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun url(c: Context): String = sp(c).getString("url", "") ?: ""

    fun key(c: Context): String {
        val enc = sp(c).getString("key_enc", null) ?: return ""
        return try { decrypt(enc) } catch (e: Exception) { "" }
    }

    fun saveDevice(c: Context, url: String, key: String) {
        sp(c).edit().putString("url", url.trimEnd('/')).putString("key_enc", encrypt(key)).putBoolean("revoked", false).apply()
    }

    fun revoked(c: Context) = sp(c).getBoolean("revoked", false)
    fun setRevoked(c: Context, v: Boolean) = sp(c).edit().putBoolean("revoked", v).apply()

    fun lastSent(c: Context) = sp(c).getLong("last_sent", 0L)
    fun setLastSent(c: Context, ms: Long) = sp(c).edit().putLong("last_sent", ms).apply()

    // Réglages Firebase reçus du serveur (publics), et jeton déjà transmis.
    fun firebase(c: Context): String = sp(c).getString("firebase", "") ?: ""
    fun setFirebase(c: Context, v: String) = sp(c).edit().putString("firebase", v).commit()
    fun pushToken(c: Context): String = sp(c).getString("push_token", "") ?: ""
    fun setPushToken(c: Context, v: String) = sp(c).edit().putString("push_token", v).commit()
    fun pushAt(c: Context) = sp(c).getLong("push_at", 0L)
    fun setPushAt(c: Context, ms: Long) = sp(c).edit().putLong("push_at", ms).apply()

    // Empreinte (ou code) demandée pour décrocher : activée par défaut ; la changer demande aussi l'empreinte.
    fun printToAnswer(c: Context) = sp(c).getBoolean("empreinte_appel", true)
    fun setPrintToAnswer(c: Context, v: Boolean) = sp(c).edit().putBoolean("empreinte_appel", v).commit()

    // Jusqu'à quand VoiceService peut appuyer sur « Mode vocal ».
    fun voiceUntil(c: Context) = sp(c).getLong("voice_until", 0L)
    fun setVoiceUntil(c: Context, ms: Long) = sp(c).edit().putLong("voice_until", ms).commit()

    fun voiceResult(c: Context): String = sp(c).getString("voice_result", "") ?: ""
    fun setVoiceResult(c: Context, v: String) { if (v != voiceResult(c)) sp(c).edit().putString("voice_result", v).apply() }

    // Dernier avertissement « mode vocal coupé » (VoiceRight) ; 0 : l'autorisation est là.
    fun voiceWarnedAt(c: Context) = sp(c).getLong("voice_warned_at", 0L)
    fun setVoiceWarnedAt(c: Context, ms: Long) = sp(c).edit().putLong("voice_warned_at", ms).apply()

    // Remettre l'autorisation toute seule (VoiceRight) : activé par défaut ; dates des dernières remises.
    fun voiceAuto(c: Context) = sp(c).getBoolean("voice_auto", true)
    fun setVoiceAuto(c: Context, v: Boolean) = sp(c).edit().putBoolean("voice_auto", v).commit()
    fun voiceRestores(c: Context): List<Long> = (sp(c).getString("voice_restores", "") ?: "").split(',').mapNotNull { it.toLongOrNull() }
    fun setVoiceRestores(c: Context, v: List<Long>) = sp(c).edit().putString("voice_restores", v.joinToString(",")).commit()

    // Titres des notifications WhatsApp à signaler au serveur (20 au plus).
    @Synchronized fun signals(c: Context): Set<String> = sp(c).getStringSet("signals", emptySet())!!.toSet()
    @Synchronized fun addSignal(c: Context, title: String) { sp(c).edit().putStringSet("signals", (signals(c) + title).toList().takeLast(20).toSet()).commit() }
    @Synchronized fun removeSignals(c: Context, sent: Set<String>) { sp(c).edit().putStringSet("signals", signals(c) - sent).commit() }

    fun lastError(c: Context) = sp(c).getString("last_error", "") ?: ""
    fun setLastError(c: Context, v: String) = sp(c).edit().putString("last_error", v).apply()

    // Dernier appel manqué déjà envoyé (date du journal d'appels) ; à la première installation : maintenant.
    fun lastCall(c: Context): Long {
        val v = sp(c).getLong("last_call", 0L)
        if (v == 0L) { val now = System.currentTimeMillis(); sp(c).edit().putLong("last_call", now).apply(); return now }
        return v
    }
    fun setLastCall(c: Context, ms: Long) = sp(c).edit().putLong("last_call", ms).apply()

    // Dernier SMS envoyé déjà transmis ; à la première exécution : maintenant (aucun ancien SMS n'est envoyé).
    fun lastSentSms(c: Context): Long {
        val v = sp(c).getLong("last_sent_sms", 0L)
        if (v == 0L) { val now = System.currentTimeMillis(); setLastSentSms(c, now); return now }
        return v
    }
    fun setLastSentSms(c: Context, ms: Long) = sp(c).edit().putLong("last_sent_sms", ms).apply()

    fun exclusionsText(c: Context): String {
        val saved = sp(c).getString("exclusions", null) ?: return Filters.DEFAULT_EXCLUDED.sorted().joinToString("\n")
        // Liste enregistrée avant la V2 : Outlook y est ajouté une seule fois.
        if (sp(c).getBoolean("exclusions_v2", false)) return saved
        val v2 = Filters.withV2Defaults(saved)
        sp(c).edit().putString("exclusions", v2).putBoolean("exclusions_v2", true).apply()
        return v2
    }
    fun setExclusions(c: Context, text: String) = sp(c).edit().putString("exclusions", text).putBoolean("exclusions_v2", true).apply()
    fun exclusions(c: Context): Set<String> = Filters.parse(exclusionsText(c))

    private fun secretKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return gen.generateKey()
    }

    private fun encrypt(text: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val out = cipher.iv + cipher.doFinal(text.toByteArray())
        return Base64.encodeToString(out, Base64.NO_WRAP)
    }

    private fun decrypt(b64: String): String {
        val all = Base64.decode(b64, Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, all, 0, 12))
        return String(cipher.doFinal(all, 12, all.size - 12))
    }
}

// File d'attente locale (fichier texte, une ligne par message : « <date d'ajout>\t<json> »). Un message n'en sort qu'après
// un 200 du Worker (ou un refus définitif), et au bout de 7 jours au plus.
object OutQueue {
    private val lock = Any()
    private fun file(c: Context) = File(c.filesDir, "file-envoi.txt")

    data class Item(val addedAt: Long, val json: String) {
        fun line() = "$addedAt\t$json"
    }

    fun add(c: Context, messages: List<Message>) {
        if (messages.isEmpty()) return
        val now = System.currentTimeMillis()
        synchronized(lock) { file(c).appendText(messages.joinToString("") { Item(now, it.toJson()).line() + "\n" }) }
    }

    fun all(c: Context): List<Item> = synchronized(lock) {
        val f = file(c)
        if (!f.exists()) return emptyList()
        f.readLines().mapNotNull { l -> l.indexOf('\t').takeIf { it > 0 }?.let { Item(l.substring(0, it).toLongOrNull() ?: 0L, l.substring(it + 1)) } }
    }

    // Retire des éléments envoyés ou abandonnés, et ceux de plus de 7 jours.
    fun remove(c: Context, done: Collection<Item>) = synchronized(lock) {
        val gone = done.map { it.line() }.toHashSet()
        val now = System.currentTimeMillis()
        val keep = all(c).filter { it.line() !in gone && !QueueRules.expired(it.addedAt, now) }
        file(c).writeText(keep.joinToString("") { it.line() + "\n" })
    }

    fun size(c: Context) = all(c).size
}
