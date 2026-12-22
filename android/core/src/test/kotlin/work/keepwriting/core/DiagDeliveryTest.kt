package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals

/** 诊断上报的结果判断（phone-home-access 的 home-updates-and-diagnostics；没绑定时沿用 send-path-and-queue）。 */
class DiagDeliveryTest {
    @Test
    fun homeKeepsReportsThatMayStillBeDelivered() {
        val want = mapOf(
            null to (DiagDelivery.KEEP to DiagDelivery.KEEP), 200 to (DiagDelivery.DONE to DiagDelivery.DONE), 202 to (DiagDelivery.DONE to DiagDelivery.DONE),
            400 to (DiagDelivery.DISCARD to DiagDelivery.DISCARD), 413 to (DiagDelivery.DISCARD to DiagDelivery.DISCARD),
            401 to (DiagDelivery.KEEP to DiagDelivery.DISCARD), 403 to (DiagDelivery.KEEP to DiagDelivery.DISCARD), 429 to (DiagDelivery.KEEP to DiagDelivery.DISCARD),
            302 to (DiagDelivery.KEEP to DiagDelivery.KEEP), 500 to (DiagDelivery.KEEP to DiagDelivery.KEEP), 503 to (DiagDelivery.KEEP to DiagDelivery.KEEP),
        )
        for ((status, w) in want) assertEquals(w, DiagDelivery.of(status, home = true) to DiagDelivery.of(status, home = false), "$status")
    }
}
