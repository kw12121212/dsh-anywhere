package work.keepwriting.dshanywhere

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.dshanywhere.UpdateManager.State

/** 检查或下载进行中时，新的检查 / 下载请求一律忽略（fix-android-update-concurrent-download）：
 *  纯函数 [updateOperationBusy] 只看状态，不依赖 Android 运行时。 */
class UpdateOperationBusyTest {
    @Test
    fun busyBlocksCheckAndDownload() {
        assertTrue(updateOperationBusy(State.CHECKING), "检查进行中应视为忙")
        assertTrue(updateOperationBusy(State.DOWNLOADING), "下载进行中应视为忙")
        for (idle in listOf(State.IDLE, State.UP_TO_DATE, State.AVAILABLE, State.READY_TO_INSTALL, State.FAILED)) {
            assertFalse(updateOperationBusy(idle), "$idle 不应视为忙")
        }
    }
}
