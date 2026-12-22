package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/** 从相机画面里识别家里终端的二维码（phone-home-access 的 bind-by-scan）。 */
class QrScanTest {
    private val code = "dsh1;origin=https://home.test:18791;lan=192.168.0.122:18791;relay=203.0.113.10:18791;enroll=0123456789abcdef0123456789abcdef"

    /** 画成一帧灰度图：[turns] 次 90 度旋转，行宽比画面宽（相机常见），带亮度噪声；[inverted] 为深色终端里的反色码。 */
    private fun frame(text: String, turns: Int = 0, inverted: Boolean = false): Triple<ByteArray, IntArray, Int> {
        val qr = assertNotNull(QrMatrix.encode(text))
        val scale = 5
        val side = (qr.size + 2 * QrMatrix.QUIET) * scale
        val width = side + 160
        val height = side + 90
        val stride = width + 32
        val noise = java.util.Random(7)
        val out = ByteArray(stride * height)
        for (y in 0 until height) for (x in 0 until width) {
            var (mx, my) = (x - 80).floorDiv(scale) - QrMatrix.QUIET to (y - 45).floorDiv(scale) - QrMatrix.QUIET
            repeat(turns) { val t = mx; mx = my; my = qr.size - 1 - t }
            val dark = mx in 0 until qr.size && my in 0 until qr.size && qr.isDark(mx, my)
            out[y * stride + x] = ((if (dark != inverted) 50 else 190) + noise.nextInt(30)).toByte()
        }
        return Triple(out, intArrayOf(width, height), stride)
    }

    private fun scan(text: String, turns: Int = 0, inverted: Boolean = false): QrScan.Seen? {
        val (luma, size, stride) = frame(text, turns, inverted)
        return QrScan.read(luma, size[0], size[1], stride)
    }

    @Test
    fun readsHomeCodeInAnyOrientation() {
        for (turns in 0..3) assertEquals(QrScan.Seen.Home(code), scan(code, turns), "$turns")
        assertEquals(QrScan.Seen.Home(code), scan(code, inverted = true), "深色终端")
    }

    @Test
    fun otherCodesAreNotAdopted() {
        for (text in listOf("https://example.test/?token=1", "dsh2;origin=https://home.test", "DSH1;x")) assertEquals(QrScan.Seen.Other, scan(text), text)
        assertNull(QrScan.read(ByteArray(200 * 200) { 120 }, 200, 200, 200))
        assertNull(QrScan.read(ByteArray(10), 200, 200, 200), "尺寸对不上时不崩溃")
    }

    @Test
    fun codeStaysOutOfText() = assertEquals("Home", QrScan.Seen.Home(code).toString())
}
