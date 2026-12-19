package fr.memoire.compagnon.core

import java.time.Instant
import java.time.temporal.ChronoUnit

// Message normalisé, même format que le relais WhatsApp et les adaptateurs du Worker (clés en anglais).
data class Chat(val sourceId: String, val name: String, val kind: String = "prive")

data class Author(val address: String, val name: String)

data class Message(
    val channel: String,
    val sourceId: String,
    val chat: Chat,
    val author: Author,
    val fromMe: Boolean,
    val sentAtMs: Long,
    val text: String,
    val kind: String = "texte",
) {
    fun toJson(): String = buildString {
        append('{')
        append("\"channel\":").append(Json.str(channel)).append(',')
        append("\"source_id\":").append(Json.str(sourceId)).append(',')
        append("\"chat\":{\"source_id\":").append(Json.str(chat.sourceId)).append(",\"name\":").append(Json.str(chat.name))
            .append(",\"kind\":").append(Json.str(chat.kind)).append("},")
        append("\"author\":{\"address\":").append(Json.str(author.address)).append(",\"name\":").append(Json.str(author.name)).append("},")
        append("\"from_me\":").append(fromMe).append(',')
        append("\"sent_at\":").append(Json.str(isoUtc(sentAtMs))).append(',')
        append("\"text\":").append(Json.str(text.take(MAX_TEXT))).append(',')
        append("\"kind\":").append(Json.str(kind))
        append('}')
    }

    companion object {
        const val MAX_TEXT = 4000
        fun isoUtc(ms: Long): String = Instant.ofEpochMilli(ms).truncatedTo(ChronoUnit.SECONDS).toString()
    }
}

object Json {
    fun str(s: String): String {
        val b = StringBuilder(s.length + 2).append('"')
        for (c in s) {
            when {
                c == '"' -> b.append("\\\"")
                c == '\\' -> b.append("\\\\")
                c == '\n' -> b.append("\\n")
                c == '\r' -> b.append("\\r")
                c == '\t' -> b.append("\\t")
                c < ' ' -> b.append(String.format("\\u%04x", c.code))
                else -> b.append(c)
            }
        }
        return b.append('"').toString()
    }

    // Corps envoyé à POST /comm/ingest : { "messages": [ … ] } (éléments déjà encodés).
    fun batch(items: List<String>): String = items.joinToString(",", "{\"messages\":[", "]}")
}
