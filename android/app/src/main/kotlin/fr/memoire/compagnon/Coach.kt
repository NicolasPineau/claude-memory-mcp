package fr.memoire.compagnon

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import fr.memoire.compagnon.core.Config
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import kotlin.concurrent.thread

data class Card(
    val key: String, val type: String, val id: Long, val title: String, val detail: String, val project: String,
    val level: String, val label: String, val whenText: String, val next: String, val repeats: Int, val muted: Boolean,
)
data class Draft(val id: Long, val name: String, val text: String, val link: String)
data class Now(val urgent: List<Card>, val today: List<Card>, val late: List<Card>, val drafts: List<Draft>, val reports: List<String>)
data class Note(val id: Long, val text: String, val result: String)

// Échec expliqué en français, affiché tel quel.
class ApiError(message: String, val offline: Boolean = false) : Exception(message)

// Partie « Coach » : lit les tâches et agit dessus par /app/*. Toutes les décisions restent sur le serveur.
object Coach {
    private const val CHANNEL = "cartes"

    fun configured(c: Context) = Config.valid(Prefs.url(c), Prefs.key(c)) && !Prefs.revoked(c)

    // Appel au serveur. À lancer hors du fil principal.
    fun call(c: Context, method: String, path: String, body: JSONObject? = null, endpoint: String = Config.appEndpoint(Prefs.url(c), path)): JSONObject {
        if (!configured(c)) throw ApiError("Relie d'abord ce téléphone à Memory, dans Réglages.")
        val conn = URL(endpoint).openConnection() as HttpURLConnection
        val status: Int
        val text: String
        try {
            conn.requestMethod = method
            conn.connectTimeout = 15_000
            conn.readTimeout = 45_000 // une note attend la réponse de l'IA
            conn.setRequestProperty("Authorization", "Bearer " + Prefs.key(c))
            if (body != null) {
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                conn.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            status = conn.responseCode
            text = (if (status < 400) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() }.orEmpty()
        } catch (e: java.io.IOException) {
            throw ApiError("Pas de connexion à Memory.", offline = true)
        } finally {
            conn.disconnect()
        }
        val json = try { JSONObject(text) } catch (e: Exception) { JSONObject() }
        if (status == 200) return json
        throw ApiError(
            when (status) {
                401 -> "Clé refusée : relie de nouveau ce téléphone, dans Réglages."
                403 -> "Coach n'est pas autorisé sur ce téléphone. Dans l'admin de Memory : Canaux, Connexions, Appareils, coche « Coach »."
                else -> json.optString("erreur").ifEmpty { "Memory a répondu $status." }
            },
            offline = status >= 500 || status == 429,
        )
    }

    private fun <T> JSONArray?.items(f: (JSONObject) -> T): List<T> = if (this == null) emptyList() else (0 until length()).map { f(getJSONObject(it)) }

    private fun card(o: JSONObject) = Card(
        o.getString("cle"), o.getString("type"), o.getLong("id"), o.getString("titre"), o.optString("detail"), o.optString("projet"),
        o.optString("niveau"), o.optString("libelle"), o.optString("quand"), o.optString("relance"), o.optInt("relances"), o.optBoolean("sourdine"),
    )

    fun now(c: Context): Now {
        val j = call(c, "GET", "maintenant")
        val now = Now(
            j.optJSONArray("urgent").items(::card), j.optJSONArray("aujourdhui").items(::card), j.optJSONArray("retard").items(::card),
            j.optJSONArray("envois").items { Draft(it.getLong("id"), it.getString("nom"), it.getString("texte"), it.getString("lien")) },
            j.optJSONArray("reports").let { a -> if (a == null) emptyList() else (0 until a.length()).map { a.getString(it) } },
        )
        showCards(c, now)
        // Message envoyé, retiré, corrigé ou expiré : sa notification n'a plus lieu d'être.
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val waiting = now.drafts.map { SendActivity.tag(it.id) }.toSet()
        nm.activeNotifications.filter { it.tag?.startsWith("envoi-") == true && it.tag !in waiting }.forEach { nm.cancel(it.tag, it.id) }
        return now
    }

    // Renvoie le message du serveur (nouvelle date d'une tâche repoussée), ou "".
    fun act(c: Context, card: Card, action: String, choice: Int? = null): String = act(c, card.type, card.id, action, choice)

    fun act(c: Context, type: String, id: Long, action: String, choice: Int? = null): String =
        call(c, "POST", "$type/$id/$action", choice?.let { JSONObject().put("choix", it) }).optString("message")

    fun dropDraft(c: Context, id: Long): String = call(c, "POST", "envoi/$id/annuler").optString("message")

    fun notes(c: Context): List<Note> = call(c, "GET", "notes").optJSONArray("notes").items(::note)
    fun cancel(c: Context, id: Long) { call(c, "DELETE", "note/$id") }
    private fun note(o: JSONObject) = Note(o.getLong("id"), o.optString("texte"), o.optString("resultat"))

    // ---------------------------------------------------------------- notes dictées : gardées sur le téléphone jusqu'à la réponse
    private val lock = Any()
    private val sending = Any()
    private fun file(c: Context) = File(c.filesDir, "notes-en-attente.txt")
    private fun waiting(c: Context): List<JSONObject> = synchronized(lock) {
        if (!file(c).exists()) emptyList() else file(c).readLines().mapNotNull { try { JSONObject(it) } catch (e: Exception) { null } }
    }
    fun waitingCount(c: Context) = waiting(c).size

    fun keep(c: Context, text: String): String {
        val key = UUID.randomUUID().toString()
        synchronized(lock) { file(c).appendText(JSONObject().put("cle", key).put("texte", text.take(4000)).toString() + "\n") }
        return key
    }

    // Envoie les notes en attente ; renvoie la note `key` telle que le serveur l'a rangée. Une note refusée pour de bon
    // reste sur le téléphone : rien n'est jamais effacé sans réponse positive.
    fun flush(c: Context, key: String? = null): Note? = synchronized(sending) {
        var mine: Note? = null
        for (o in waiting(c)) {
            val r = call(c, "POST", "note", o)
            if (o.getString("cle") == key) mine = note(r.getJSONObject("note"))
            synchronized(lock) { file(c).writeText(waiting(c).filter { it.getString("cle") != o.getString("cle") }.joinToString("") { it.toString() + "\n" }) }
        }
        mine
    }

    // Passage périodique (SyncWorker) : notes en attente, puis cartes à jour.
    fun sync(c: Context) {
        if (!configured(c)) return
        try { flush(c) } catch (e: ApiError) { return }
        try { now(c); if (System.currentTimeMillis() - Prefs.pushAt(c) > 6 * 3600_000L) Push.connect(c) } catch (e: Exception) { return }
    }

    // ---------------------------------------------------------------- cartes de notification : une par élément urgent
    private fun showCards(c: Context, now: Now) {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        // Mise à jour silencieuse : le son vient avec le message poussé par le serveur (showMessage).
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Tâches et alertes", NotificationManager.IMPORTANCE_LOW))
        val active = nm.activeNotifications.filter { it.tag != null && (it.tag.startsWith("tache-") || it.tag.startsWith("alerte-")) }
        val keys = now.urgent.map { it.key }.toSet()
        active.filter { it.tag !in keys }.forEach { nm.cancel(it.tag, it.id) }
        if (Build.VERSION.SDK_INT >= 33 && c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        for (card in now.urgent.take(8)) {
            val channel = active.firstOrNull { it.tag == card.key }?.notification?.channelId ?: CHANNEL
            nm.notify(card.key, 1, build(c, channel, card.key, card.title, subtitle(card)).setOnlyAlertOnce(true).build())
        }
    }

    private fun build(c: Context, channel: String, key: String, title: String, text: String, link: String = "", draft: Long = 0): NotificationCompat.Builder {
        // Un envoi à valider ouvre directement la demande d'empreinte.
        val open = if (draft > 0 && SendActivity.supported) SendActivity.intent(c, draft) else if (key.isEmpty() && link.startsWith("https://")) Intent(Intent.ACTION_VIEW, Uri.parse(if (link.contains("/e/") && !link.contains("#")) "$link#a" else link)) else Intent(c, CoachActivity::class.java)
        val b = NotificationCompat.Builder(c, channel).setSmallIcon(R.drawable.ic_carte).setContentTitle(title).setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text)).setColor(0xFF14213D.toInt()).setAutoCancel(key.isEmpty())
            .setContentIntent(PendingIntent.getActivity(c, (key + link).hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
        val (type, id) = key.split("-").takeIf { it.size == 2 } ?: listOf("", "")
        if (type == "tache") b.addAction(0, "Fait", action(c, type, id, "fait")).addAction(0, "Vu", action(c, type, id, "vu"))
        if (type == "alerte") b.addAction(0, "Réglé", action(c, type, id, "traite"))
        return b
    }

    // Notification poussée par le serveur. Renvoie false si Android empêche de l'afficher : le serveur passe alors par ntfy.
    fun showMessage(c: Context, id: Long, m: JSONObject, quiet: Boolean = false): Boolean {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(NotificationChannel("messages", "Alertes et rappels", NotificationManager.IMPORTANCE_HIGH))
        nm.createNotificationChannel(NotificationChannel("urgent", "Urgent", NotificationManager.IMPORTANCE_HIGH).apply {
            setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM), AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build())
            enableVibration(true)
        })
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Tâches et alertes", NotificationManager.IMPORTANCE_LOW))
        val channel = if (quiet) CHANNEL else if (m.optInt("priorite") >= 5) "urgent" else "messages"
        if (!nm.areNotificationsEnabled() || nm.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE) return false
        val key = m.optString("cle")
        val draft = m.optLong("envoi")
        nm.notify(if (draft > 0) SendActivity.tag(draft) else key.ifEmpty { "message-$id" }, 1, build(c, channel, key, m.optString("titre"), m.optString("texte"), m.optString("lien"), draft).build())
        return true
    }

    // Issue d'un envoi, quand l'écran s'est déjà refermé.
    fun tell(c: Context, tag: String, title: String, text: String) {
        val nm = c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.createNotificationChannel(NotificationChannel("messages", "Alertes et rappels", NotificationManager.IMPORTANCE_HIGH))
        nm.notify(tag, 1, build(c, "messages", "", title, text).build())
    }

    fun subtitle(card: Card) = listOf(card.whenText, card.next, if (card.repeats > 1) "relancée ${card.repeats} fois" else "").filter { it.isNotEmpty() }.joinToString(". ")

    private fun action(c: Context, type: String, id: String, action: String): PendingIntent =
        PendingIntent.getBroadcast(c, 0, Intent(c, CardReceiver::class.java).setData(Uri.parse("coach:$type/$id/$action")).putExtra("key", "$type-$id"), PendingIntent.FLAG_IMMUTABLE)
}

// Bouton d'une carte dans le volet de notifications. La carte ne disparaît que si le serveur a accepté.
class CardReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val (type, id, action) = intent.data?.schemeSpecificPart?.split("/")?.takeIf { it.size == 3 } ?: return
        val done = goAsync()
        val c = context.applicationContext
        thread {
            try {
                Coach.act(c, type, id.toLong(), action)
                (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(intent.getStringExtra("key"), 1)
            } catch (e: Exception) {
                android.os.Handler(c.mainLooper).post { android.widget.Toast.makeText(c, e.message ?: "Échec", android.widget.Toast.LENGTH_LONG).show() }
            } finally { done.finish() }
        }
    }
}
