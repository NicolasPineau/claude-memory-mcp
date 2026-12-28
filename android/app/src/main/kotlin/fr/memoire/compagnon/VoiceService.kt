package fr.memoire.compagnon

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Toast

// Aucun lien n'ouvre directement le mode vocal de Claude (vérifié le 23/12/2026) : on ouvre une conversation neuve, puis ce
// service appuie sur le bouton. Il ne reçoit que les écrans de l'appli Claude, et n'agit que juste après un décroché.
// Si une mise à jour de Claude change le bouton, Claude s'ouvre quand même : il reste à toucher le micro.
class VoiceService : AccessibilityService() {
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val until = Prefs.voiceUntil(this)
        if (until == 0L) return
        if (System.currentTimeMillis() > until) { Prefs.setVoiceUntil(this, 0L); return }
        val button = find(rootInActiveWindow ?: return, 0) ?: return
        if (button.performAction(AccessibilityNodeInfo.ACTION_CLICK)) Prefs.setVoiceUntil(this, 0L)
    }

    override fun onInterrupt() = Unit

    // Libellé exact du bouton : un message de la conversation qui en parlerait ne doit pas être pris pour lui.
    private fun find(n: AccessibilityNodeInfo, depth: Int): AccessibilityNodeInfo? {
        if (depth > 60) return null
        if (listOf(n.contentDescription, n.text).any { it?.toString()?.trim()?.lowercase() in LABELS }) {
            var x: AccessibilityNodeInfo? = n
            repeat(4) { if (x?.isClickable == true && x?.isEnabled == true) return x; x = x?.parent }
        }
        for (i in 0 until n.childCount) n.getChild(i)?.let { c -> find(c, depth + 1)?.let { return it } }
        return null
    }

    companion object {
        const val CLAUDE = "com.anthropic.claude"
        private val LABELS = setOf("mode vocal", "utiliser le mode vocal", "voice mode", "use voice mode", "start voice mode", "démarrer le mode vocal", "parler à claude", "parler avec claude", "talk to claude", "talk with claude")

        fun enabled(c: Context) = Settings.Secure.getString(c.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES).orEmpty().contains(c.packageName + "/")

        fun openClaude(c: Context) {
            Prefs.setVoiceUntil(c, System.currentTimeMillis() + 20_000)
            val link = Intent(Intent.ACTION_VIEW, Uri.parse("https://claude.ai/new")).setPackage(CLAUDE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try { c.startActivity(link) } catch (e: Exception) {
                val app = c.packageManager.getLaunchIntentForPackage(CLAUDE)
                if (app != null) c.startActivity(app) else Toast.makeText(c, "L'appli Claude n'est pas installée.", Toast.LENGTH_LONG).show()
            }
        }
    }
}
