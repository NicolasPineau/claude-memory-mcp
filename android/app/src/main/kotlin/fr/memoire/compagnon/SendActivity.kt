package fr.memoire.compagnon

import android.annotation.TargetApi
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import kotlin.concurrent.thread

// Clé de signature du téléphone. Elle ne sort jamais du Keystore, et Android ne la débloque que par l'empreinte (ou le code),
// pour une seule signature. Le serveur ne l'accepte qu'après la case « Envoi » de /admin.
object SendKey {
    private const val ALIAS = "coach-envoi"
    private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    @TargetApi(30)
    @Synchronized private fun publicKey(): ByteArray {
        store().getCertificate(ALIAS)?.let { return it.publicKey.encoded }
        val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        gen.initialize(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN).setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256)
                .setUserAuthenticationRequired(true).setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL).build(),
        )
        return gen.generateKeyPair().public.encoded
    }

    // Propose la clé publique au serveur. Renvoie ce qu'il reste à faire, pour l'écran Réglages, ou "".
    fun propose(c: Context): String {
        if (!SendActivity.supported || !(c.getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).isDeviceSecure) return ""
        return try {
            val r = Coach.call(c, "POST", "cle", JSONObject().put("cle", Base64.encodeToString(publicKey(), Base64.NO_WRAP)))
            if (r.optBoolean("autorisee")) "" else " Pour envoyer tes messages directement avec ton empreinte : dans l'admin, Canaux, Connexions, Appareils, coche « Envoi »."
        } catch (e: Exception) { "" }
    }

    fun signature(): Signature = Signature.getInstance("SHA256withECDSA").apply { initSign(store().getKey(ALIAS, null) as PrivateKey) }
}

// Message WhatsApp à valider : s'ouvre seul par-dessus l'appli en cours (Claude en vocal), demande l'empreinte tout de suite,
// puis se referme. L'envoi continue sans l'écran ; son issue s'affiche en bas de l'écran, ou en notification s'il a échoué.
class SendActivity : ComponentActivity() {
    private var id = 0L
    private var draft by mutableStateOf<JSONObject?>(null)
    private var message by mutableStateOf("")
    private var busy by mutableStateOf(false)
    private var started = false
    private var prompt: CancellationSignal? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        id = intent.getLongExtra("id", 0L)
        setContent { Screen() }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        prompt?.cancel(); prompt = null
        id = intent.getLongExtra("id", 0L); draft = null; message = ""; busy = false; started = false
    }

    // Téléphone verrouillé : rien n'est lu ni affiché avant le déverrouillage.
    override fun onResume() {
        super.onResume()
        if (!started && !(getSystemService(KEYGUARD_SERVICE) as KeyguardManager).isKeyguardLocked) { started = true; ask() }
    }

    override fun onDestroy() { prompt?.cancel(); super.onDestroy() }

    // Relit le message à chaque demande : un défi neuf, et l'état à jour.
    private fun ask() {
        if (busy) return
        busy = true; message = ""
        val n = id; val c = applicationContext
        thread {
            val r = try { Coach.call(c, "GET", "envoi/$n") } catch (e: Exception) { JSONObject().put("ferme", e.message ?: "Échec.").put("reessayer", true) }
            runOnUiThread {
                if (isDestroyed || n != id) return@runOnUiThread
                busy = false
                if (r.has("nom")) draft = r
                message = r.optString("ferme")
                if (message.isNotEmpty()) { if (!r.optBoolean("reessayer")) { draft = JSONObject(r.toString()); done(c, n) }; return@runOnUiThread }
                if (r.optBoolean("natif")) print(n, r) else web(r)
            }
        }
    }

    private fun web(r: JSONObject) {
        try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(r.getString("lien"))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); finish() } catch (e: Exception) { message = "Impossible d'ouvrir la page de validation." }
    }

    @TargetApi(30)
    private fun print(n: Long, r: JSONObject) {
        // Clé perdue ou refusée par Android (verrouillage changé) : la page web prend le relais.
        val signature = try { SendKey.signature() } catch (e: Exception) { web(r); return }
        val cancel = CancellationSignal(); prompt = cancel
        BiometricPrompt.Builder(this).setTitle("Envoyer à ${r.getString("nom")}").setDescription(r.getString("texte"))
            .setAllowedAuthenticators(Authenticators.BIOMETRIC_STRONG or Authenticators.DEVICE_CREDENTIAL).build()
            .authenticate(BiometricPrompt.CryptoObject(signature), cancel, mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    if (n != id) return
                    prompt = null
                    val signed = try {
                        val s = result.cryptoObject!!.signature!!
                        s.update("coach-envoi:$n:${r.getString("defi")}".toByteArray())
                        Base64.encodeToString(s.sign(), Base64.NO_WRAP)
                    } catch (e: Exception) { message = "Empreinte non validée. Rien n'est parti."; return }
                    deliver(applicationContext, n, JSONObject().put("defi", r.getString("defi")).put("signature", signed), r.getString("nom"))
                    finish()
                }
                override fun onAuthenticationError(code: Int, text: CharSequence) { if (n == id) { prompt = null; message = "Empreinte non validée. Rien n'est parti." } }
            })
    }

    private fun cancelDraft() {
        if (busy) return
        busy = true
        val n = id; val c = applicationContext
        thread {
            val r = try { Coach.call(c, "POST", "envoi/$n/annuler").optString("message") } catch (e: Exception) { null }
            runOnUiThread {
                if (r != null) { done(c, n); Toast.makeText(c, r, Toast.LENGTH_LONG).show(); if (!isDestroyed && n == id) finish() }
                else if (!isDestroyed && n == id) { busy = false; message = "Pas de connexion : pas annulé. Sans ton empreinte, rien ne partira." }
            }
        }
    }

    @Composable private fun Screen() {
        val dark = isSystemInDarkTheme()
        val card = if (dark) Color(0xFF1A2540) else Color.White; val ink = if (dark) Color(0xFFF1F4F9) else Color(0xFF14213D)
        val muted = if (dark) Color(0xFFA9B6CC) else Color(0xFF526079); val soft = if (dark) Color(0xFF2B3B60) else Color(0xFFE3E8EF)
        Box(Modifier.fillMaxSize().background(Color(0x99000000)).systemBarsPadding().padding(16.dp), Alignment.BottomCenter) {
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(card).padding(20.dp), Arrangement.spacedBy(12.dp)) {
                val d = draft
                if (d != null) {
                    Text("WhatsApp pour ${d.optString("nom")}", color = ink, fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
                    Text(d.optString("adresse"), color = muted, fontSize = 15.sp)
                    Text(d.optString("texte"), Modifier.heightIn(max = 260.dp).verticalScroll(rememberScrollState()), color = ink, fontSize = 18.sp, lineHeight = 25.sp)
                }
                if (message.isNotEmpty()) Text(message, color = ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                else if (d == null) Text("Chargement…", color = muted, fontSize = 16.sp)
                val closed = d?.optString("ferme").orEmpty().isNotEmpty()
                if (!closed && message.isNotEmpty()) Btn("Envoyer avec mon empreinte", Color(0xFF17643F), Color.White) { ask() }
                if (!closed && d != null) Btn("Ne pas envoyer", soft, ink) { cancelDraft() }
                if (closed || d == null) Btn("Fermer", soft, ink) { finish() }
            }
        }
    }

    @Composable private fun Btn(text: String, fill: Color, ink: Color, onClick: () -> Unit) =
        Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(fill).clickable(enabled = !busy, role = Role.Button, onClick = onClick).heightIn(min = 52.dp), Alignment.Center) {
            Text(text, color = ink, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        }

    companion object {
        val supported = Build.VERSION.SDK_INT >= 30
        fun tag(id: Long) = "envoi-$id"
        fun intent(c: Context, id: Long): Intent = Intent(c, SendActivity::class.java).putExtra("id", id).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        // Ouvre l'écran depuis l'arrière-plan : permis par l'autorisation « par-dessus les autres applis », comme pour un appel.
        fun open(c: Context, id: Long): Boolean {
            if (!supported || id <= 0 || !Settings.canDrawOverlays(c)) return false
            return try { c.startActivity(intent(c, id)); true } catch (e: Exception) { false }
        }

        private fun done(c: Context, id: Long) = (c.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(tag(id), 1)

        private fun deliver(c: Context, id: Long, body: JSONObject, name: String) {
            done(c, id)
            Toast.makeText(c, "Envoi à $name…", Toast.LENGTH_LONG).show()
            thread {
                var sent = false
                val text = try {
                    val r = Coach.call(c, "POST", "envoi/$id/envoyer", body); sent = r.optBoolean("envoye"); r.optString("message")
                } catch (e: ApiError) { if (e.offline) "Réponse perdue : vérifie dans WhatsApp avant de recommencer." else e.message.orEmpty() }
                if (sent) Handler(Looper.getMainLooper()).post { Toast.makeText(c, text, Toast.LENGTH_LONG).show() } else Coach.tell(c, "issue-$id", "Message à $name", text)
            }
        }
    }
}
