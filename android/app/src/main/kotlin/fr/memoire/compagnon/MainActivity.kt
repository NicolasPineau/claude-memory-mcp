package fr.memoire.compagnon

import android.Manifest
import android.content.ClipboardManager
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

// Écran unique, dans l'ordre de la mise en route : état, configuration (collée depuis /admin ouvert sur ce téléphone, ou
// QR code scanné sur un autre écran), autorisations expliquées, envoi, exclusions.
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

        fun note(t: String) = TextView(this).apply { text = t; alpha = 0.75f; textSize = 13f }
        fun section(t: String) = TextView(this).apply { text = t; textSize = 17f; setPadding(0, pad, 0, pad / 4) }

        col.addView(TextView(this).apply { text = "Memory compagnon"; textSize = 22f })
        col.addView(note("Envoie à ta mémoire les SMS reçus et envoyés, les appels manqués et les notifications. Le serveur suit automatiquement les numéros actifs depuis 30 jours (réglable par fiche dans /admin › Canaux). L'appli ne reçoit aucune commande."))
        col.addView(status)

        col.addView(section("1. Configuration"))
        col.addView(note("Dans /admin › Canaux › Appareils, « Créer une clé ». Sur ce téléphone : « Copier la configuration », puis ici « Coller la configuration ». Depuis un ordinateur : « Scanner le QR code »."))
        col.addView(button("Coller la configuration") { pasteConfig() })
        col.addView(button("Scanner le QR code") { scan.launch(ScanOptions().setPrompt("QR code de la clé d'appareil").setBeepEnabled(false).setOrientationLocked(false)) })
        col.addView(label("Adresse du Worker")); col.addView(url)
        col.addView(label("Clé d'appareil (laisser vide pour garder l'actuelle)")); col.addView(key)
        col.addView(button("Enregistrer") { save() })

        col.addView(section("2. Autorisations"))
        col.addView(note("SMS et journal d'appels : lire les SMS reçus et envoyés, et les appels manqués. Contacts : afficher un nom plutôt qu'un numéro. Le Worker ne garde le texte que pour les contacts suivis."))
        col.addView(button("Autoriser SMS, journal d'appels, contacts") { askPerms.launch(perms) })
        col.addView(note("Notifications : lire celles des applis (LinkedIn, Messenger…). Android 13 et plus : d'abord Paramètres › Applis › Memory compagnon › ⋮ › Autoriser les paramètres restreints."))
        col.addView(button("Accès aux notifications") { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) })
        col.addView(note("Batterie : sans cette exception, Android peut arrêter l'appli et des messages arrivent en retard."))
        col.addView(button("Ne pas optimiser la batterie") { batteryExemption() })

        col.addView(section("3. Envoi"))
        col.addView(button("Envoyer maintenant") { thread { missedCalls(this); sentSms(this); SyncWorker.flush(this); runOnUiThread { refresh() } } })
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

    // Configuration copiée par /admin (même texte que le QR code). Le presse-papiers est vidé ensuite : la clé est un secret.
    private fun pasteConfig() {
        val cm = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
        val text = cm.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
        val d = Config.parseQr(text)
        if (d == null) { toast("Presse-papiers sans configuration : dans /admin, « Copier la configuration »"); return }
        url.setText(d.url); key.setText(d.key); save()
        if (android.os.Build.VERSION.SDK_INT >= 28) cm.clearPrimaryClip()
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
            yes(Config.valid(Prefs.url(this), Prefs.key(this))) + " Configuration" + if (Config.valid(Prefs.url(this), Prefs.key(this))) "" else " : à faire (étape 1)",
            yes(ok(Manifest.permission.RECEIVE_SMS) && ok(Manifest.permission.READ_SMS)) + " SMS   " + yes(ok(Manifest.permission.READ_CALL_LOG)) + " Appels   " + yes(ok(Manifest.permission.READ_CONTACTS)) + " Contacts",
            yes(notificationAccess()) + " Notifications   " + yes(pm.isIgnoringBatteryOptimizations(packageName)) + " Batterie non optimisée",
            "Dernier envoi : " + if (last == 0L) "jamais" else DateFormat.getDateTimeInstance().format(Date(last)),
            "En attente : " + OutQueue.size(this) + " message(s)",
        )
        if (Prefs.revoked(this)) lines += "⚠ Clé révoquée : envoi arrêté. Crée une nouvelle clé dans /admin et colle-la (étape 1)."
        Prefs.lastError(this).takeIf { it.isNotEmpty() }?.let { lines += "Dernière erreur : $it" }
        status.text = lines.joinToString("\n")
        status.visibility = View.VISIBLE
    }

    private fun yes(b: Boolean) = if (b) "✅" else "❌"
    private fun toast(t: String) = Toast.makeText(this, t, Toast.LENGTH_LONG).show()
}
