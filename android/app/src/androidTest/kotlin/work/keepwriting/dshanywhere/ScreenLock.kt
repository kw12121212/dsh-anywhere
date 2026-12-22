package work.keepwriting.dshanywhere

import android.content.Intent
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/**
 * 在设备上设置锁屏密码，并像用户那样回答系统的确认界面。会改动设备锁屏，只在测试用的模拟器或测试机上运行。
 * 参数 confirmBy=finger 时不动锁屏设置，确认由外部按指纹回答。
 */
internal object ScreenLock {
    private const val PIN = "4826"
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val byFinger = InstrumentationRegistry.getArguments().getString("confirmBy") == "finger"

    fun shell(command: String): String =
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command)).use { String(it.readBytes()) }

    fun set() { if (!byFinger) shell("locksettings set-pin $PIN") }
    fun clear() { if (!byFinger) shell("locksettings clear --old $PIN") }

    fun openApp(): ComponentActivity {
        shell("input keyevent KEYCODE_WAKEUP")
        val intent = Intent(instrumentation.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return instrumentation.startActivitySync(intent) as ComponentActivity
    }

    /** 系统确认界面是否在最前。 */
    fun asking(): Boolean = shell("dumpsys window").lineSequence()
        .any { "mCurrentFocus" in it && ("BiometricPrompt" in it || "ConfirmDevice" in it || "ConfirmLock" in it) }

    private fun gone(withinMs: Long): Boolean {
        val until = SystemClock.uptimeMillis() + withinMs
        while (asking()) {
            if (SystemClock.uptimeMillis() > until) return false
            SystemClock.sleep(200)
        }
        return true
    }

    /** 执行 [action]，期间每次出现确认界面都作答；返回结果与出现的次数。 */
    fun <T> answering(accept: Boolean = true, action: () -> T): Pair<Result<T>, Int> {
        val asked = AtomicInteger()
        var done = false
        val user = thread {
            while (!done) {
                if (asking()) {
                    asked.incrementAndGet()
                    SystemClock.sleep(700) // 等输入框取得焦点
                    if (byFinger && accept) gone(60_000)
                    else if (accept) { shell("input text $PIN"); shell("input keyevent KEYCODE_ENTER") } else shell("input keyevent KEYCODE_BACK")
                    // 第一次返回键可能只收起了键盘。确认界面已经收起时不能再按，否则会把 App 退到后台
                    if (!accept && !gone(1_500)) shell("input keyevent KEYCODE_BACK")
                    gone(5_000)
                }
                SystemClock.sleep(200)
            }
        }
        val result = runCatching(action)
        done = true
        user.join()
        return result to asked.get()
    }
}
