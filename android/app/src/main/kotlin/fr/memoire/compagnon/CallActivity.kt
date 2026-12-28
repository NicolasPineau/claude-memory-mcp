package fr.memoire.compagnon

import android.app.KeyguardManager
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.SystemBarStyle
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale
import kotlin.concurrent.thread

// Écran d'appel, d'après la maquette validée le 28/12/2026. Téléphone verrouillé : « Décrocher » demande d'abord l'empreinte
// (ou le code) ; l'appel n'est décroché qu'une fois le téléphone déverrouillé. Ensuite : motif lu à voix haute, puis Claude en vocal. Claude trouve le motif dans Memory (« APPEL EN COURS » en tête de list_projects).
class CallActivity : ComponentActivity() {
    private var id by mutableStateOf(0L)
    private var reason by mutableStateOf("")
    private var others by mutableStateOf(0)
    private var answered by mutableStateOf(false)
    private var unlocking by mutableStateOf(false)
    private var ended = false
    private val handler = Handler(Looper.getMainLooper())
    private var tts: TextToSpeech? = null
    private var spoken = false
    private var answeredAt = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        current = this
        enableEdgeToEdge(SystemBarStyle.dark(0), SystemBarStyle.dark(0))
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true) }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        read(intent)
        setContent { BackHandler { if (answered) finish() }; Screen() }
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); read(intent) }

    private fun read(i: Intent) {
        val n = i.getLongExtra("id", 0L)
        if (n != id) { id = n; answered = false; unlocking = false; ended = false; spoken = false; handler.removeCallbacksAndMessages(null); handler.postDelayed({ if (!answered) finish() }, Ring.RING_MS + 2000) }
        reason = i.getStringExtra("reason").orEmpty(); others = i.getIntExtra("others", 0)
        if (i.getBooleanExtra("answer", false)) answer()
    }

    override fun onDestroy() { handler.removeCallbacksAndMessages(null); tts?.shutdown(); if (current === this) current = null; super.onDestroy() }

    private fun refuse() { Ring.stop(this); val n = id; val c = applicationContext; thread { Ring.tell(c, n, "refuse") }; finish() }

    private val confirm = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r -> if (r.resultCode == RESULT_OK) accept() else unlocking = false }

    // Option « Empreinte pour décrocher » : verrouillé, c'est le déverrouillage d'Android ; déjà ouvert, sa demande d'identité.
    // Rien n'est lu ni ouvert sans elle. Option coupée : on décroche tout de suite, Android demande le déverrouillage ensuite.
    private fun answer() {
        if (answered || unlocking) return
        val km = getSystemService(KEYGUARD_SERVICE) as KeyguardManager
        if (!Prefs.printToAnswer(this) || !km.isDeviceSecure) { accept(); return }
        unlocking = true
        Ring.stop(this) // la sonnerie se tait dès l'appui
        handler.removeCallbacksAndMessages(null)
        handler.postDelayed({ if (!answered) finish() }, 60_000)
        @Suppress("DEPRECATION")
        if (!km.isKeyguardLocked) { confirm.launch(km.createConfirmDeviceCredentialIntent("Décrocher", "Confirme que c'est toi")); return }
        km.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() = accept()
            override fun onDismissCancelled() { unlocking = false }
            override fun onDismissError() { if (km.isKeyguardLocked) unlocking = false else accept() }
        })
    }

    private fun accept() {
        if (answered) return
        answered = true; unlocking = false
        answeredAt = SystemClock.elapsedRealtime()
        handler.removeCallbacksAndMessages(null)
        Ring.stop(this)
        val n = id; val c = applicationContext
        thread { Ring.tell(c, n, "decroche") }
        tts = TextToSpeech(this) { status ->
            val t = tts
            if (status != TextToSpeech.SUCCESS || t == null) { spoken = true; return@TextToSpeech }
            t.language = Locale.FRANCE
            t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(u: String?) = Unit
                override fun onDone(u: String?) { spoken = true }
                @Deprecated("Android") override fun onError(u: String?) { spoken = true }
            })
            if (t.speak("C'est Claude. $reason. Dis allô quand je suis là.", TextToSpeech.QUEUE_FLUSH, null, "motif") != TextToSpeech.SUCCESS) spoken = true
        }
        val km = getSystemService(KEYGUARD_SERVICE) as KeyguardManager
        if (km.isKeyguardLocked) km.requestDismissKeyguard(this, null)
        openWhenReady(km)
    }

    // Claude s'ouvre une fois le motif lu (8 s au plus) et le téléphone déverrouillé (une minute au plus).
    private fun openWhenReady(km: KeyguardManager) {
        val ms = SystemClock.elapsedRealtime() - answeredAt
        if (ms > 60_000) { finish(); return }
        if (!km.isKeyguardLocked && (spoken || ms > 8000)) { if (!ended) { ended = true; VoiceService.openClaude(this); finish() }; return }
        handler.postDelayed({ openWhenReady(km) }, 250)
    }

    @Composable private fun Screen() = Column(Modifier.fillMaxSize().background(Color(0xFF14213D)).systemBarsPadding().padding(horizontal = 28.dp, vertical = 56.dp), Arrangement.SpaceBetween, Alignment.CenterHorizontally) {
        val soft = Color(0xFFC3CEE0)
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(if (answered) "Décroché" else if (unlocking) "Pose ton doigt pour décrocher" else "Appel entrant", color = soft, fontSize = 17.sp)
            Text("Claude", color = Color.White, fontSize = 60.sp, fontWeight = FontWeight.Bold)
            Text(reason, color = Color.White, fontSize = 24.sp, lineHeight = 31.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center)
            Text(if (answered) "Claude s'ouvre. Dis « Allô » pour qu'il te parle." else if (others > 0) "et $others autre${if (others > 1) "s" else ""} sujet${if (others > 1) "s" else ""}" else "", color = soft, fontSize = 17.sp, textAlign = TextAlign.Center)
        }
        if (!answered) Row(Modifier.fillMaxWidth(), Arrangement.SpaceEvenly) {
            Choice("Refuser", Color(0xFFB3261E), 135f) { refuse() }
            Choice("Décrocher", Color(0xFF1F7A4D), 0f) { answer() }
        }
    }

    @Composable private fun Choice(text: String, color: Color, angle: Float, onClick: () -> Unit) =
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(Modifier.size(88.dp).clip(CircleShape).background(color).clickable(role = Role.Button, onClickLabel = text, onClick = onClick), Alignment.Center) {
                Image(painterResource(R.drawable.ic_combine), text, Modifier.size(36.dp).rotate(angle))
            }
            Text(text, color = Color.White, fontSize = 16.sp)
        }

    companion object {
        private var current: CallActivity? = null
        fun close(id: Long) { current?.let { if (it.id == id && !it.answered) it.finish() } }
    }
}
