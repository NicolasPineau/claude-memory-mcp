package fr.memoire.compagnon

import android.app.Notification
import android.database.ContentObserver
import android.net.Uri
import android.os.Handler
import android.os.HandlerThread
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import fr.memoire.compagnon.core.Convert
import fr.memoire.compagnon.core.Filters

// Notifications de toutes les applis, sauf les exclusions (ntfy, WhatsApp, Gmail, SMS, téléphone, banques, liste modifiable)
// et celles qui contiennent un code de validation. V2 : Outlook exclu par défaut (plus de canal pro).
// Ce service reste actif : il sert aussi à repérer un SMS envoyé dès que la boîte SMS change (sinon, toutes les 15 min).
class NotificationService : NotificationListenerService() {
    private var thread: HandlerThread? = null
    private var observer: ContentObserver? = null

    override fun onListenerConnected() {
        if (observer != null) return
        val t = HandlerThread("sms-envoyes").apply { start() }
        val o = object : ContentObserver(Handler(t.looper)) {
            override fun onChange(selfChange: Boolean) {
                if (sentSms(applicationContext).isNotEmpty()) SyncWorker.now(applicationContext)
            }
        }
        try {
            contentResolver.registerContentObserver(Uri.parse("content://sms"), true, o)
            thread = t; observer = o
        } catch (e: Exception) { t.quitSafely() } // l'envoi périodique prend le relais
    }

    override fun onListenerDisconnected() = stopObserver()

    override fun onDestroy() { stopObserver(); super.onDestroy() }

    private fun stopObserver() {
        observer?.let { contentResolver.unregisterContentObserver(it) }
        thread?.quitSafely()
        observer = null; thread = null
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val n = sbn.notification ?: return
        val pkg = sbn.packageName ?: return
        if (sbn.isOngoing || (n.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return
        if (n.category == Notification.CATEGORY_PROGRESS || n.category == Notification.CATEGORY_TRANSPORT || n.category == Notification.CATEGORY_SERVICE) return
        if (Filters.isExcluded(pkg, Prefs.exclusions(this), packageName)) return
        val ex = n.extras ?: return
        val title = ex.getCharSequence(Notification.EXTRA_TITLE)?.toString()
        val text = ex.getCharSequence(Notification.EXTRA_TEXT)?.toString()
        val big = ex.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()
        if (Filters.containsValidationCode(listOfNotNull(title, text, big).joinToString(" "))) return
        val label = try { packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString() } catch (e: Exception) { pkg }
        val msg = Convert.fromNotification(pkg, label, title, text, big, sbn.postTime) ?: return
        OutQueue.add(this, listOf(msg))
        SyncWorker.now(this)
    }
}
