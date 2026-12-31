package fr.memoire.compagnon

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.app.NotificationCompat
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import fr.memoire.compagnon.core.Config
import org.json.JSONObject
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class CoachApp : Application() {
    override fun onCreate() { super.onCreate(); Push.init(this); VoiceRight.observe(this) }
}

object Push {
    // Réglages Firebase donnés par le serveur : rien de personnel n'est écrit dans le dépôt public ni dans l'APK.
    @Synchronized fun init(c: Context): Boolean {
        if (FirebaseApp.getApps(c).isNotEmpty()) return true
        val j = try { JSONObject(Prefs.firebase(c)) } catch (e: Exception) { return false }
        return try {
            FirebaseApp.initializeApp(c, FirebaseOptions.Builder().setProjectId(j.getString("projectId")).setApplicationId(j.getString("appId"))
                .setApiKey(j.getString("apiKey")).setGcmSenderId(j.getString("senderId")).build())
            true
        } catch (e: Exception) { false }
    }

    // Relie ce téléphone à Firebase, hors du fil principal. Renvoie une phrase pour l'écran.
    fun connect(c: Context): String {
        val conf = Coach.call(c, "GET", "push").optJSONObject("firebase")?.toString() ?: return "Firebase n'est pas encore réglé dans l'admin : pas de sonnerie."
        val changed = Prefs.firebase(c).let { it.isNotEmpty() && it != conf }
        if (Prefs.firebase(c) != conf) { Prefs.setFirebase(c, conf); Prefs.setPushToken(c, "") }
        if (changed) return "Firebase a changé : ferme Coach, rouvre-le, puis vérifie de nouveau."
        if (!init(c)) return "Réglages Firebase illisibles."
        val token = try { Tasks.await(FirebaseMessaging.getInstance().token, 30, TimeUnit.SECONDS) } catch (e: Exception) { return "Google n'a pas répondu : pas de sonnerie pour l'instant (${e.cause?.message ?: e.message})." }
        send(c, token)
        return "La sonnerie est reliée." + SendKey.propose(c)
    }

    fun send(c: Context, token: String) {
        Coach.call(c, "POST", "jeton", JSONObject().put("jeton", token))
        Prefs.setPushToken(c, token); Prefs.setPushAt(c, System.currentTimeMillis())
    }
}

// Réveil par Google : « appel n° 12 » ou « message n° 34 ». Le contenu est lu sur le serveur, avec la clé de ce téléphone.
class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) { try { Push.send(applicationContext, token) } catch (e: Exception) { Prefs.setPushAt(applicationContext, 0L) } }

    override fun onMessageReceived(m: RemoteMessage) {
        val c = applicationContext
        val id = m.data["id"]?.toLongOrNull() ?: return
        when (m.data["type"]) {
            "appel" -> {
                // Sans réponse du serveur, on sonne quand même : mieux vaut un motif inconnu qu'un appel perdu.
                val j = try { Coach.call(c, "GET", "appel/$id") } catch (e: ApiError) { if (!e.offline) return; null }
                if (j != null && !j.optBoolean("sonne")) return
                Ring.start(c, id, j?.optString("motif").orEmpty().ifEmpty { "Un sujet t'attend dans Memory" }, j?.optInt("autres") ?: 0)
            }
            "message" -> try {
                val j = Coach.call(c, "GET", "message/$id")
                if (j.optBoolean("deja")) return
                // Message WhatsApp à valider, tout juste préparé : la demande d'empreinte s'ouvre seule, la notification reste discrète.
                val opened = j.optBoolean("ouvrir") && SendActivity.open(c, j.optLong("envoi"))
                if (Coach.showMessage(c, id, j, quiet = opened)) Coach.call(c, "POST", "message/$id/recu")
            } catch (e: ApiError) { return }
        }
    }
}

// Sonnerie : une notification d'appel insistante, et l'écran d'appel plein écran. Le son s'arrête avec la notification.
object Ring {
    const val CHANNEL = "appels"
    const val TAG = "appel"
    const val RING_MS = 45_000L

    private fun manager(c: Context) = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    // Écouteurs, casque ou enceinte connectés : la sonnerie y passe d'abord, le téléphone vibre seulement. Sans réponse au
    // bout de PHONE_AFTER_MS, il sonne aussi : des écouteurs oubliés dans une poche ne doivent pas faire rater un appel.
    private const val SILENT = "appels_ecouteurs"
    private const val PHONE_AFTER_MS = 15_000L
    private val handler = Handler(Looper.getMainLooper())
    private var player: MediaPlayer? = null
    private var focus: AudioFocusRequest? = null

    private fun headset(c: Context): AudioDeviceInfo? {
        val types = listOf(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET)
        return (c.getSystemService(Context.AUDIO_SERVICE) as AudioManager).getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull { it.type in types }
    }

    @Synchronized private fun playIn(c: Context, device: AudioDeviceInfo): Boolean {
        silence(c)
        val uri = RingtoneManager.getActualDefaultRingtoneUri(c, RingtoneManager.TYPE_RINGTONE) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE) ?: return false
        val p = MediaPlayer()
        return try {
            // Usage « média » : c'est lui qui va dans les écouteurs ; une sonnerie sortirait toujours aussi du téléphone.
            val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
            p.setAudioAttributes(attributes)
            p.setDataSource(c, uri)
            p.isLooping = true
            p.prepare()
            p.preferredDevice = device
            val f = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(attributes).build() // met la musique en pause
            (c.getSystemService(Context.AUDIO_SERVICE) as AudioManager).requestAudioFocus(f)
            focus = f
            p.start()
            player = p
            true
        } catch (e: Exception) { p.release(); false }
    }

    @Synchronized private fun silence(c: Context) {
        handler.removeCallbacksAndMessages(null)
        player?.let { try { it.stop() } catch (e: IllegalStateException) { /* déjà arrêté */ }; it.release() }
        player = null
        focus?.let { (c.getSystemService(Context.AUDIO_SERVICE) as AudioManager).abandonAudioFocusRequest(it) }
        focus = null
    }

    fun start(c: Context, id: Long, reason: String, others: Int) {
        // Il faut l'écran d'appel au premier plan pour qu'Android laisse jouer le son jusqu'au bout.
        val device = if (Settings.canDrawOverlays(c)) headset(c) else null
        val inEars = device != null && playIn(c, device)
        show(c, id, reason, others, if (inEars) SILENT else CHANNEL, RING_MS)
        if (inEars) handler.postDelayed({ silence(c); show(c, id, reason, others, CHANNEL, RING_MS - PHONE_AFTER_MS) }, PHONE_AFTER_MS)
        // Avec l'autorisation « par-dessus les autres applis », l'écran d'appel s'ouvre aussi quand le téléphone est utilisé.
        if (Settings.canDrawOverlays(c)) try { c.startActivity(screen(c, id, reason, others)) } catch (e: Exception) { return }
    }

    private fun screen(c: Context, id: Long, reason: String, others: Int) =
        Intent(c, CallActivity::class.java).putExtra("id", id).putExtra("reason", reason).putExtra("others", others).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun show(c: Context, id: Long, reason: String, others: Int, channel: String, ms: Long) {
        val nm = manager(c)
        nm.createNotificationChannel(NotificationChannel(SILENT, "Appels de Claude dans les écouteurs", NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(null, null)
            enableVibration(true); vibrationPattern = longArrayOf(0, 900, 700, 900, 700)
            lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
        })
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Appels de Claude", NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            enableVibration(true); vibrationPattern = longArrayOf(0, 900, 700, 900, 700)
            lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
        })
        val screen = screen(c, id, reason, others)
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val open = PendingIntent.getActivity(c, 1, screen, flags)
        val n = NotificationCompat.Builder(c, channel).setSmallIcon(R.drawable.ic_carte).setContentTitle("Claude").setContentText(reason)
            .setCategory(NotificationCompat.CATEGORY_CALL).setPriority(NotificationCompat.PRIORITY_MAX).setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true).setTimeoutAfter(ms).setContentIntent(open).setFullScreenIntent(open, true).setColor(0xFF14213D.toInt())
            .setDeleteIntent(receiver(c, id, reason, "manque"))
            .addAction(0, "Refuser", receiver(c, id, reason, "refuse"))
            .addAction(0, "Décrocher", PendingIntent.getActivity(c, 2, Intent(screen).putExtra("answer", true), flags)).build()
        n.flags = n.flags or android.app.Notification.FLAG_INSISTENT
        nm.notify(TAG, 2, n)
    }

    private fun receiver(c: Context, id: Long, reason: String, state: String): PendingIntent =
        PendingIntent.getBroadcast(c, state.hashCode(), Intent(c, CallReceiver::class.java).setAction(state).putExtra("id", id).putExtra("reason", reason), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    fun stop(c: Context) { silence(c); manager(c).cancel(TAG, 2) }

    fun tell(c: Context, id: Long, state: String) {
        try { Coach.call(c, "POST", "", JSONObject().put("id", id).put("etat", state), Config.callEndpoint(Prefs.url(c))) } catch (e: ApiError) { return }
    }

    fun missed(c: Context, reason: String) {
        val nm = manager(c)
        nm.createNotificationChannel(NotificationChannel("manques", "Appels manqués", NotificationManager.IMPORTANCE_DEFAULT))
        nm.notify("manque", 3, NotificationCompat.Builder(c, "manques").setSmallIcon(R.drawable.ic_carte).setContentTitle("Appel manqué de Claude").setContentText(reason)
            .setAutoCancel(true).setColor(0xFF14213D.toInt()).setContentIntent(PendingIntent.getActivity(c, 3, Intent(c, CoachActivity::class.java), PendingIntent.FLAG_IMMUTABLE)).build())
    }
}

// Refusé depuis la notification, ou sonnerie arrivée au bout (Android supprime la notification après RING_MS).
class CallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val c = context.applicationContext
        val state = intent.action ?: return
        val id = intent.getLongExtra("id", 0L)
        Ring.stop(c)
        CallActivity.close(id)
        if (state == "manque") Ring.missed(c, intent.getStringExtra("reason").orEmpty())
        val done = goAsync()
        thread { try { Ring.tell(c, id, state) } finally { done.finish() } }
    }
}
