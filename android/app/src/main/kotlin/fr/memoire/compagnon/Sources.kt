package fr.memoire.compagnon

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.CallLog
import android.provider.ContactsContract
import android.provider.Telephony
import fr.memoire.compagnon.core.Convert
import fr.memoire.compagnon.core.Filters
import fr.memoire.compagnon.core.Message

// Nom d'un contact du téléphone pour un numéro (permission READ_CONTACTS), sinon null.
fun contactName(c: Context, number: String): String? {
    if (number.isBlank() || c.checkSelfPermission(android.Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) return null
    val uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(number))
    return try {
        c.contentResolver.query(uri, arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
    } catch (e: Exception) { null }
}

// SMS reçus : un message par expéditeur (les SMS longs arrivent en plusieurs morceaux).
class SmsReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val parts = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        val out = parts.groupBy { it.displayOriginatingAddress ?: it.originatingAddress ?: "" }.mapNotNull { (address, list) ->
            val body = list.joinToString("") { it.displayMessageBody ?: it.messageBody ?: "" }
            if (Filters.containsValidationCode(body)) null // codes de validation : jamais envoyés
            else Convert.fromSms(address, body, list.first().timestampMillis, contactName(context, address))
        }
        OutQueue.add(context, out)
        SyncWorker.now(context)
    }
}

// Appels manqués du journal d'appels depuis le dernier envoi (lus par le SyncWorker).
fun missedCalls(c: Context): List<Message> {
    if (c.checkSelfPermission(android.Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) return emptyList()
    val since = Prefs.lastCall(c)
    val out = mutableListOf<Message>()
    var last = since
    try {
        c.contentResolver.query(
            CallLog.Calls.CONTENT_URI, arrayOf(CallLog.Calls.NUMBER, CallLog.Calls.DATE, CallLog.Calls.CACHED_NAME),
            "${CallLog.Calls.TYPE} = ? AND ${CallLog.Calls.DATE} > ?", arrayOf(CallLog.Calls.MISSED_TYPE.toString(), since.toString()), "${CallLog.Calls.DATE} ASC",
        )?.use { cur ->
            while (cur.moveToNext()) {
                val number = cur.getString(0) ?: ""
                val date = cur.getLong(1)
                out += Convert.fromMissedCall(number, date, cur.getString(2) ?: contactName(c, number))
                if (date > last) last = date
            }
        }
    } catch (e: Exception) { return emptyList() }
    OutQueue.add(c, out)
    if (last > since) Prefs.setLastCall(c, last)
    return out
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) SyncWorker.schedule(context)
    }
}
