package fr.memoire.compagnon

import android.content.ComponentName
import android.content.Context
import android.service.notification.NotificationListenerService
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import fr.memoire.compagnon.core.Config
import fr.memoire.compagnon.core.Json
import fr.memoire.compagnon.core.Outcome
import fr.memoire.compagnon.core.QueueRules
import fr.memoire.compagnon.core.Responses
import fr.memoire.compagnon.core.Signal
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

// Envoi de la file au Worker : à la réception si le réseau est là, sinon toutes les 15 min (WorkManager), avec reprise à
// délai croissant (WorkManager plafonne à 5 h). Appels manqués et SMS envoyés lus à chaque passage.
class SyncWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        val c = applicationContext
        VoiceRight.check(c)
        VoiceRight.revive(c)
        missedCalls(c)
        sentSms(c)
        rebind(c)
        val told = signal(c)
        Coach.sync(c)
        return when (flush(c)) {
            Outcome.RETRY -> Result.retry()
            else -> if (told) Result.success() else Result.retry()
        }
    }

    companion object {
        private val NET = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        fun schedule(c: Context) {
            val req = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES).setConstraints(NET)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES).build()
            WorkManager.getInstance(c).enqueueUniquePeriodicWork("envoi-periodique", ExistingPeriodicWorkPolicy.KEEP, req)
        }

        fun now(c: Context) {
            val req = OneTimeWorkRequestBuilder<SyncWorker>().setConstraints(NET)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES).build()
            WorkManager.getInstance(c).enqueueUniqueWork("envoi-immediat", ExistingWorkPolicy.REPLACE, req)
        }

        // Autorisation donnée mais service débranché (arrêt par le téléphone) : demande à Android de le rebrancher.
        private fun rebind(c: Context) {
            if (NotificationService.listening) return
            try { NotificationListenerService.requestRebind(ComponentName(c, NotificationService::class.java)) } catch (e: Exception) { return }
            Thread.sleep(3000)
        }

        // Dit au serveur que l'appli écoute les notifications, et qui vient d'écrire sur WhatsApp. Renvoie false à réessayer.
        fun signal(c: Context): Boolean {
            val url = Prefs.url(c)
            val key = Prefs.key(c)
            if (!Config.valid(url, key) || Prefs.revoked(c)) return true
            val titles = Prefs.signals(c)
            val status = try { post(Config.signalEndpoint(url), key, Signal.body(NotificationService.listening, titles)) } catch (e: Exception) { -1 }
            return when (Responses.outcome(status)) {
                Outcome.RETRY -> status == 404 // serveur pas encore à jour : rien à réessayer
                else -> { Prefs.removeSignals(c, titles); true }
            }
        }

        // Envoie toute la file par lots ; renvoie le résultat le plus grave (RETRY ou REVOKED arrêtent l'envoi).
        fun flush(c: Context): Outcome {
            val url = Prefs.url(c)
            val key = Prefs.key(c)
            if (!Config.valid(url, key) || Prefs.revoked(c)) return Outcome.DONE
            OutQueue.remove(c, emptyList()) // purge des messages de plus de 7 jours
            val items = OutQueue.all(c)
            if (items.isEmpty()) return Outcome.DONE
            val byJson = items.groupBy { it.json }
            for (batch in QueueRules.batches(items.map { it.json })) {
                val status = try { post(Config.endpoint(url), key, Json.batch(batch)) } catch (e: Exception) { Prefs.setLastError(c, e.javaClass.simpleName); -1 }
                when (Responses.outcome(status)) {
                    Outcome.DONE -> { OutQueue.remove(c, batch.flatMap { byJson[it].orEmpty() }); Prefs.setLastSent(c, System.currentTimeMillis()); Prefs.setLastError(c, "") }
                    Outcome.DROP -> { OutQueue.remove(c, batch.flatMap { byJson[it].orEmpty() }); Prefs.setLastError(c, "lot refusé (HTTP $status)") }
                    Outcome.REVOKED -> { Prefs.setRevoked(c, true); Prefs.setLastError(c, "clé refusée (401) : crée une nouvelle clé dans /admin"); return Outcome.REVOKED }
                    Outcome.RETRY -> { if (status > 0) Prefs.setLastError(c, "HTTP $status, nouvel essai plus tard"); return Outcome.RETRY }
                }
            }
            return Outcome.DONE
        }

        private fun post(endpoint: String, key: String, body: String): Int {
            val conn = URL(endpoint).openConnection() as HttpURLConnection
            try {
                conn.requestMethod = "POST"
                conn.connectTimeout = 20_000
                conn.readTimeout = 30_000
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                conn.setRequestProperty("Authorization", "Bearer $key") // jamais dans l'URL
                conn.outputStream.use { it.write(body.toByteArray()) }
                return conn.responseCode
            } finally {
                conn.disconnect()
            }
        }
    }
}
