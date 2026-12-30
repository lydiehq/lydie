package co.lydie.core

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.util.Base64

// U+FFFD for each half of a pair without its other, as the web writes it: Java writes "?", and SQLite takes the letter
// after it for the other half.
internal fun wellFormed(text: String): String {
    var isWhole = true
    val made by lazy(LazyThreadSafetyMode.NONE) { text.toCharArray() }
    var index = 0
    while (index < text.length) {
        val char = text[index]
        if (char.isHighSurrogate() && index + 1 < text.length && text[index + 1].isLowSurrogate()) index++
        else if (char.isSurrogate()) {
            isWhole = false
            made[index] = '\uFFFD'
        }
        index++
    }
    return if (isWhole) text else String(made)
}

internal fun encodeUtf8(text: String): ByteArray = wellFormed(text).toByteArray()

// Null when the bytes are no UTF-8.
internal fun decodeUtf8Strictly(data: ByteArray): String? = try {
    Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(data)).toString()
} catch (_: CharacterCodingException) {
    null
}

internal fun base64Encode(latin1: String): String = Base64.getEncoder().encodeToString(latin1.toByteArray(Charsets.ISO_8859_1))

internal fun base64Decode(text: String): String? = try {
    Base64.getDecoder().decode(text.filterNot { it.isWhitespace() || it == '=' }).toString(Charsets.ISO_8859_1)
} catch (_: IllegalArgumentException) {
    null
}
