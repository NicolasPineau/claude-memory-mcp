package fr.memoire.compagnon

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Toast
import fr.memoire.compagnon.core.Restore

// Aucun lien n'ouvre directement le mode vocal de Claude (vérifié le 23/12/2026) : on ouvre une conversation neuve, puis ce
// service appuie sur le bouton. Il ne reçoit que les écrans de l'appli Claude, et n'agit que juste après un décroché.
// Si une mise à jour de Claude change le bouton, Claude s'ouvre quand même : il reste à toucher le micro.
class VoiceService : AccessibilityService() {
    private val handler = Handler(Looper.getMainLooper())

    // Remise au moment du décroché : le service se branche après la demande, il prend le relais ici.
    override fun onServiceConnected() { current = this; VoiceRight.check(applicationContext); if (Prefs.voiceUntil(this) != 0L) watch() }
    override fun onUnbind(intent: Intent?): Boolean {
        current = null
        handler.removeCallbacksAndMessages(null)
        val c = applicationContext
        handler.postDelayed({ VoiceRight.check(c) }, 3000) // le temps qu'Android enregistre la coupure
        return super.onUnbind(intent)
    }
    override fun onInterrupt() = Unit
    override fun onAccessibilityEvent(event: AccessibilityEvent?) = attempt()

    // L'écran peut finir de se charger sans prévenir : on regarde aussi toutes les 100 ms, jusqu'au bout des 20 s.
    private fun watch() {
        handler.removeCallbacksAndMessages(null)
        attempt()
        if (Prefs.voiceUntil(this) != 0L) handler.postDelayed({ watch() }, 100)
    }

    private fun attempt() {
        val until = Prefs.voiceUntil(this)
        if (until == 0L) return
        if (System.currentTimeMillis() > until) { Prefs.setVoiceUntil(this, 0L); return }
        val root = rootInActiveWindow ?: return
        if (root.packageName?.toString() != CLAUDE) return
        val names = sortedSetOf<String>()
        val button = find(root, 0, names) ?: run { Prefs.setVoiceResult(this, "Claude ouvert, mais bouton du mode vocal pas trouvé. Boutons vus : " + names.joinToString(", ").take(600)); return }
        if (button.performAction(AccessibilityNodeInfo.ACTION_CLICK)) { Prefs.setVoiceUntil(this, 0L); Prefs.setVoiceResult(this, String.format(java.util.Locale.FRANCE, "mode vocal lancé en %.1f s.", (System.currentTimeMillis() - until + WAIT_MS) / 1000.0)) }
        else Prefs.setVoiceResult(this, "Bouton du mode vocal trouvé, mais Android a refusé l'appui.")
    }

    // Seul le nom d'un bouton compte, jamais le texte d'un message qui parlerait du mode vocal. `names` : noms de boutons vus,
    // gardés sur le téléphone pour l'écran Réglages.
    private fun find(n: AccessibilityNodeInfo, depth: Int, names: MutableSet<String>): AccessibilityNodeInfo? {
        if (depth > 60) return null
        val name = n.contentDescription?.toString()?.trim().orEmpty().ifEmpty { if (n.isClickable) n.text?.toString()?.trim().orEmpty() else "" }
        if (name.isNotEmpty() && name.length <= 40) {
            var x: AccessibilityNodeInfo? = n
            repeat(4) {
                if (x?.isClickable == true && x?.isEnabled == true) {
                    if (names.size < 40) names += name
                    if (isVoice(name)) return x
                    return@repeat
                }
                x = x?.parent
            }
        }
        for (i in 0 until n.childCount) n.getChild(i)?.let { c -> find(c, depth + 1, names)?.let { return it } }
        return null
    }

    companion object {
        const val CLAUDE = "com.anthropic.claude"
        private const val WAIT_MS = 20_000L
        private var current: VoiceService? = null

        // « Mode vocal », « Voice mode », « Démarrer une conversation vocale »… mais pas la dictée.
        private fun isVoice(name: String): Boolean {
            val s = name.lowercase()
            return ("vocal" in s || "voice" in s || s == "parler à claude" || s == "talk to claude") && listOf("dict", "saisie", "input", "message", "note", "quitter", "exit", "stop", "arrêter", "end").none { it in s }
        }

        fun enabled(c: Context) = Restore.has(Settings.Secure.getString(c.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES), c.packageName)
        fun running() = current != null

        fun openClaude(c: Context) {
            Prefs.setVoiceUntil(c, System.currentTimeMillis() + WAIT_MS)
            VoiceRight.restore(c)
            Prefs.setVoiceResult(c, if (!enabled(c)) "L'autorisation « mode vocal de Claude » est coupée." else if (current == null) "Autorisation donnée, mais Android n'a pas lancé le service : coupe-la et remets-la." else "Claude demandé, pas encore affiché.")
            val link = Intent(Intent.ACTION_VIEW, Uri.parse("https://claude.ai/new")).setPackage(CLAUDE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try { c.startActivity(link) } catch (e: Exception) {
                val app = c.packageManager.getLaunchIntentForPackage(CLAUDE)
                if (app != null) c.startActivity(app) else Toast.makeText(c, "L'appli Claude n'est pas installée.", Toast.LENGTH_LONG).show()
            }
            current?.watch()
        }
    }
}
