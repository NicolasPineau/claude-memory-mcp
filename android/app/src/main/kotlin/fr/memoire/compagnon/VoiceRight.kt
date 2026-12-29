package fr.memoire.compagnon

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat

// Android peut couper l'autorisation « Coach : mode vocal de Claude » sans rien dire (arrêt forcé, réinstallation, économie
// de batterie). Sans elle, Claude s'ouvre en texte au décroché : on prévient tout de suite, pas le jour d'un appel important.
// Vérifiée quand le service s'arrête, après une mise à jour, au démarrage, à l'ouverture de Coach et toutes les 15 min.
object VoiceRight {
    private const val CHANNEL = "autorisations"
    private const val TAG = "droit-vocal"
    private const val AGAIN_MS = 12 * 3600_000L // pas remise : nouveau rappel deux fois par jour au plus

    fun check(c: Context, cause: String = "") {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (VoiceService.enabled(c)) {
            nm.cancel(TAG, 4)
            if (Prefs.voiceWarnedAt(c) != 0L) Prefs.setVoiceWarnedAt(c, 0L)
            return
        }
        // Appels pas encore reliés sur ce téléphone : rien à réclamer.
        if (!Coach.configured(c) || Prefs.pushToken(c).isEmpty()) return
        if (System.currentTimeMillis() - Prefs.voiceWarnedAt(c) < AGAIN_MS) return
        if (Build.VERSION.SDK_INT >= 33 && c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Autorisations coupées", NotificationManager.IMPORTANCE_HIGH))
        val open = PendingIntent.getActivity(c, 4, Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val text = (if (cause.isEmpty()) "Android a coupé l'autorisation." else cause) + " Aux prochains appels, Claude s'ouvrirait en texte. Touche « Remettre », puis active « Coach : mode vocal de Claude »."
        nm.notify(TAG, 4, NotificationCompat.Builder(c, CHANNEL).setSmallIcon(R.drawable.ic_carte).setContentTitle("Le mode vocal de Claude est coupé").setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text)).setPriority(NotificationCompat.PRIORITY_HIGH).setColor(0xFF14213D.toInt())
            .setContentIntent(open).addAction(0, "Remettre", open).build())
        Prefs.setVoiceWarnedAt(c, System.currentTimeMillis())
    }
}
