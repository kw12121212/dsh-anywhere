package work.keepwriting.dshanywhere

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.EnrollException
import work.keepwriting.core.VaultException

/** 绑定没有成功时，界面停在哪一步、怎么说明（phone-home-access/bind-by-scan）。 */
class HomeBindingMessageTest {
    // [req:phone-home-access#bind-by-scan]（remote-confirm-failure-keeps-old）
    @Test
    fun notConfirmedMessage() {
        val e = EnrollException(EnrollException.Reason.NOT_CONFIRMED)
        for (remote in listOf(false, true)) {
            val text = bindMessage(e, remote)
            assertTrue("没有确认成功" in text, text)
            assertTrue("重新运行登记命令" in text, text)
            assertFalse("等待中断" in text, text)
        }
        assertEquals(HomeBindingFlow.Step.Failed(bindMessage(e)), stepAfter(e), "这次登记已经作废，不能再确认一次")
        val others = VaultException.Reason.entries.map { VaultException(it) } + java.io.IOException("存储")
        for (other in others) assertEquals(HomeBindingFlow.Step.Unconfirmed(bindMessage(other)), stepAfter(other), "还没有保存，可以再确认一次")
    }
}
