package fr.memoire.compagnon

import android.content.Context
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
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit

// Envoi de la file au Worker : à la réception si le réseau est là, sinon toutes les 15 min (WorkManager), avec reprise à
// délai croissant (WorkManager plafonne à 5 h). Appels manqués et SMS envoyés lus à chaque passage.
class SyncWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        val c = applicationContext
        missedCalls(c)
        sentSms(c)
        return when (flush(c)) {
            Outcome.RETRY -> Result.retry()
            else -> Result.success()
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
