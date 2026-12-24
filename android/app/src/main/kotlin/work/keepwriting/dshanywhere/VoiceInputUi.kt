package work.keepwriting.dshanywhere

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.delay
import work.keepwriting.core.VoiceInput
import java.io.ByteArrayOutputStream
import java.util.Base64

/**
 * 离线录音的聊天归属快照（offline-voice-target）：开始录音那一刻取自页面所在的聊天，随离线 WAV 回调原样带回 controller 入队。
 * 切聊天后 controller 的当前聊天 / 会话 / 对账窗口都已指向新聊天，行只能按这份快照建；[window] 是此刻已知的最大顺序值，
 * 决定本地行何时与服务端消息对账确认，入队后不再重算。
 */
data class OfflineVoiceTarget(val chatKey: String, val chatId: String, val sessionId: String, val window: Long)

/**
 * 语音听写 UI（dsbot043-voice-input）：按住麦克风录音、松开转写，文字经 [onText] 追加插入
 * 输入框（不自动发送）。录音 16kHz 单声道 16-bit PCM 只在内存（AudioRecord 读进
 * ByteArrayOutputStream），结束封装 WAV 转 base64 立即丢弃；超 120 秒本地截断提示。
 * speech-transcribe 失败显示服务端原因；RECORD_AUDIO 未授权时提示去系统设置开启。
 * 音频内容不写日志与磁盘。
 * 离线查看（offline-media-outbox）：[offlineAvailable] 为真时松开不转写，WAV 字节连同开始录音时的聊天归属
 * （[OfflineVoiceTarget]，经 [captureOfflineTarget] 在 [start] 时快照）交给 [onRecordedOffline] 作为待转写语音行排进
 * 原聊天的离线队列（由页面把录音写入应用私有暂存目录），联网后自动转写发送；录音前队列不可用或拿不到归属则提示不录。
 */
@Stable
class VoiceDictation(
    private val transcribe: (audioBase64: String, onDone: (text: String?, error: String?) -> Unit) -> Unit,
) {
    var recording by mutableStateOf(false)
        private set
    var busy by mutableStateOf(false)
        private set
    /** 瞬时提示（截断/权限/失败），显示数秒后自动清除；[messageSeq] 每次递增供提示行重新计时。 */
    var message by mutableStateOf<String?>(null)
        private set
    var messageSeq by mutableIntStateOf(0)
        private set
    /** 是否已申请过一次权限（拒绝后不再弹系统对话框，直接提示去设置——「不反复申请」）。 */
    var permissionAsked by mutableStateOf(false)

    /** 当前处于离线查看：松开后不转写，录音交给 [onRecordedOffline]（页面接到聊天控制器）。 */
    var offlineAvailable: () -> Boolean = { false }

    /** 离线时还能不能再录一条排进队列（该聊天有会话且队列未满）；为假时按住即提示、不开始录音。 */
    var canQueueOffline: () -> Boolean = { false }

    /** 开始录音时取聊天归属快照（页面按自己所在的 botId / roomId 向 controller 要）；拿不到返回 null。主线程调用。 */
    var captureOfflineTarget: () -> OfflineVoiceTarget? = { null }

    /** 离线录音完成（WAV 字节；已过 300ms 门槛，未被丢弃）连同开始录音时的聊天归属，主线程回调；归属拿不到时为 null。 */
    var onRecordedOffline: (ByteArray, OfflineVoiceTarget?) -> Unit = { _, _ -> }

    private val main = android.os.Handler(android.os.Looper.getMainLooper())
    private var recorder: PcmRecorder? = null

    /** 开始录音那一刻的聊天归属（offline-voice-target）：实例私有、只在主线程读写；切聊天后回调仍按它入队到原聊天。 */
    private var offlineTarget: OfflineVoiceTarget? = null

    /** 显示一条瞬时提示（权限拒绝等页面侧触发）。 */
    fun showHint(text: String) {
        message = text
        messageSeq += 1
    }

    /** 开始录音；无权限或占用失败时给出提示并保持未开始。 */
    fun start(context: Context) {
        if (recording || busy) return
        // 聊天归属在开始录音时快照（offline-voice-target）：必须在上面这道重复 / 忙碌守卫之后——录音中再次触发会用当前聊天
        // 覆盖进行中录音的归属；在线开始也快照，录音途中变离线时松手仍按原聊天入队
        val offline = offlineAvailable()
        offlineTarget = captureOfflineTarget()
        // 离线查看时先拦队列已满 / 会话未就绪（含拿不到归属），不白录（offline-media-outbox）
        if (offline && (!canQueueOffline() || offlineTarget == null)) {
            message = tr("离线队列已满或会话未就绪，先删除一些排队内容", "The offline queue is full or the session isn't ready. Remove some queued items first")
            messageSeq += 1
            return
        }
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            message = tr("需要麦克风权限，请在系统设置中开启", "Microphone permission is needed; enable it in system settings")
            messageSeq += 1
            return
        }
        val r = PcmRecorder(onLimit = {
            // 120 秒先达限：读线程回调，转到主线程立即截断+转写（不等手指松开）
            main.post { stopAndTranscribe() }
        })
        if (!r.start()) {
            message = tr("麦克风不可用", "Microphone is unavailable")
            messageSeq += 1
            return
        }
        recorder = r
        recording = true
    }

    /**
     * 结束录音并发起转写；录音过短（<300ms）视为误触丢弃。离线查看时不转写：WAV 连同开始录音时的聊天归属交给
     * [onRecordedOffline] 排进原聊天的离线队列（不插入输入框），120 秒截断仍按已录内容排队。
     */
    fun stopAndTranscribe() {
        val r = recorder ?: return
        recorder = null
        recording = false
        val pcm = r.stop()
        if (pcm == null || pcm.size < VoiceInput.SAMPLE_RATE * 2 * 3 / 10) return
        if (r.truncated) showHint(tr("已达 120 秒上限，已截断", "Reached the 120-second limit; truncated"))
        if (offlineAvailable()) {
            // 归属取开始录音时的快照（切聊天后 controller 的当前聊天已是别的聊天，不能现取）；实例里没有才现取一次，
            // 拿不到就是 null，controller 会拒绝并提示，不回落到当前聊天。在主线程取好再进线程
            val target = offlineTarget ?: captureOfflineTarget()
            // WAV 封装（近 120 秒约 5MiB）放后台线程，回调转主线程
            Thread {
                val wav = VoiceInput.wav(pcm)
                main.post { onRecordedOffline(wav, target) }
            }.start()
            return
        }
        busy = true
        // WAV 封装与 base64（近 120 秒录音约 5MiB 字符串）放后台线程，转写回调已由连接层转回主线程
        Thread {
            val audioBase64 = Base64.getEncoder().encodeToString(VoiceInput.wav(pcm))
            transcribe(audioBase64) { text, error ->
                busy = false
                if (error != null) showHint(error)
                else if (!text.isNullOrEmpty()) onTranscribed(text)
            }
        }.start()
    }

    /** 转写文字插入（页面把 [onText] 接到输入框追加）。 */
    var onTranscribed: (String) -> Unit = {}

    fun clearMessage() {
        message = null
    }
}

/**
 * 听写实例的留存表（voice-dictation-return）：按聊天键保存 [VoiceDictation]，由聊天 controller 持有、随连接存活。
 * 不能放在页面组合里：经典壳每个聊天一份独立的页面组合，离开即销毁，表也跟着没了，切回原聊天取不回原实例。
 * 只在主线程（页面组合）访问。
 */
class VoiceDictationStore {
    private val instances = HashMap<Any?, VoiceDictation>()

    /** 取回 [key] 的原实例，没有才新建。 */
    fun instance(key: Any?, transcribe: (audioBase64: String, onDone: (text: String?, error: String?) -> Unit) -> Unit): VoiceDictation =
        instances.getOrPut(key) { VoiceDictation(transcribe) }
}

/**
 * 页面级听写状态（transcribe 通道随连接提供）。
 * [key] 按聊天隔离（调用方传草稿键），实例留在 [store]（controller 持有）里。切到别的聊天用新实例，旧实例保留旧页面的
 * onTranscribed，迟到的转写只落到旧聊天的草稿，不会追加进新聊天的输入框；切回原聊天取回原实例，页面把 onTranscribed 等回调
 * 重新接到当前输入框，迟到的文字能显示且不重复。页面组合跨聊天存活（像素办公面板）或随聊天重建（经典壳）都成立。
 */
@Composable
fun rememberVoiceDictation(store: VoiceDictationStore, key: Any?, transcribe: (audioBase64: String, onDone: (text: String?, error: String?) -> Unit) -> Unit): VoiceDictation =
    remember(store, key) { store.instance(key, transcribe) }

/**
 * 16kHz 单声道 16-bit PCM 录音器：读线程进内存，达 [VoiceInput.pcmLimit]（120 秒先达限）
 * 置截断并回调 [onLimit]（读线程调用，接收方自行转主线程）；[stop] 返回 PCM 字节。只进内存，不落磁盘。
 */
private class PcmRecorder(private val onLimit: () -> Unit) {
    var truncated = false
        private set
    private var record: AudioRecord? = null
    private var thread: Thread? = null
    private val out = ByteArrayOutputStream()
    @Volatile
    private var running = false

    @SuppressLint("MissingPermission") // start 前调用方已检查权限
    fun start(): Boolean {
        val minBuf = AudioRecord.getMinBufferSize(VoiceInput.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minBuf <= 0) return false
        val r = try {
            AudioRecord(MediaRecorder.AudioSource.MIC, VoiceInput.SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, minBuf * 2)
        } catch (_: Exception) {
            return false
        }
        if (r.state != AudioRecord.STATE_INITIALIZED) {
            r.release()
            return false
        }
        record = r
        running = true
        r.startRecording()
        if (r.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
            // 麦克风被占用等：初始化成功但没真正开始录，及时失败而不是静默录空
            running = false
            r.release()
            record = null
            return false
        }
        val limit = VoiceInput.pcmLimit()
        thread = Thread {
            val buf = ShortArray(minBuf / 2)
            while (running) {
                val n = r.read(buf, 0, buf.size)
                if (n <= 0) break
                val bytes = ByteArray(n * 2)
                for (i in 0 until n) {
                    bytes[i * 2] = (buf[i].toInt() and 0xff).toByte()
                    bytes[i * 2 + 1] = ((buf[i].toInt() shr 8) and 0xff).toByte()
                }
                synchronized(out) { out.write(bytes) }
                if (out.size() >= limit) {
                    truncated = true
                    running = false
                    onLimit()
                }
            }
        }.also { it.start() }
        return true
    }

    fun stop(): ByteArray? {
        running = false
        thread?.join(1000)
        thread = null
        record?.let {
            try {
                if (it.state == AudioRecord.STATE_INITIALIZED) it.stop()
            } catch (_: Exception) {
            }
            it.release()
        }
        record = null
        val pcm = synchronized(out) { out.toByteArray() }
        out.reset()
        return pcm
    }
}

/** 麦克风按钮：按住录音（图标着色），松开转写（进度占位）；首次按住申请权限，之后未授权直接提示去设置。 */
@Composable
fun VoiceDictationButton(d: VoiceDictation) {
    val context = LocalContext.current
    val holdToTalkLabel = tr("按住说话", "Hold to talk")
    val permissionHint = tr("需要麦克风权限，请在系统设置中开启", "Microphone permission is needed; enable it in system settings")
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (!granted) d.showHint(permissionHint)
    }
    if (d.busy) {
        Box(modifier = Modifier.size(48.dp), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp)
        }
        return
    }
    Box(
        modifier = Modifier
            .size(48.dp)
            .semantics { contentDescription = holdToTalkLabel }
            .pointerInput(d) {
                detectTapGestures(onPress = {
                    if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                        // 只申请一次：拒绝后不再弹系统对话框，直接提示去系统设置（「不反复申请」）
                        if (!d.permissionAsked) {
                            d.permissionAsked = true
                            permission.launch(Manifest.permission.RECORD_AUDIO)
                        } else {
                            d.showHint(permissionHint)
                        }
                        return@detectTapGestures
                    }
                    d.start(context)
                    try {
                        awaitRelease()
                    } finally {
                        d.stopAndTranscribe()
                    }
                })
            },
        contentAlignment = Alignment.Center,
    ) {
        // 麦克风图标（icons-core 无 Mic，自绘：胶囊体 + 支架竖线 + 底座横线）
        val tint = if (d.recording) MaterialTheme.colorScheme.primary else LocalContentColor.current
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(
                modifier = Modifier.size(width = 12.dp, height = 18.dp)
                    .background(tint, RoundedCornerShape(6.dp)),
            )
            Box(
                modifier = Modifier.size(width = 2.dp, height = 4.dp).background(tint),
            )
            Box(
                modifier = Modifier.size(width = 16.dp, height = 2.dp).background(tint),
            )
        }
    }
}

/** 瞬时提示行（截断/权限/转写失败）：显示 6 秒后自动清除（按序号重计时，同文案再现也重新计）。 */
@Composable
fun VoiceDictationNotice(d: VoiceDictation) {
    val msg = d.message ?: return
    LaunchedEffect(d.messageSeq) {
        delay(6000)
        d.clearMessage()
    }
    Text(
        msg,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp),
    )
}
