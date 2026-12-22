package work.keepwriting.core

import java.nio.ByteBuffer
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** 动态码（RFC 6238：SHA-1、6 位、30 秒），与 tools/dsh-authgw/totp.go 同一算法（共享向量核对）。 */
object Totp {
    const val STEP_MS = 30_000L
    const val SECRET_BYTES = 20
    private const val ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

    fun step(epochMs: Long): Long = Math.floorDiv(epochMs, STEP_MS)

    fun code(secret: ByteArray, step: Long): String {
        val sum = Mac.getInstance("HmacSHA1").apply { init(SecretKeySpec(secret, "HmacSHA1")) }
            .doFinal(ByteBuffer.allocate(8).putLong(step).array())
        val value = ByteBuffer.wrap(sum).getInt(sum.last().toInt() and 0x0f) and 0x7fffffff
        return (value % 1_000_000).toString().padStart(6, '0')
    }

    /** 无填充的 base32，必须恰好是 160 位。 */
    fun decodeSecret(text: String): ByteArray? {
        if (text.length != SECRET_BYTES * 8 / 5 || text.any { it !in ALPHABET }) return null
        val out = ByteArray(SECRET_BYTES)
        var bits = 0
        var held = 0
        var n = 0
        for (c in text) {
            bits = (bits shl 5) or ALPHABET.indexOf(c)
            held += 5
            if (held >= 8) {
                held -= 8
                out[n++] = (bits shr held).toByte()
                bits = bits and ((1 shl held) - 1)
            }
        }
        return out
    }
}
