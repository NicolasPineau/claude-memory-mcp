package fr.memoire.compagnon

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.database.ContentObserver
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.app.NotificationCompat
import fr.memoire.compagnon.core.Restore

// Android peut couper l'autorisation « Coach : mode vocal de Claude » sans rien dire (arrêt forcé, réinstallation, économie
// de batterie). Sans elle, Claude s'ouvre en texte au décroché : on prévient tout de suite, pas le jour d'un appel important.
// Avec le droit WRITE_SECURE_SETTINGS (donné une fois par adb, voir android/README.md), Coach la remet lui-même ; il ne
// prévient plus que s'il n'y arrive pas.
// Vérifiée dès qu'elle change, quand le service s'arrête, après une mise à jour, au démarrage, à l'ouverture de Coach et toutes les 15 min.
object VoiceRight {
    private const val CHANNEL = "autorisations"
    private const val TAG = "droit-vocal"
    private const val AGAIN_MS = 12 * 3600_000L // pas remise : nouveau rappel deux fois par jour au plus

    fun canRestore(c: Context) = c.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED

    private fun read(c: Context) = Settings.Secure.getString(c.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
    private fun write(c: Context, list: String) = Settings.Secure.putString(c.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, list)

    // Remet l'autorisation, sans toucher à celles des autres applis. `off` : la couper d'abord, pour relancer un service arrêté.
    @Synchronized fun restore(c: Context, off: Boolean = false): Boolean {
        if (!Prefs.voiceAuto(c) || !canRestore(c)) return false
        if (!off && VoiceService.enabled(c)) return true
        val times = Restore.allow(Prefs.voiceRestores(c), System.currentTimeMillis()) ?: return false
        return try {
            if (off) { write(c, Restore.without(read(c), c.packageName)); Thread.sleep(500) }
            write(c, Restore.with(read(c), c.packageName, ComponentName(c, VoiceService::class.java).flattenToString()))
            Settings.Secure.putInt(c.contentResolver, Settings.Secure.ACCESSIBILITY_ENABLED, 1)
            Prefs.setVoiceRestores(c, times)
            VoiceService.enabled(c)
        } catch (e: Exception) { false }
    }

    // Autorisation affichée comme donnée, mais service arrêté par le téléphone : relancé. Hors du fil principal.
    fun revive(c: Context) {
        if (!canRestore(c) || !VoiceService.enabled(c) || VoiceService.running()) return
        Thread.sleep(5000) // Coach vient peut-être de démarrer : Android n'a pas encore rebranché le service
        if (VoiceService.enabled(c) && !VoiceService.running()) restore(c, off = true)
    }

    // Tant que Coach tourne, une coupure est vue tout de suite (3 s, le temps que le téléphone ait fini).
    fun observe(c: Context) {
        val h = Handler(Looper.getMainLooper())
        val again = Runnable { check(c) }
        c.contentResolver.registerContentObserver(Settings.Secure.getUriFor(Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES), false, object : ContentObserver(h) {
            override fun onChange(selfChange: Boolean) { h.removeCallbacks(again); h.postDelayed(again, 3000) }
        })
        h.postDelayed(again, 3000)
    }

    fun check(c: Context, cause: String = "") {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (VoiceService.enabled(c) || restore(c)) {
            nm.cancel(TAG, 4)
            if (Prefs.voiceWarnedAt(c) != 0L) Prefs.setVoiceWarnedAt(c, 0L)
            return
        }
        if (canRestore(c) && !Prefs.voiceAuto(c)) return // remise coupée dans Réglages : choix de l'utilisateur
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
