package work.keepwriting.core

/**
 * SSE 帧解析器（dsbot-api-client，契约来自 ds-bot feed.js 与 spike 实测）：
 * GET /api/bot/feed 返回 text/event-stream，帧形态为 `event: <名>\ndata: <JSON>\n\n`，
 * 行间穿插 `: keepalive` 注释（每 20s），data 允许多行（以 \n 拼接）。解析器无 IO、
 * 可增量喂入任意切分的字节——传输层读到多少喂多少，跨块半行由内部缓冲衔接。
 *
 * DS-Bot 0.4.3 起每帧带 `id: <boot>:<seq>`，连接约 6 秒后由服务端轮换关闭（队列空时先写
 * `: rotate` 注释），重连以 Last-Event-ID 续传（tech/dsbot-api 的 feed-rotation-resume-043）：
 * [lastEventId] 按 SSE 规范记录最近一个已派发帧的 id（跨帧保持、只在收帧时更新），[rotated] 记录是否收到轮换注释。
 */
class SseParser {
    data class Frame(val event: String, val data: String, val id: String? = null)

    private val buffer = StringBuilder()
    private var eventName: String? = null
    private val dataLines = mutableListOf<String>()
    private var frameId: String? = null
    private var sawId = false

    /** 最近收到的事件 id（0.3.10 无 id 行时保持 null）。 */
    var lastEventId: String? = null
        private set

    /** 是否收到服务端轮换注释 `: rotate`。 */
    var rotated: Boolean = false
        private set

    /** 喂入一段文本，返回其中完整收帧的帧（0 到多个；半行留在缓冲）。 */
    fun feed(chunk: String): List<Frame> {
        val out = mutableListOf<Frame>()
        buffer.append(chunk)
        while (true) {
            val nl = buffer.indexOf('\n')
            if (nl < 0) break
            val line = buffer.substring(0, nl).trimEnd('\r')
            buffer.delete(0, nl + 1)
            when {
                line.startsWith(":") -> if (line.substring(1).trim() == "rotate") rotated = true // 注释/保活/轮换
                line.startsWith("event:") -> eventName = line.substringAfter(':').trim()
                line.startsWith("data:") -> dataLines.add(line.substringAfter(':').trim())
                line == "id" || line.startsWith("id:") -> {
                    // SSE 规范：含 NUL 的 id 忽略；空 id 清空「最近 id」
                    val id = line.substringAfter(':', "").trim()
                    if ('\u0000' !in id) {
                        frameId = id.ifEmpty { null }
                        sawId = true
                    }
                }
                line.isEmpty() -> {
                    // 空行收帧：有 data 才是帧边界，没有则只是心跳间隔
                    if (dataLines.isNotEmpty()) {
                        out.add(Frame(eventName ?: "message", dataLines.joinToString("\n"), frameId))
                        // SSE 规范：「最近事件 id」在帧派发时才更新——id 行后、帧尾前断开的半帧不得推进续传游标（否则该帧永久丢失）
                        if (sawId) lastEventId = frameId
                    }
                    eventName = null
                    dataLines.clear()
                    frameId = null
                    sawId = false
                }
                // 其余行（retry: 等本协议未用）忽略
            }
        }
        return out
    }

    /** 流结束时冲刷：缓冲里残留的完整 data 行收为最后一帧（无空行结尾的宽容处理）。 */
    fun finish(): List<Frame> {
        val out = mutableListOf<Frame>()
        if (buffer.isNotEmpty()) {
            val rest = feed("\n")
            out.addAll(rest)
        }
        if (dataLines.isNotEmpty()) {
            out.add(Frame(eventName ?: "message", dataLines.joinToString("\n"), frameId))
            if (sawId) lastEventId = frameId
            eventName = null
            dataLines.clear()
            frameId = null
            sawId = false
        }
        return out
    }
}
