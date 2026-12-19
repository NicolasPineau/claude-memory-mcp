package fr.memoire.compagnon

import android.Manifest
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import fr.memoire.compagnon.core.Config
import java.text.DateFormat
import java.util.Date
import kotlin.concurrent.thread

// Écran unique : adresse du Worker, clé d'appareil (QR code affiché par /admin), état des permissions, dernier envoi, exclusions.
class MainActivity : ComponentActivity() {
    private lateinit var url: EditText
    private lateinit var key: EditText
    private lateinit var status: TextView
    private lateinit var exclusions: EditText

    private val perms = arrayOf(Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_SMS, Manifest.permission.READ_CALL_LOG, Manifest.permission.READ_CONTACTS)
    private val askPerms = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { refresh() }
    private val scan = registerForActivityResult(ScanContract()) { r ->
        val d = r.contents?.let { Config.parseQr(it) }
        if (d == null) toast("QR code non reconnu") else { url.setText(d.url); key.setText(d.key); save() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (16 * resources.displayMetrics.density).toInt()
        val col = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(pad, pad, pad, pad) }
        fun label(t: String) = TextView(this).apply { text = t; setPadding(0, pad / 2, 0, 0) }
        fun button(t: String, f: () -> Unit) = Button(this).apply { text = t; setOnClickListener { f() } }

        status = TextView(this)
        url = EditText(this).apply { hint = "https://memory.….workers.dev"; inputType = InputType.TYPE_TEXT_VARIATION_URI; setText(Prefs.url(this@MainActivity)) }
        key = EditText(this).apply { hint = "clé d'appareil (64 caractères)"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD }
        exclusions = EditText(this).apply { setText(Prefs.exclusionsText(this@MainActivity)); minLines = 6 }

        col.addView(TextView(this).apply { text = "Memory compagnon"; textSize = 22f })
        col.addView(status)
        col.addView(button("Scanner le QR code de /admin") { scan.launch(ScanOptions().setPrompt("QR code de la clé d'appareil").setBeepEnabled(false).setOrientationLocked(false)) })
        col.addView(label("Adresse du Worker")); col.addView(url)
        col.addView(label("Clé d'appareil (laisser vide pour garder l'actuelle)")); col.addView(key)
        col.addView(button("Enregistrer") { save() })
        col.addView(button("Autoriser SMS, journal d'appels, contacts") { askPerms.launch(perms) })
        col.addView(button("Accès aux notifications") { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) })
        col.addView(button("Ne pas optimiser la batterie") { batteryExemption() })
        col.addView(button("Envoyer maintenant") { thread { missedCalls(this); SyncWorker.flush(this); runOnUiThread { refresh() } } })
        col.addView(label("Exclusions : un nom de paquet par ligne (ntfy, applis déjà couvertes, banques…)")); col.addView(exclusions)
        col.addView(button("Enregistrer les exclusions") { Prefs.setExclusions(this, exclusions.text.toString()); toast("Exclusions enregistrées") })
        setContentView(ScrollView(this).apply { addView(col) })
        SyncWorker.schedule(this)
    }

    override fun onResume() {
        super.onResume()
        refresh()
    }

    private fun save() {
        val u = url.text.toString().trim().trimEnd('/')
        val k = key.text.toString().trim().lowercase().ifEmpty { Prefs.key(this) }
        if (!Config.valid(u, k)) { toast("Adresse https:// et clé de 64 caractères attendues"); return }
        Prefs.saveDevice(this, u, k)
        key.setText("")
        toast("Enregistré")
        SyncWorker.schedule(this)
        SyncWorker.now(this)
        refresh()
    }

    private fun notificationAccess(): Boolean {
        val flat = Settings.Secure.getString(contentResolver, "enabled_notification_listeners") ?: return false
        return flat.split(":").any { ComponentName.unflattenFromString(it)?.packageName == packageName }
    }

    private fun batteryExemption() {
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        if (pm.isIgnoringBatteryOptimizations(packageName)) { toast("Déjà exclue de l'optimisation"); return }
        startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
    }

    private fun refresh() {
        val ok = { p: String -> checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED }
        val last = Prefs.lastSent(this)
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        val lines = mutableListOf(
            "Configuration : " + if (Config.valid(Prefs.url(this), Prefs.key(this))) "ok" else "à faire (scanner le QR code)",
            "SMS : " + yes(ok(Manifest.permission.RECEIVE_SMS) && ok(Manifest.permission.READ_SMS)) + " · Appels : " + yes(ok(Manifest.permission.READ_CALL_LOG)) + " · Contacts : " + yes(ok(Manifest.permission.READ_CONTACTS)),
            "Notifications : " + yes(notificationAccess()) + " · Batterie non optimisée : " + yes(pm.isIgnoringBatteryOptimizations(packageName)),
            "Dernier envoi : " + if (last == 0L) "jamais" else DateFormat.getDateTimeInstance().format(Date(last)),
            "En attente : " + OutQueue.size(this) + " message(s)",
        )
        if (Prefs.revoked(this)) lines += "⚠ Clé révoquée : envoi arrêté. Crée une nouvelle clé dans /admin et scanne-la."
        Prefs.lastError(this).takeIf { it.isNotEmpty() }?.let { lines += "Dernière erreur : $it" }
        status.text = lines.joinToString("\n")
        status.visibility = View.VISIBLE
    }

    private fun yes(b: Boolean) = if (b) "oui" else "non"
    private fun toast(t: String) = Toast.makeText(this, t, Toast.LENGTH_LONG).show()
}
