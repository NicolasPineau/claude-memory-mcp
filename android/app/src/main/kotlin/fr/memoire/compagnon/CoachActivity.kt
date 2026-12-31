package fr.memoire.compagnon

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.concurrent.thread

// Écrans de Coach, d'après les maquettes validées le 28/12/2026 : Maintenant, Note vocale, Mes notes, Réglages.
private class Palette(val ground: Color, val card: Color, val ink: Color, val muted: Color, val soft: Color, val main: Color, val onMain: Color)
private val LIGHT = Palette(Color(0xFFEEF1F4), Color.White, Color(0xFF14213D), Color(0xFF526079), Color(0xFFE3E8EF), Color(0xFF14213D), Color.White)
private val DARK = Palette(Color(0xFF0E1526), Color(0xFF1A2540), Color(0xFFF1F4F9), Color(0xFFA9B6CC), Color(0xFF2B3B60), Color(0xFFDDE5F2), Color(0xFF14213D))
private val GREEN = Color(0xFF17643F)
private fun levelColor(level: String) = when (level) { "critique" -> Color(0xFFB3261E); "important" -> Color(0xFF7C3AED); else -> Color(0xFF2563EB) }

private enum class Screen { NOW, VOICE, NOTES, SETTINGS }
private enum class Voice { LISTENING, WORKING, SAVED, EMPTY }

class CoachActivity : ComponentActivity() {
    private var screen by mutableStateOf(Screen.NOW)
    private var now by mutableStateOf<Now?>(null)
    private var error by mutableStateOf("")
    private var busy by mutableStateOf(false)
    private var info by mutableStateOf<Pair<String, (() -> Unit)?>?>(null)
    private var choosing by mutableStateOf<String?>(null)
    private var tick by mutableStateOf(0)
    private var showLate by mutableStateOf(false)
    private var notes by mutableStateOf<List<Note>>(emptyList())

    private var voice by mutableStateOf(Voice.LISTENING)
    private var heard by mutableStateOf("")
    private var voiceMessage by mutableStateOf("")
    private var savedNote by mutableStateOf<Note?>(null)
    private val levels = mutableStateListOf<Float>()
    private var recognizer: SpeechRecognizer? = null

    private val askMic = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> if (ok) listen() else voiceEnd("Autorise le micro pour dicter une note.") }
    private val askNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { load() }

    // Changer « Empreinte pour décrocher » demande l'empreinte (ou le code) : sinon n'importe qui la couperait.
    private val confirmPrint = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r -> if (r.resultCode == RESULT_OK) { Prefs.setPrintToAnswer(this, !Prefs.printToAnswer(this)); tick++ } }
    @Suppress("DEPRECATION")
    private fun togglePrint() {
        val km = getSystemService(KEYGUARD_SERVICE) as android.app.KeyguardManager
        if (!km.isDeviceSecure) { android.widget.Toast.makeText(this, "Ajoute d'abord un verrouillage à ton téléphone.", android.widget.Toast.LENGTH_LONG).show(); return }
        confirmPrint.launch(km.createConfirmDeviceCredentialIntent("Empreinte pour décrocher", "Confirme que c'est toi"))
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        SyncWorker.schedule(this)
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) askNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        setContent {
            val p = if (isSystemInDarkTheme()) DARK else LIGHT
            BackHandler(screen != Screen.NOW) { go(Screen.NOW) }
            Column(Modifier.fillMaxSize().background(p.ground).systemBarsPadding()) {
                when (screen) {
                    Screen.NOW -> NowScreen(p)
                    Screen.VOICE -> VoiceScreen(p)
                    Screen.NOTES -> NotesScreen(p)
                    Screen.SETTINGS -> SettingsScreen(p)
                }
            }
        }
    }

    override fun onResume() { super.onResume(); tick++; VoiceRight.check(applicationContext); if (screen == Screen.NOW) load() }
    override fun onStop() { super.onStop(); if (screen == Screen.VOICE && voice == Voice.LISTENING) go(Screen.NOW) }
    override fun onDestroy() { stopVoice(); super.onDestroy() }

    // ---------------------------------------------------------------- actions
    private fun background(work: () -> (() -> Unit)) = thread {
        val done = try { work() } catch (e: ApiError) { { error = e.message.orEmpty() } } catch (e: Exception) { { error = "Erreur : ${e.message ?: e.javaClass.simpleName}" } }
        runOnUiThread { if (!isDestroyed) { busy = false; done() } }
    }

    private fun load() { busy = true; background { val n = Coach.now(applicationContext); { now = n; error = "" } } }

    private fun act(card: Card, action: String, choice: Int? = null) {
        if (busy) return
        busy = true; choosing = null
        background {
            val message = Coach.act(applicationContext, card, action, choice)
            val n = Coach.now(applicationContext);
            {
                now = n; error = ""
                val undo: (() -> Unit)? = if (card.type == "tache" && action in listOf("fait", "vu")) { { act(card, "rouvrir") } } else null
                info = when (action) { "fait" -> "${card.title} : fait."; "vu" -> "${card.title} : en sourdine jusqu'à demain matin."; "traite" -> "${card.title} : réglé."; "rouvrir" -> null; else -> "${card.title}. $message" }?.let { it to undo }
            }
        }
    }

    private fun go(to: Screen) {
        if (screen == Screen.VOICE && to != Screen.VOICE) stopVoice()
        screen = to; error = ""; info = null
        when (to) {
            Screen.NOW -> load()
            Screen.NOTES -> { busy = true; background { val n = Coach.notes(applicationContext); { notes = n } } }
            Screen.VOICE -> startVoice()
            Screen.SETTINGS -> Unit
        }
    }

    // ---------------------------------------------------------------- dictée
    private fun startVoice() {
        savedNote = null; heard = ""; voiceMessage = ""; levels.clear(); voice = Voice.LISTENING
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) listen() else askMic.launch(Manifest.permission.RECORD_AUDIO)
    }

    private fun stopVoice() { recognizer?.destroy(); recognizer = null }
    private fun voiceEnd(message: String) { stopVoice(); voiceMessage = message; voice = Voice.EMPTY }

    private fun listen() {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { voiceEnd("La reconnaissance vocale de Google est absente ou coupée sur ce téléphone."); return }
        stopVoice()
        val r = SpeechRecognizer.createSpeechRecognizer(this)
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            private fun text(b: Bundle?) = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim().orEmpty()
            override fun onPartialResults(b: Bundle?) { text(b).let { if (it.isNotEmpty()) heard = it } }
            override fun onResults(b: Bundle?) { text(b).let { if (it.isNotEmpty()) heard = it }; finish() }
            override fun onError(code: Int) {
                // Ce qui a déjà été entendu n'est jamais jeté.
                if (heard.isNotEmpty()) finish() else voiceEnd(when (code) {
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "La dictée a besoin du réseau."
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Autorise le micro pour dicter une note."
                    else -> "Je n'ai rien entendu."
                })
            }
            override fun onRmsChanged(db: Float) { levels.add(((db + 2f) / 12f).coerceIn(0.08f, 1f)); if (levels.size > 19) levels.removeAt(0) }
            private fun finish() { stopVoice(); if (heard.isEmpty()) voiceEnd("Je n'ai rien entendu.") else save(heard) }
            override fun onReadyForSpeech(b: Bundle?) = Unit
            override fun onBeginningOfSpeech() = Unit
            override fun onBufferReceived(b: ByteArray?) = Unit
            override fun onEndOfSpeech() = Unit
            override fun onEvent(t: Int, b: Bundle?) = Unit
        })
        r.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "fr-FR").putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 4000))
    }

    private fun save(text: String) {
        voice = Voice.WORKING
        val c = applicationContext
        thread {
            val key = Coach.keep(c, text)
            var problem = ""
            val note = try { Coach.flush(c, key) } catch (e: Exception) { problem = e.message.orEmpty(); SyncWorker.now(c); null }
            runOnUiThread { savedNote = note; voiceMessage = if (note != null) note.result else "Gardée sur le téléphone, elle partira plus tard. $problem"; voice = Voice.SAVED }
        }
    }

    // ---------------------------------------------------------------- éléments communs
    @Composable private fun T(text: String, size: TextUnit, color: Color, weight: FontWeight = FontWeight.Normal, modifier: Modifier = Modifier, align: TextAlign? = null) =
        Text(text, modifier, color = color, fontSize = size, fontWeight = weight, lineHeight = size * 1.3f, textAlign = align)

    @Composable private fun Btn(text: String, fill: Color, ink: Color, modifier: Modifier = Modifier, height: Int = 48, size: Int = 15, enabled: Boolean = true, onClick: () -> Unit) =
        Box(modifier.clip(RoundedCornerShape(14.dp)).background(fill).clickable(enabled = enabled, role = Role.Button, onClick = onClick).heightIn(min = height.dp).padding(horizontal = 8.dp, vertical = 6.dp), Alignment.Center) {
            T(text, size.sp, ink, FontWeight.SemiBold, align = TextAlign.Center)
        }

    @Composable private fun Panel(p: Palette, content: @Composable ColumnScope.() -> Unit) =
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(p.card).padding(18.dp), Arrangement.spacedBy(12.dp), content = content)

    @Composable private fun Title(text: String, p: Palette) = T(text, 32.sp, p.ink, FontWeight.Bold)

    @Composable private fun Problem(p: Palette) {
        if (error.isNotEmpty()) Panel(p) { T(error, 16.sp, p.ink); Btn("Réessayer", p.soft, p.ink, Modifier.fillMaxWidth()) { go(screen) } }
    }

    // ---------------------------------------------------------------- Maintenant
    @Composable private fun ColumnScope.NowScreen(p: Palette) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 20.dp), Arrangement.spacedBy(12.dp)) {
            Column {
                T(remember { SimpleDateFormat("EEEE d MMMM", Locale.FRANCE).format(Date()).replaceFirstChar { it.uppercase() } }, 15.sp, p.muted)
                Title("Maintenant", p)
            }
            Problem(p)
            info?.let { (text, undo) ->
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(p.soft).padding(start = 18.dp, top = 8.dp, bottom = 8.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    T(text, 15.sp, p.ink, modifier = Modifier.weight(1f))
                    Btn(if (undo != null) "Annuler" else "OK", p.card, p.ink, height = 44) { if (undo != null) undo() else info = null }
                }
            }
            val n = now
            if (n == null) { if (error.isEmpty()) T("Chargement…", 16.sp, p.muted); return@Column }
            n.drafts.forEach { d ->
                Panel(p) {
                    T("WhatsApp pour ${d.name}", 15.sp, p.muted, FontWeight.SemiBold)
                    T(d.text, 18.sp, p.ink)
                    Btn("Envoyer avec mon empreinte", GREEN, Color.White, Modifier.fillMaxWidth(), 52, 16) { startActivity(if (SendActivity.supported) SendActivity.intent(this@CoachActivity, d.id) else Intent(Intent.ACTION_VIEW, Uri.parse(d.link))) }
                    Btn("Ne pas envoyer", p.soft, p.ink, Modifier.fillMaxWidth(), enabled = !busy) {
                        busy = true
                        background { val m = Coach.dropDraft(applicationContext, d.id); val fresh = Coach.now(applicationContext); { now = fresh; error = ""; info = m to null } }
                    }
                }
            }
            n.urgent.forEach { CardPanel(it, n.reports, p) }
            if (n.today.isNotEmpty()) { T("Aujourd'hui", 19.sp, p.ink, FontWeight.SemiBold, Modifier.padding(top = 8.dp)); Rows(n.today, n.reports, p) }
            if (n.late.isNotEmpty()) {
                val critical = n.late.count { it.level == "critique" }
                Btn((if (n.late.size > 1) "${n.late.size} autres en retard" else "1 autre en retard") + if (critical > 0) ", dont $critical critique${if (critical > 1) "s" else ""}" else "", p.soft, p.ink, Modifier.fillMaxWidth(), 52) { showLate = !showLate }
                if (showLate) Rows(n.late, n.reports, p)
            }
            if (n.urgent.isEmpty() && n.today.isEmpty() && n.late.isEmpty() && n.drafts.isEmpty()) T("Rien d'urgent, rien de prévu aujourd'hui.", 18.sp, p.ink)
        }
        Row(Modifier.fillMaxWidth().background(p.card).height(96.dp), verticalAlignment = Alignment.CenterVertically) {
            Btn("Mes notes", p.card, p.ink, Modifier.weight(1f)) { go(Screen.NOTES) }
            Box(Modifier.size(72.dp).clip(CircleShape).background(if (p === DARK) Color(0xFF4A6199) else p.main).clickable(role = Role.Button, onClickLabel = "Dicter une note") { go(Screen.VOICE) }, Alignment.Center) {
                androidx.compose.foundation.Image(painterResource(R.drawable.ic_micro), "Dicter une note", Modifier.size(30.dp))
            }
            Btn("Réglages", p.card, p.ink, Modifier.weight(1f)) { go(Screen.SETTINGS) }
        }
    }

    @Composable private fun CardPanel(card: Card, reports: List<String>, p: Palette) = Panel(p) {
        Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
            Box(Modifier.clip(CircleShape).background(levelColor(card.level)).padding(horizontal = 10.dp, vertical = 4.dp)) { T(card.label.replaceFirstChar { it.uppercase() }, 13.sp, Color.White, FontWeight.SemiBold) }
            if (card.repeats > 1) T("relancée ${card.repeats} fois", 14.sp, p.muted)
        }
        Column {
            T(card.title, 21.sp, p.ink, FontWeight.SemiBold)
            T(listOf(card.whenText, card.next).filter { it.isNotEmpty() }.joinToString(". "), 15.sp, p.muted)
            if (card.project.isNotEmpty()) T(card.project, 15.sp, p.muted)
            if (card.detail.isNotEmpty()) T(card.detail, 15.sp, p.ink, modifier = Modifier.padding(top = 6.dp))
        }
        Actions(card, reports, p)
    }

    @Composable private fun Actions(card: Card, reports: List<String>, p: Palette) {
        if (card.type != "tache") { Btn("Réglé", p.main, p.onMain, Modifier.fillMaxWidth(), enabled = !busy) { act(card, "traite") }; return }
        if (choosing == card.key) {
            reports.chunked(2).forEachIndexed { i, pair ->
                Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
                    pair.forEachIndexed { j, label -> Btn(label, p.soft, p.ink, Modifier.weight(1f), enabled = !busy) { act(card, "repousser", i * 2 + j) } }
                    if (pair.size == 1) Spacer(Modifier.weight(1f))
                }
            }
            return
        }
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp)) {
            Btn("Fait", p.main, p.onMain, Modifier.weight(1f), enabled = !busy) { act(card, "fait") }
            if (card.muted) Btn("Réactiver", p.soft, p.ink, Modifier.weight(1f), enabled = !busy) { act(card, "rouvrir") }
            else Btn("Vu", p.soft, p.ink, Modifier.weight(1f), enabled = !busy) { act(card, "vu") }
            Btn("Repousser", p.soft, p.ink, Modifier.weight(1f), enabled = !busy) { choosing = card.key }
        }
    }

    // Lignes repliées : un appui ouvre les actions.
    @Composable private fun Rows(cards: List<Card>, reports: List<String>, p: Palette) {
        var open by remember { mutableStateOf<String?>(null) }
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(p.card).padding(horizontal = 18.dp, vertical = 4.dp)) {
            cards.forEachIndexed { i, card ->
                if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(p.soft))
                Row(Modifier.fillMaxWidth().clickable(role = Role.Button) { open = if (open == card.key) null else card.key; choosing = null }.heightIn(min = 58.dp).padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(10.dp).clip(CircleShape).background(levelColor(card.level)))
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        T(card.title, 16.sp, p.ink, FontWeight.Medium)
                        T(listOf(card.label.replaceFirstChar { it.uppercase() }, card.whenText, card.next).filter { it.isNotEmpty() }.joinToString(". "), 14.sp, p.muted)
                    }
                }
                if (open == card.key) Column(Modifier.padding(bottom = 14.dp), Arrangement.spacedBy(10.dp)) {
                    if (card.detail.isNotEmpty()) T(card.detail, 15.sp, p.ink)
                    Actions(card, reports, p)
                }
            }
        }
    }

    // ---------------------------------------------------------------- Note vocale
    @Composable private fun VoiceScreen(p: Palette) = Column(Modifier.fillMaxSize().padding(20.dp)) {
        Title(when (voice) { Voice.LISTENING -> "Je t'écoute"; Voice.WORKING -> "Je range"; Voice.SAVED -> "C'est rangé"; Voice.EMPTY -> "Rien de gardé" }, p)
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()), Arrangement.Center, Alignment.CenterHorizontally) {
            when (voice) {
                Voice.LISTENING, Voice.WORKING -> {
                    Row(Modifier.height(140.dp), Arrangement.spacedBy(7.dp), Alignment.CenterVertically) {
                        repeat(19) { i -> Box(Modifier.width(8.dp).height((130 * (levels.getOrNull(i - 19 + levels.size) ?: 0.08f)).dp).clip(CircleShape).background(p.main)) }
                    }
                    T(heard.ifEmpty { "Parle, par exemple : rappelle-moi d'appeler le garage demain à dix heures." }, 24.sp, if (heard.isEmpty()) p.muted else p.ink, FontWeight.Medium, Modifier.padding(top = 32.dp), TextAlign.Center)
                }
                Voice.SAVED -> Panel(p) {
                    T(voiceMessage, 21.sp, p.ink, FontWeight.SemiBold)
                    T("« $heard »", 16.sp, p.muted)
                }
                Voice.EMPTY -> T(voiceMessage, 20.sp, p.ink, align = TextAlign.Center)
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            when (voice) {
                Voice.LISTENING -> { Btn("Terminé", p.main, p.onMain, Modifier.fillMaxWidth(), 72, 19) { recognizer?.stopListening() }; Btn("Annuler", p.ground, p.ink, Modifier.fillMaxWidth(), 52, 16) { go(Screen.NOW) } }
                Voice.WORKING -> Unit
                Voice.SAVED -> {
                    Btn("Dicter une autre note", p.main, p.onMain, Modifier.fillMaxWidth(), 72, 19) { startVoice() }
                    savedNote?.let { n -> Btn("Ce n'est pas ça, annuler", p.ground, p.ink, Modifier.fillMaxWidth(), 52, 16) { busy = true; background { Coach.cancel(applicationContext, n.id); { savedNote = null; voiceMessage = "Annulé, rien n'a été gardé."; voice = Voice.EMPTY } } } }
                    if (error.isNotEmpty()) T(error, 15.sp, p.ink)
                    Btn("Retour", p.ground, p.ink, Modifier.fillMaxWidth(), 52, 16) { go(Screen.NOW) }
                }
                Voice.EMPTY -> { Btn("Parler", p.main, p.onMain, Modifier.fillMaxWidth(), 72, 19) { startVoice() }; Btn("Retour", p.ground, p.ink, Modifier.fillMaxWidth(), 52, 16) { go(Screen.NOW) } }
            }
        }
    }

    // ---------------------------------------------------------------- Mes notes, Réglages
    @Composable private fun NotesScreen(p: Palette) = Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), Arrangement.spacedBy(12.dp)) {
        Title("Mes notes", p)
        Problem(p)
        val waiting = remember(notes) { Coach.waitingCount(applicationContext) }
        if (waiting > 0) T("$waiting en attente de réseau sur ce téléphone", 15.sp, p.muted)
        if (notes.isEmpty() && error.isEmpty()) T(if (busy) "Chargement…" else "Aucune note dictée pour l'instant.", 16.sp, p.muted)
        notes.forEach { n ->
            Panel(p) {
                T(n.result, 18.sp, p.ink, FontWeight.SemiBold)
                T("« ${n.text} »", 15.sp, p.muted)
                Btn("Supprimer", p.soft, p.ink, enabled = !busy) { busy = true; background { Coach.cancel(applicationContext, n.id); { notes = notes.filter { it.id != n.id } } } }
            }
        }
        Btn("Retour", p.soft, p.ink, Modifier.fillMaxWidth(), 52, 16) { go(Screen.NOW) }
    }

    @Composable private fun SettingsScreen(p: Palette) = Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), Arrangement.spacedBy(12.dp)) {
        Title("Réglages", p)
        var test by remember { mutableStateOf("") }
        Panel(p) {
            T("Connexion à Memory", 18.sp, p.ink, FontWeight.SemiBold)
            T(test.ifEmpty { if (Coach.configured(applicationContext)) "Ce téléphone est relié." else "Ce téléphone n'est pas encore relié." }, 16.sp, p.muted)
            Btn("Vérifier la connexion", p.main, p.onMain, Modifier.fillMaxWidth()) {
                test = "Vérification…"
                thread { val r = try { Coach.now(applicationContext); "Tout marche. " + Push.connect(applicationContext) } catch (e: Exception) { e.message ?: "Échec" }; runOnUiThread { test = r } }
            }
            Btn("Relier et autorisations", p.soft, p.ink, Modifier.fillMaxWidth()) { startActivity(Intent(this@CoachActivity, MainActivity::class.java)) }
        }
        Panel(p) {
            tick // relu au retour des réglages d'Android
            T("Appels de Claude", 18.sp, p.ink, FontWeight.SemiBold)
            val overlay = android.provider.Settings.canDrawOverlays(applicationContext); val voiceOn = VoiceService.enabled(applicationContext)
            val battery = (getSystemService(POWER_SERVICE) as android.os.PowerManager).isIgnoringBatteryOptimizations(packageName)
            T((if (overlay) "✓" else "○") + " Écran d'appel par-dessus les autres applis\n" + (if (voiceOn) "✓" else "○") + " Ouvrir Claude en vocal au décroché\n" + (if (battery) "✓" else "○") + " Coach reste éveillé (batterie)", 16.sp, p.muted)
            val last = remember(tick) { Prefs.voiceResult(applicationContext) }
            if (last.isNotEmpty()) T("Dernier décroché : $last", 14.sp, p.muted)
            if (!overlay) Btn("Autoriser l'écran d'appel", p.soft, p.ink, Modifier.fillMaxWidth()) { startActivity(Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))) }
            if (!voiceOn) Btn("Autoriser l'ouverture en vocal", p.soft, p.ink, Modifier.fillMaxWidth()) { startActivity(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
            if (!battery) Btn("Garder Coach éveillé", p.soft, p.ink, Modifier.fillMaxWidth()) { startActivity(Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))) }
            if (VoiceRight.canRestore(applicationContext)) {
                val auto = remember(tick) { Prefs.voiceAuto(applicationContext) }
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).toggleable(auto, role = Role.Switch) { Prefs.setVoiceAuto(applicationContext, it); VoiceRight.check(applicationContext); tick++ }.heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        T("Remettre le mode vocal tout seul", 16.sp, p.ink, FontWeight.Medium)
                        T(if (auto) "Si le téléphone coupe l'autorisation" else "Coupé", 14.sp, p.muted)
                    }
                    Switch(checked = auto, onCheckedChange = null)
                }
            }
            val printOn = remember(tick) { Prefs.printToAnswer(applicationContext) }
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).toggleable(printOn, role = Role.Switch) { togglePrint() }.heightIn(min = 56.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    T("Empreinte pour décrocher", 16.sp, p.ink, FontWeight.Medium)
                    T(if (printOn) "Demandée à chaque appel" else "Coupée", 14.sp, p.muted)
                }
                Switch(checked = printOn, onCheckedChange = null)
            }
            var trial by remember { mutableStateOf("") }
            if (trial.isNotEmpty()) T(trial, 16.sp, p.ink)
            Btn("Essayer un appel", p.main, p.onMain, Modifier.fillMaxWidth()) {
                trial = "Demande envoyée…"
                thread { val r = try { Push.connect(applicationContext); Coach.call(applicationContext, "POST", "essai"); "Ça va sonner dans 15 secondes environ. Verrouille le téléphone pour un vrai essai." } catch (e: Exception) { e.message ?: "Échec" }; runOnUiThread { trial = r } }
            }
        }
        Panel(p) {
            T("Notifications", 18.sp, p.ink, FontWeight.SemiBold)
            T(if (NotificationService.listening) "Coach écoute les notifications du téléphone." else "Coach n'écoute pas les notifications : vérifie l'autorisation.", 16.sp, p.muted)
            Btn("Régler les cartes de Coach", p.soft, p.ink, Modifier.fillMaxWidth()) { startActivity(Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName)) }
        }
        Btn("Retour", p.soft, p.ink, Modifier.fillMaxWidth(), 52, 16) { go(Screen.NOW) }
    }
}
