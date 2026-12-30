package work.keepwriting.dshanywhere

import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import work.keepwriting.core.DeviceEnrollment
import work.keepwriting.core.EnrollException
import work.keepwriting.core.HomeAccess
import work.keepwriting.core.HomeAccess.Why
import work.keepwriting.core.RouteFailure
import work.keepwriting.core.RouteKind
import work.keepwriting.core.RouteStatus
import work.keepwriting.core.ServiceConfig
import work.keepwriting.core.VaultException

/**
 * 绑定家里电脑的进行状态（phone-home-access/bind-by-scan）。只负责线程与显示，流程与判断都在 core 的 [HomeAccess]。
 * 属于进程：确认身份会短暂离开界面，界面重建后要能接着显示。各方法在主线程调用。
 */
class HomeBindingFlow(private val graph: AppGraph) {
    sealed interface Step {
        data object Idle : Step
        /**
         * 等家里电脑按 y；[fingerprint] 供两边核对，生成密钥前为 null。[remote] 为远程登记，指纹在私聊里核对，
         * [pairing] 是预检通过后才有的配对码与登记目标；离开这一步就不再保留。
         */
        data class Waiting(val fingerprint: String?, val remote: Boolean, val pairing: DeviceEnrollment.Pairing? = null) : Step
        /** 家里已同意，正在请用户确认并保存。 */
        data object Confirming : Step
        /** 确认没有完成，可以再来一次，不用重新扫码。 */
        data class Unconfirmed(val message: String) : Step
        data class Failed(val message: String) : Step
        data object Done : Step
    }

    var step by mutableStateOf<Step>(Step.Idle)
        private set

    private var binding: HomeAccess.Binding? = null
    private val main = Handler(Looper.getMainLooper())

    val busy: Boolean get() = step is Step.Waiting || step is Step.Confirming || step is Step.Unconfirmed

    /** [text] 是二维码内容或粘贴的文字。已绑定同一个家、又不含注册码时只更新地址。 */
    fun start(text: String) {
        if (busy) return
        val b = try {
            graph.home.bind(text)
        } catch (e: HomeAccess.BindException) {
            if (e.reason == HomeAccess.BindException.Reason.NO_CODE && graph.home.bound) return updateAddresses(text)
            step = Step.Failed(bindMessage(e))
            return
        } catch (e: Exception) {
            step = Step.Failed(bindMessage(e))
            return
        }
        binding = b
        step = Step.Waiting(null, b.remote)
        Thread({
            try {
                var shown: String? = null
                b.request(onPairing = { show(b, Step.Waiting(shown, b.remote, it)) }) {
                    shown = it
                    show(b, Step.Waiting(it, b.remote))
                }
            } catch (e: Exception) {
                show(b, Step.Failed(bindMessage(e, b.remote)))
                return@Thread
            }
            main.post { if (binding === b) confirm(b) } // 与取消都在主线程，先取消就不会再请用户确认
        }, "home-bind").start()
    }

    /** 再请用户确认一次。 */
    fun confirmAgain() {
        val b = binding ?: return
        if (step is Step.Unconfirmed) confirm(b)
    }

    /** 停止等待，或放弃还没保存的登记。系统确认界面已经弹出或正在保存时不受理。 */
    fun cancel() {
        if (step is Step.Confirming || binding?.abandon() == false) return
        binding = null
        step = Step.Idle
    }

    /** 看过结果后回到初始状态。 */
    fun reset() { if (!busy) step = Step.Idle }

    private fun confirm(b: HomeAccess.Binding) {
        step = Step.Confirming
        Thread({
            try {
                b.finish()
            } catch (e: Exception) {
                show(b, stepAfter(e))
                return@Thread
            }
            main.post {
                if (binding === b) {
                    binding = null
                    step = Step.Done
                }
                graph.homeChanged()
            }
        }, "home-bind").start()
    }

    private fun updateAddresses(text: String) {
        step = Step.Confirming
        Thread({
            val result = try {
                graph.home.updateAddresses(text)
                Step.Done
            } catch (e: Exception) {
                Step.Failed(bindMessage(e))
            }
            main.post {
                step = result
                if (result == Step.Done) graph.homeChanged()
            }
        }, "home-bind").start()
    }

    /** 已被取消或取代的那次绑定，迟到的进展不再显示。 */
    private fun show(b: HomeAccess.Binding, next: Step) = main.post {
        if (binding !== b) return@post
        step = next
        if (next is Step.Failed) binding = null
    }
}

/** 确认并保存没有成功之后：家里没有确认的那次已经作废，要重新登记；其余的什么都没有改，可以再确认一次。 */
internal fun stepAfter(e: Exception): HomeBindingFlow.Step =
    if (e is EnrollException && e.reason == EnrollException.Reason.NOT_CONFIRMED) HomeBindingFlow.Step.Failed(bindMessage(e))
    else HomeBindingFlow.Step.Unconfirmed(bindMessage(e))

/** 绑定失败的说明：讲清楚原因和怎么办，不含任何输入原文。[remote] 为远程登记。 */
internal fun bindMessage(e: Exception, remote: Boolean = false): String = when (e) {
    is ServiceConfig.InvalidException -> when (e.category) {
        ServiceConfig.ErrorCategory.NOT_DSH1 -> tr("这不是绑定码。请扫描或粘贴家里电脑上登记命令显示的内容", "This is not a binding code. Scan or paste what the enroll command shows on your home computer")
        else -> tr("绑定码不完整或有误，请重新扫描或完整粘贴一行", "The binding code is incomplete or wrong. Scan again or paste the whole line")
    }
    is HomeAccess.BindException -> when (e.reason) {
        HomeAccess.BindException.Reason.NO_ROOTS -> tr("这个安装包没有内置家里的根证书，不能绑定。请换用正式发布的安装包", "This build has no home root certificate, so it cannot bind. Install an official release")
        HomeAccess.BindException.Reason.NO_CODE -> tr("这一行只有地址，没有注册码。请在家里电脑上重新运行登记命令", "This line has addresses but no enroll code. Run the enroll command again on your home computer")
        HomeAccess.BindException.Reason.OTHER_HOME -> tr("这一行是另一个家的地址，而且没有注册码，没有改动。要换到那个家，请在那边的电脑上运行登记命令", "This line belongs to another home and has no enroll code. Nothing changed. To switch, run the enroll command on that home's computer")
    }
    is EnrollException -> when (e.reason) {
        EnrollException.Reason.NO_LAN_ADDRESS -> tr("绑定码里没有家里的局域网地址，请检查家里电脑的设置", "The code has no home LAN address. Check the setup on your home computer")
        EnrollException.Reason.NO_LOCK_SCREEN -> tr("请先在系统设置里给手机设置锁屏密码或指纹，再来绑定", "Set a screen lock or fingerprint in system settings first, then bind")
        EnrollException.Reason.NO_SECURE_KEYS -> tr("手机的安全区无法生成密钥，不能绑定", "This phone cannot create keys in secure storage, so it cannot bind")
        EnrollException.Reason.UNREACHABLE -> if (remote) tr("连不上远程登记口。请确认手机能上网、设置里的 Tailscale 已连接，再请运维确认登记命令还在运行", "Cannot reach the remote enroll port. Make sure the phone is online and Tailscale is connected in Settings, then ask your operator to check that the enroll command is still running")
        else tr("连不上家里电脑。请确认手机连着家里的 Wi-Fi，电脑上的登记命令还在运行", "Cannot reach your home computer. Make sure the phone is on your home Wi-Fi and the enroll command is still running")
        EnrollException.Reason.NOT_HOME -> tr("对方不是你家的电脑（证书不对），没有提交任何内容", "That is not your home computer (wrong certificate). Nothing was sent")
        EnrollException.Reason.BAD_CODE -> tr("注册码无效、过期或已经用过，请在家里电脑上重新运行登记命令", "The enroll code is invalid, expired or already used. Run the enroll command again on your home computer")
        EnrollException.Reason.PAIR_REJECTED -> tr("配对码不正确或已作废，请重新发起：让运维重新运行登记命令，再用新的登记码绑定", "The pairing code was wrong or is no longer valid. Start again: ask your operator to rerun the enroll command, then bind with the new code")
        EnrollException.Reason.DECLINED -> tr("家里电脑没有同意这次绑定", "Your home computer declined this binding")
        EnrollException.Reason.INTERRUPTED -> tr("等待中断：超过 5 分钟没有确认，或电脑上的命令已退出", "Waiting stopped: no confirmation within 5 minutes, or the command on the computer has exited")
        EnrollException.Reason.BAD_REPLY -> tr("家里电脑返回的内容不对，请确认两边都是最新版本", "Your home computer sent an unexpected reply. Make sure both sides are up to date")
        EnrollException.Reason.NOT_CONFIRMED -> tr("绑定没有完成：家里没有确认成功，手机上原来的设置没有改变。请重新运行登记命令，再用新的登记码绑定", "Binding not completed: your home computer did not confirm it. Nothing on this phone changed. Run the enroll command again, then bind with the new code")
    }
    is VaultException -> when (e.reason) {
        VaultException.Reason.CANCELLED -> tr("还没有保存：你取消了确认。可以再确认一次，不用重新扫码", "Not saved yet: you cancelled. You can confirm again without scanning")
        VaultException.Reason.NEEDS_FOREGROUND -> tr("还没有保存：请回到这个页面再确认一次", "Not saved yet: come back to this page and confirm again")
        VaultException.Reason.FAILED, VaultException.Reason.KEY_LOST -> tr("还没有保存：没有通过确认，请再试一次", "Not saved yet: confirmation failed. Try again")
    }
    else -> tr("还没有保存：手机存储出错，请再试一次", "Not saved yet: phone storage failed. Try again")
}

/** 说明页的标题与说明；[problem] 来自连接前检查。 */
internal fun homeProblemText(problem: HomeAccess.CheckIn): Pair<String, String> = when (problem) {
    is HomeAccess.CheckIn.Confirm -> when (problem.why) {
        Why.CODE_REJECTED -> tr("动态码没有被接受", "The code was not accepted") to tr("请检查手机的日期和时间是否设为自动，然后再试", "Check that the phone's date and time are set automatically, then try again")
        Why.THROTTLED -> tr("尝试次数过多", "Too many attempts") to (problem.retryAfterSeconds?.let { tr("请 $it 秒后再试", "Try again in $it seconds") } ?: tr("请稍后再试", "Try again later"))
        Why.CANCELLED, Why.FAILED -> tr("还没有确认身份", "Identity not confirmed") to tr("用指纹或锁屏密码确认后，就能继续使用", "Confirm with your fingerprint or screen lock to continue")
        else -> tr("需要确认身份", "Confirm your identity") to tr("超过 7 天没有使用，或登录已满 30 天。确认一次即可继续", "You have not used it for 7 days, or 30 days have passed since signing in. Confirm once to continue")
    }
    is HomeAccess.CheckIn.Rebind -> when (problem.why) {
        Why.REVOKED -> tr("这台手机已被吊销", "This phone was revoked") to tr("家里电脑已经停用这台手机。如需继续使用，请回家重新绑定", "Your home computer has disabled this phone. Bind again at home to keep using it")
        Why.CERTIFICATE_EXPIRED -> tr("这台手机的证书已过期", "This phone's certificate has expired") to tr("请回家重新绑定", "Bind again at home")
        Why.KEY_LOST -> tr("需要重新绑定", "Binding needed again") to tr("手机移除过锁屏，原来的密钥已作废。请回家重新绑定", "The screen lock was removed, which destroyed the key. Bind again at home")
        else -> tr("家里没有这台手机的登记", "This phone is not registered at home") to tr("请回家重新绑定", "Bind again at home")
    }
    is HomeAccess.CheckIn.Impostor -> tr("连接不安全，已停止", "Connection stopped: not safe") to tr("${routeName(problem.route)}上的服务器不是你家的电脑，没有发送任何内容。换一个网络再试", "The server on the ${routeName(problem.route)} route is not your home computer. Nothing was sent. Try another network")
    HomeAccess.CheckIn.Ready, is HomeAccess.CheckIn.Unreachable -> "" to ""
}

internal fun routeName(kind: RouteKind): String = when (kind) {
    RouteKind.LAN -> tr("局域网", "LAN")
    RouteKind.RELAY -> tr("公网中转", "relay")
    RouteKind.TAILSCALE -> "Tailscale"
}

/** 当前路线，供设置页与连接详情显示。 */
internal fun routeText(status: RouteStatus): String = when (status.phase) {
    RouteStatus.Phase.CONNECTED -> status.route?.let(::routeName) ?: tr("未连接", "Not connected")
    RouteStatus.Phase.SWITCHING -> tr("正在切换", "Switching")
    RouteStatus.Phase.IDLE -> tr("未连接", "Not connected")
    RouteStatus.Phase.OFFLINE -> tr("连不上家里", "Home unreachable")
    RouteStatus.Phase.UNTRUSTED -> tr("已停止：对方不是你家的电脑", "Stopped: not your home computer")
}

/** 没有连上时逐条路线的原因（「路线名：原因」）；其余状态为空。 */
internal fun routeFailureTexts(status: RouteStatus): List<String> =
    status.failures.map { (kind, why) -> tr("${routeName(kind)}：${failureText(why)}", "${routeName(kind)}: ${failureText(why)}") }

private fun failureText(why: RouteFailure): String = when (why) {
    RouteFailure.TIMEOUT -> tr("连接超时", "timed out")
    RouteFailure.REFUSED -> tr("拒绝连接", "refused the connection")
    RouteFailure.DNS -> tr("找不到地址", "address not found")
    RouteFailure.UNTRUSTED -> tr("证书不受信任，不是你家的电脑", "certificate not trusted, not your home computer")
    RouteFailure.UNAVAILABLE -> tr("家里没有提供这条路线", "your home does not offer this route")
    RouteFailure.OTHER -> tr("连接失败", "connection failed")
}
