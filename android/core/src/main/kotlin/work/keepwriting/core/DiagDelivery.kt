package work.keepwriting.core

/** 一批诊断报告发送后怎么处理。 */
enum class DiagDelivery {
    DONE, DISCARD, KEEP;

    companion object {
        /**
         * [status] 为 null 表示没有收到响应。发往家里（[home]）时，证书、会话与限流问题解决后还能送达，所以保留；
         * 用户自己填的地址沿用「4xx 丢弃」。
         */
        fun of(status: Int?, home: Boolean): DiagDelivery = when {
            status == null -> KEEP
            status in 200..299 -> DONE
            home && status in setOf(401, 403, 429) -> KEEP
            status in 400..499 -> DISCARD
            else -> KEEP
        }
    }
}
