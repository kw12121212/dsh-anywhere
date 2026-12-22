package work.keepwriting.core

import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.MultiFormatReader
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.common.HybridBinarizer

/** 从相机的灰度画面里找绑定二维码（phone-home-access/bind-by-scan）。 */
object QrScan {
    sealed interface Seen {
        /** 家里终端的绑定码；内容含注册码，不进日志。 */
        data class Home(val text: String) : Seen {
            override fun toString() = "Home"
        }
        /** 扫到了，但不是绑定码。 */
        data object Other : Seen
    }

    private val HINTS = mapOf(
        DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
        DecodeHintType.TRY_HARDER to true,
        DecodeHintType.ALSO_INVERTED to true, // 深色终端里的码是反色的
    )

    /** [luma] 每行 [rowStride] 字节、有效宽 [width]。没有二维码时返回 null。 */
    fun read(luma: ByteArray, width: Int, height: Int, rowStride: Int): Seen? {
        val text = try {
            val source = PlanarYUVLuminanceSource(luma, rowStride, height, 0, 0, width, height, false)
            MultiFormatReader().decode(BinaryBitmap(HybridBinarizer(source)), HINTS).text
        } catch (_: Exception) { // 没找到，或画面数据不完整
            return null
        }
        return if (text.startsWith("dsh1;")) Seen.Home(text) else Seen.Other
    }
}
