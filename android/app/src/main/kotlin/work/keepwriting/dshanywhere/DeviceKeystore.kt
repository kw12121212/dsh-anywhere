package work.keepwriting.dshanywhere

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import work.keepwriting.core.DeviceKey
import work.keepwriting.core.DeviceKeys
import work.keepwriting.core.Sealed
import work.keepwriting.core.SecretVault
import work.keepwriting.core.VaultException
import java.security.GeneralSecurityException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.ProviderException
import java.security.UnrecoverableKeyException
import java.security.spec.ECGenParameterSpec
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec

private const val PROVIDER = "AndroidKeyStore"

private fun keystore(): KeyStore = KeyStore.getInstance(PROVIDER).apply { load(null) }

/**
 * 设备私钥（device-sign-in/device-key-stays）：在系统 Keystore 里生成，不能导出。不要求用户确认——
 * 每次连接家里都要用它，后台同步时也一样。
 */
class KeystoreDeviceKeys : DeviceKeys {
    override fun create(): DeviceKey {
        val alias = "dsh-device-${UUID.randomUUID()}"
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            // 系统 TLS 实现自己算好摘要再请 Keystore 签名，所以必须允许 NONE
            .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA384, KeyProperties.DIGEST_SHA512)
            .build()
        val pair = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, PROVIDER).apply { initialize(spec) }.generateKeyPair()
        return DeviceKey(alias, pair.public, pair.private)
    }

    override fun find(alias: String): PrivateKey? = keystore().getKey(alias, null) as? PrivateKey

    override fun delete(alias: String) = keystore().deleteEntry(alias)
}

/**
 * 动态码密钥的保险箱：Keystore 的 AES-256-GCM 密钥，用户确认后才能使用（design: presence-by-api-level）。
 * Android 11 起每次使用单独授权，指纹与锁屏密码都可以；更早的系统里每次授权只认指纹，
 * 因此改用系统的确认锁屏界面，确认后 [CONFIRMED_SECONDS] 秒内有效。
 *
 * [foreground] 返回正在前台的界面；没有时不弹出确认，直接报 NEEDS_FOREGROUND。
 * [perUse] 只决定新密钥的授权方式，仪器测试用它在新系统上核对旧做法。
 */
class KeystoreSecretVault(
    context: Context,
    private val perUse: Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R,
    private val foreground: () -> ComponentActivity?,
) : SecretVault {
    private val keyguard = context.applicationContext.getSystemService(KeyguardManager::class.java)
    private val main = Handler(Looper.getMainLooper())

    override fun ready(): Boolean = keyguard.isDeviceSecure

    override fun seal(secret: ByteArray, context: ByteArray): Sealed = use({ findKey() ?: createKey() }, { init(Cipher.ENCRYPT_MODE, it) }, replaceLostKey = true) {
        updateAAD(context)
        Sealed(iv, doFinal(secret))
    }

    override fun open(sealed: Sealed, context: ByteArray): ByteArray =
        use({ findKey() ?: throw VaultException(VaultException.Reason.KEY_LOST) }, { init(Cipher.DECRYPT_MODE, it, GCMParameterSpec(128, sealed.iv)) }) {
            updateAAD(context)
            doFinal(sealed.data)
        }

    private fun <T> use(find: () -> SecretKey, init: Cipher.(SecretKey) -> Unit, replaceLostKey: Boolean = false, block: Cipher.() -> T): T =
        try {
            val key = find()
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            // 按密钥本身的授权方式走，而不是按当前系统版本：系统升级后旧密钥仍是「确认后一段时间内有效」
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !isTimeBound(key)) {
                cipher.init(key)
                confirmUseOf(cipher)
            } else {
                confirmScreenLock()
                cipher.init(key)
            }
            cipher.block()
        } catch (e: VaultException) {
            throw e
        } catch (e: KeyPermanentlyInvalidatedException) {
            // 锁屏被移除过。重新登记时换一把新的；取用时旧密文已经解不开
            if (!replaceLostKey) throw VaultException(VaultException.Reason.KEY_LOST)
            use(::createKey, init, block = block)
        } catch (_: GeneralSecurityException) {
            throw VaultException(VaultException.Reason.FAILED)
        } catch (_: ProviderException) { // Keystore 服务自身出错
            throw VaultException(VaultException.Reason.FAILED)
        }

    /** 移除锁屏后，Android 9 上旧密钥仍在，但一取就报内容损坏：当作已经丢失。 */
    private fun findKey(): SecretKey? = try {
        keystore().getKey(ALIAS, null) as? SecretKey
    } catch (_: UnrecoverableKeyException) {
        null
    }

    @Suppress("DEPRECATION") // Android 11 以前只有这个写法
    private fun createKey(): SecretKey {
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setUserAuthenticationRequired(true)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && perUse) {
            spec.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
        } else {
            spec.setUserAuthenticationValidityDurationSeconds(CONFIRMED_SECONDS)
        }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER).apply { init(spec.build()) }.generateKey()
    }

    private fun isTimeBound(key: SecretKey): Boolean =
        (SecretKeyFactory.getInstance(key.algorithm, PROVIDER).getKeySpec(key, KeyInfo::class.java) as KeyInfo).userAuthenticationValidityDurationSeconds > 0

    /** 系统确认框，授权 [cipher] 的这一次使用。 */
    @RequiresApi(Build.VERSION_CODES.R)
    private fun confirmUseOf(cipher: Cipher) = ask { activity, done ->
        val cancel = CancellationSignal()
        BiometricPrompt.Builder(activity)
            .setTitle(title())
            .setSubtitle(purpose())
            .setAllowedAuthenticators(Authenticators.BIOMETRIC_STRONG or Authenticators.DEVICE_CREDENTIAL)
            .build()
            .authenticate(
                BiometricPrompt.CryptoObject(cipher), cancel, activity.mainExecutor,
                object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = done(null)
                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = done(
                        when (errorCode) {
                            BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED, BiometricPrompt.BIOMETRIC_ERROR_CANCELED -> VaultException.Reason.CANCELLED
                            else -> VaultException.Reason.FAILED
                        },
                    )
                },
            )
        cancel::cancel
    }

    /** 系统的确认锁屏界面，指纹或锁屏密码都可以。 */
    @Suppress("DEPRECATION") // 只有它能在 Android 11 以前同时接受指纹与锁屏密码
    private fun confirmScreenLock() = ask { activity, done ->
        val intent = keyguard.createConfirmDeviceCredentialIntent(title(), purpose())
        if (intent == null) {
            done(VaultException.Reason.FAILED)
            return@ask {}
        }
        lateinit var launcher: ActivityResultLauncher<android.content.Intent>
        launcher = activity.activityResultRegistry.register("dsh-confirm-${UUID.randomUUID()}", ActivityResultContracts.StartActivityForResult()) {
            launcher.unregister()
            done(if (it.resultCode == Activity.RESULT_OK) null else VaultException.Reason.CANCELLED)
        }
        try {
            launcher.launch(intent)
        } catch (e: Exception) {
            launcher.unregister()
            throw e
        }
        launcher::unregister
    }

    /** 在主线程弹出确认并等待结果；[start] 返回放弃等待时的收尾动作。 */
    private fun ask(start: (ComponentActivity, done: (VaultException.Reason?) -> Unit) -> () -> Unit) {
        check(Looper.myLooper() != Looper.getMainLooper()) { "等待用户确认不能占用主线程" }
        val answer = CompletableFuture<VaultException.Reason?>()
        var abandon: () -> Unit = {}
        main.post {
            try {
                val activity = foreground()
                if (activity == null) answer.complete(VaultException.Reason.NEEDS_FOREGROUND)
                else if (!answer.isDone) abandon = start(activity) { answer.complete(it) }
            } catch (_: Exception) {
                answer.complete(VaultException.Reason.FAILED)
            }
        }
        val reason = try {
            answer.get(ANSWER_MINUTES, TimeUnit.MINUTES)
        } catch (e: Exception) {
            // 界面被销毁时系统不会回调；不能让登录一直占着
            answer.complete(VaultException.Reason.CANCELLED)
            main.post { abandon() }
            if (e !is TimeoutException) throw e
            VaultException.Reason.CANCELLED
        }
        reason?.let { throw VaultException(it) }
    }

    private fun title() = tr("确认是你本人", "Confirm it's you")
    private fun purpose() = tr("用于登录家里的 dsh", "To sign in to dsh at home")

    private companion object {
        const val ALIAS = "dsh-totp"
        const val CONFIRMED_SECONDS = 10
        const val ANSWER_MINUTES = 2L
    }
}
