package work.keepwriting.core

import java.io.File
import java.security.MessageDigest
import java.util.Base64
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/** 与网关、桌面端共用的向量（device-sign-in 的 confirmed-code、phone-enrollment）。 */
class DeviceVectorsTest {
    private val root = (Json.parse(File("../../testdata/device-auth-vectors.json").readText()) as Json.Value.Object).members
    private fun Json.Value?.members() = (this as Json.Value.Object).members
    private fun Json.Value?.text() = (this as Json.Value.StringValue).value
    private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

    @Test
    fun totpCodes() {
        val v = root["totp"].members()
        val secret = assertNotNull(Totp.decodeSecret(v["secret_base32"].text()))
        assertContentEquals("12345678901234567890".toByteArray(), secret)
        val codes = (v["codes"] as Json.Value.Array).items.map { it.members() }
        assertEquals(6, codes.size)
        for (c in codes) {
            val at = (c["unix_seconds"] as Json.Value.NumberValue).raw.toLong()
            assertEquals(c["code"].text(), Totp.code(secret, Totp.step(at * 1000)), "$at")
        }
        for (bad in (v["bad_secrets"] as Json.Value.Array).items) assertNull(Totp.decodeSecret(bad.text()), bad.text())
    }

    @Test
    fun enrollProofMessage() {
        val v = root["enroll_proof"].members()
        val spki = Base64.getDecoder().decode(v["spki_base64"].text())
        assertEquals(v["message_sha256"].text(), MessageDigest.getInstance("SHA-256").digest(DeviceEnrollment.proofMessage(v["token"].text(), spki)).hex())
        assertEquals(v["fingerprint_shown"].text(), DeviceEnrollment.fingerprint(spki))
    }
}
