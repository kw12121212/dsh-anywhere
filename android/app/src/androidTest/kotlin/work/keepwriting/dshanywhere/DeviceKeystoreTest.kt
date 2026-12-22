package work.keepwriting.dshanywhere

import android.os.Build
import android.os.SystemClock
import android.security.keystore.KeyProperties
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import work.keepwriting.core.VaultException
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.Signature
import javax.crypto.Cipher
import javax.crypto.SecretKey

/** 系统 Keystore 与确认界面的真实行为（device-sign-in 的 device-key-stays、confirmed-code）。 */
class DeviceKeystoreTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val secret = ByteArray(20) { it.toByte() }
    private val bound = "这台设备".toByteArray()

    private fun vault(perUse: Boolean) = ScreenLock.openApp().let { a -> KeystoreSecretVault(context, perUse) { a } }
    private fun reason(r: Result<*>) = (r.exceptionOrNull() as? VaultException)?.reason ?: throw AssertionError("应当是 VaultException：$r")

    @Before
    fun setUp() { cleanUp(); ScreenLock.set() }

    @After
    fun cleanUp() {
        ScreenLock.clear()
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.let { ks -> ks.aliases().toList().filter { it.startsWith("dsh-") }.forEach(ks::deleteEntry) }
    }

    private fun sealAndOpen(perUse: Boolean) {
        val v = vault(perUse)
        assertTrue(v.ready())
        val (sealed, sealAsked) = ScreenLock.answering { v.seal(secret, bound) }
        assertEquals("加密也要确认", 1, sealAsked)
        val s = sealed.getOrThrow()
        assertFalse(String(s.data, Charsets.ISO_8859_1).contains(String(secret, Charsets.ISO_8859_1)))
        repeat(2) {
            val (opened, asked) = ScreenLock.answering { v.open(s, bound) }
            assertArrayEquals(secret, opened.getOrThrow())
            assertEquals("每次取用都要确认", 1, asked)
        }
        assertEquals(VaultException.Reason.FAILED, reason(ScreenLock.answering { v.open(s, "别的设备".toByteArray()) }.first))
    }

    @Test fun everyUseIsConfirmed() = sealAndOpen(perUse = true)
    @Test fun everyUseIsConfirmedTheOldWay() = sealAndOpen(perUse = false)

    private fun cancel(perUse: Boolean) {
        val v = vault(perUse)
        val (r, asked) = ScreenLock.answering(accept = false) { v.seal(secret, bound) }
        assertEquals(VaultException.Reason.CANCELLED, reason(r))
        assertEquals(1, asked)
        // 取消之后还能再来一次
        ScreenLock.answering { v.seal(secret, bound) }.first.getOrThrow()
    }

    @Test fun cancelIsReportedAndRepeatable() = cancel(perUse = true)
    @Test fun cancelIsReportedTheOldWay() = cancel(perUse = false)

    private fun lockRemoved(perUse: Boolean) {
        val v = vault(perUse)
        val s = ScreenLock.answering { v.seal(secret, bound) }.first.getOrThrow()
        ScreenLock.clear()
        assertFalse(v.ready())
        ScreenLock.set()
        assertEquals(VaultException.Reason.KEY_LOST, reason(ScreenLock.answering { v.open(s, bound) }.first))
        val again = ScreenLock.answering { v.seal(secret, bound) }.first.getOrThrow()
        assertArrayEquals(secret, ScreenLock.answering { v.open(again, bound) }.first.getOrThrow())
    }

    @Test fun removingTheScreenLockLosesTheKey() = lockRemoved(perUse = true)
    @Test fun removingTheScreenLockLosesTheKeyTheOldWay() = lockRemoved(perUse = false)

    @Test
    fun backgroundAppDoesNotAsk() {
        val v = KeystoreSecretVault(context) { null }
        val (r, asked) = ScreenLock.answering { v.seal(secret, bound) }
        assertEquals(VaultException.Reason.NEEDS_FOREGROUND, reason(r))
        assertEquals(0, asked)
    }

    @Test fun systemRefusesUnconfirmedUse() = refusesUnconfirmed(perUse = true)
    @Test fun systemRefusesUnconfirmedUseTheOldWay() = refusesUnconfirmed(perUse = false)

    /** 绕过 App 的流程直接拿密钥来用，系统也不允许；旧做法在确认后 10 秒内除外。 */
    private fun refusesUnconfirmed(perUse: Boolean) {
        ScreenLock.answering { vault(perUse).seal(secret, bound) }.first.getOrThrow()
        if (!perUse || Build.VERSION.SDK_INT < Build.VERSION_CODES.R) SystemClock.sleep(12_000)
        val key = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.getKey("dsh-totp", null) as SecretKey
        assertNull("不能导出", key.encoded)
        val r = runCatching { Cipher.getInstance("AES/GCM/NoPadding").run { init(Cipher.ENCRYPT_MODE, key); doFinal(secret) } }
        assertTrue("$r", r.exceptionOrNull() is GeneralSecurityException)
    }

    @Test
    fun deviceKeySignsWithoutConfirmationAndCannotBeExported() {
        val keys = KeystoreDeviceKeys()
        val key = keys.create()
        assertNull(key.private.encoded)
        assertEquals(KeyProperties.KEY_ALGORITHM_EC, key.private.algorithm)
        val found = keys.find(key.alias)!!
        val signature = Signature.getInstance("SHA256withECDSA").run { initSign(found); update(secret); sign() }
        assertTrue(Signature.getInstance("SHA256withECDSA").run { initVerify(key.public); update(secret); verify(signature) })
        // 移除锁屏只影响动态码密钥，设备私钥仍可用
        ScreenLock.clear()
        assertTrue(Signature.getInstance("SHA256withECDSA").run { initSign(keys.find(key.alias)); update(secret); sign() }.isNotEmpty())
        keys.delete(key.alias)
        assertNull(keys.find(key.alias))
    }
}
