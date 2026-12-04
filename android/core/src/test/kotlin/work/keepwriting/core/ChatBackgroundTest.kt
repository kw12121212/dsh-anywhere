package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * 聊天背景纯逻辑测试（dsbot043-appearance）：
 * 覆盖三形态背景解码（color/gradient/image）与 blur/dim/surface/fit/angle 边界回落、
 * 自身背景/团队背景/生效背景的合成规则、0.4.3 门控（imageLimits 字段存在）、
 * 摘要文案（中英）、本地校验（hex/角度）、CSS 角度→画布端点换算、
 * background-picture 应答解码与 set-chat-background 请求体字面值。
 * 形态按 ds-bot 0.4.3 src/shared/appearance.js cleanBackground 与 FINDINGS 第 56 节实测。
 */
class ChatBackgroundTest {
    private fun obj(text: String) = Json.parse(text) as Json.Value.Object

    private val state = """
        {"mainBotIds":["m1"],
         "bots":[
           {"id":"m1","name":"Main","background":{"kind":"gradient","from":"#9AB6FF","to":"#F7C6D9","angle":90,"blur":4}},
           {"id":"b2","name":"Plain"}
         ],
         "rooms":[
           {"id":"r1","name":"Room","background":{"kind":"image","image":"${"a".repeat(64)}","fit":"tile","dim":20,"surface":100}}
         ],
         "prefs":{"appearance":{"background":{"kind":"color","color":"#223344"}}},
         "imageLimits":{"maxImageBytes":16777216}}
    """

    @Test
    fun decodesAllKindsWithParams() {
        val s = obj(state)
        val bot = ChatBackground.own(s, "m1", null)!!
        val grad = bot.kind as ChatBackground.Kind.Gradient
        assertEquals(0x9AB6FF, grad.from)
        assertEquals(0xF7C6D9, grad.to)
        assertEquals(90, grad.angle)
        assertEquals(4, bot.blur)
        assertEquals(0, bot.dim)
        assertNull(bot.surface)
        val room = ChatBackground.own(s, null, "r1")!!
        val img = room.kind as ChatBackground.Kind.Image
        assertEquals("a".repeat(64), img.id)
        assertEquals("tile", img.fit)
        assertEquals(20, room.dim)
        assertEquals(100, room.surface)
        val team = ChatBackground.team(s)!!
        assertEquals(0x223344, (team.kind as ChatBackground.Kind.Color).color)
    }

    @Test
    fun malformedBackgroundsFallBack() {
        // 形态不符：当作未设置（对齐网页端 readAppearance 丢弃不可用字段）
        assertNull(ChatBackground.decode(null))
        assertNull(ChatBackground.decode(obj("""{}""")))
        assertNull(ChatBackground.decode(obj("""{"kind":"spike"}""")))
        assertNull(ChatBackground.decode(obj("""{"kind":"color","color":"#xyz"}""")))
        assertNull(ChatBackground.decode(obj("""{"kind":"gradient","from":"#112233"}""")))
        assertNull(ChatBackground.decode(obj("""{"kind":"image","image":"nothex"}""")))
        // 越界参数回落：blur>40、dim>80、surface<70 不取；angle 缺省 180、fit 缺省 cover
        val over = ChatBackground.decode(obj("""{"kind":"color","color":"#112233","blur":41,"dim":81,"surface":69}"""))!!
        assertEquals(0, over.blur)
        assertEquals(0, over.dim)
        assertNull(over.surface)
        val grad = ChatBackground.decode(obj("""{"kind":"gradient","from":"#112233","to":"#445566"}"""))!!
        assertEquals(180, (grad.kind as ChatBackground.Kind.Gradient).angle)
        val img = ChatBackground.decode(obj("""{"kind":"image","image":"${"0".repeat(64)}","fit":"weird"}"""))!!
        assertEquals("cover", (img.kind as ChatBackground.Kind.Image).fit)
        assertNull(ChatBackground.own(obj("""{"bots":[{"id":"b"}]}"""), "b", null))
    }

    @Test
    fun effectiveOwnOverridesTeam() {
        val s = obj(state)
        // 自身背景优先；未设置的 Bot 跟随团队背景
        assertTrue(ChatBackground.effective(s, "m1", null)!!.kind is ChatBackground.Kind.Gradient)
        assertTrue(ChatBackground.effective(s, "b2", null)!!.kind is ChatBackground.Kind.Color)
        assertTrue(ChatBackground.effective(s, null, "r1")!!.kind is ChatBackground.Kind.Image)
        // 未知 id 无自身背景 → 跟随团队背景
        assertTrue(ChatBackground.effective(s, "nope", "nope-room")!!.kind is ChatBackground.Kind.Color)
        // 都无 → null（不渲染任何层）；0.3.10 state（无 imageLimits、无任何背景）同样 null
        assertNull(ChatBackground.effective(obj("""{"bots":[],"rooms":[]}"""), "x", null))
        // 0.4.3 门控：imageLimits 始终下发；0.3.10 无此键
        assertTrue(ChatBackground.isSupported(s))
        assertFalse(ChatBackground.isSupported(obj("""{"bots":[]}""")))
        assertFalse(ChatBackground.isSupported(null))
    }

    @Test
    fun summariesAndLabels() {
        val bg = ChatBackground.decode(obj("""{"kind":"color","color":"#223344"}"""))!!
        assertEquals(I18n.tr("颜色 #223344", "Color #223344"), ChatBackground.summary(bg))
        val grad = ChatBackground.decode(obj("""{"kind":"gradient","from":"#9ab6ff","to":"#f7c6d9","angle":90}"""))!!
        assertEquals(I18n.tr("渐变 #9ab6ff→#f7c6d9", "Gradient #9ab6ff→#f7c6d9"), ChatBackground.summary(grad))
        val img = ChatBackground.decode(obj("""{"kind":"image","image":"${"a".repeat(64)}","fit":"contain"}"""))!!
        assertTrue(ChatBackground.summary(img).contains(I18n.tr("完整显示", "Contain")))
        assertEquals(I18n.tr("平铺", "Tile"), ChatBackground.fitLabel("tile"))
        assertEquals(I18n.tr("填满", "Cover"), ChatBackground.fitLabel("cover"))
    }

    @Test
    fun localValidation() {
        assertEquals(0xAABBCC, ChatBackground.parseHex("#AaBbCc"))
        assertEquals(0x112233, ChatBackground.parseHex(" #112233 "))
        assertNull(ChatBackground.parseHex("#11223"))
        assertNull(ChatBackground.parseHex("#11223g"))
        assertNull(ChatBackground.parseHex("112233"))
        assertNull(ChatBackground.parseHex(""))
        assertEquals(0, ChatBackground.parseAngle("0"))
        assertEquals(359, ChatBackground.parseAngle("359"))
        assertEquals(180, ChatBackground.parseAngle(" 180 "))
        assertNull(ChatBackground.parseAngle("360"))
        assertNull(ChatBackground.parseAngle("-1"))
        assertNull(ChatBackground.parseAngle("90.5"))
        assertNull(ChatBackground.parseAngle(""))
    }

    @Test
    fun gradientEndsFollowCssAngles() {
        // CSS linear-gradient 角度：0° 向上、90° 向右；梯线长度 = |w·sin| + |h·cos|，端点为中心两侧各半
        val w = 100.0
        val h = 50.0
        val up = ChatBackground.gradientEnds(0, w, h)
        assertEquals(50.0, up[0], 1e-9) // 中心 x；长度 = h → 起点 y=50（下）
        assertEquals(50.0, up[1], 1e-9)
        assertEquals(50.0, up[2], 1e-9)
        assertEquals(0.0, up[3], 1e-9) // 终点 y=0（上）
        val right = ChatBackground.gradientEnds(90, w, h)
        assertEquals(0.0, right[0], 1e-9) // 左；长度 = w
        assertEquals(25.0, right[1], 1e-9) // 中心 y
        assertEquals(100.0, right[2], 1e-9) // 右
        assertEquals(25.0, right[3], 1e-9)
        // 45°：长度 = |w·sin45| + |h·cos45|
        val diag = ChatBackground.gradientEnds(45, w, h)
        val len = kotlin.math.hypot(diag[2] - diag[0], diag[3] - diag[1])
        assertEquals((w + h) * kotlin.math.sqrt(2.0) / 2, len, 1e-9)
        assertEquals(w / 2, (diag[0] + diag[2]) / 2, 1e-9) // 中心不变
        assertEquals(h / 2, (diag[1] + diag[3]) / 2, 1e-9)
    }

    @Test
    fun decodesPictureResponse() {
        val dataUrl = "data:image/png;base64,iVBORw0KGgo="
        val pic = ChatBackground.decodePicture(Json.parse("""{"id":"${"a".repeat(64)}","mime":"image/png","image":"$dataUrl"}"""))!!
        assertEquals("a".repeat(64), pic.id)
        assertEquals("image/png", pic.mime)
        assertEquals(dataUrl, pic.image)
        // id 非法 / mime 非图 / image 非 dataURL / 非对象 → null
        assertNull(ChatBackground.decodePicture(Json.parse("""{"id":"short","mime":"image/png","image":"$dataUrl"}""")))
        assertNull(ChatBackground.decodePicture(Json.parse("""{"id":"${"a".repeat(64)}","mime":"text/plain","image":"$dataUrl"}""")))
        assertNull(ChatBackground.decodePicture(Json.parse("""{"id":"${"a".repeat(64)}","mime":"image/png","image":"https://evil/x.png"}""")))
        assertNull(ChatBackground.decodePicture(Json.parse("5")))
        assertNull(ChatBackground.decodePicture(null))
    }

    @Test
    fun requestBodiesMatchContract() {
        val r = ChatBackground.Requests
        assertEquals("""{"kind":"color","color":"#aabbcc"}""", r.color(0xAABBCC))
        assertEquals("""{"kind":"color","color":"#112233","blur":6,"dim":15}""", r.color(0x112233, blur = 6, dim = 15))
        assertEquals("""{"kind":"gradient","from":"#9ab6ff","to":"#f7c6d9","angle":90}""", r.gradient(0x9AB6FF, 0xF7C6D9, 90))
        assertEquals("""{"botId":"m1","background":{"kind":"color","color":"#223344"}}""", r.setChat("m1", null, r.color(0x223344)))
        assertEquals("""{"roomId":"r1","background":null}""", r.setChat(null, "r1", null))
        assertEquals("""{"id":"${"a".repeat(64)}"}""", r.picture("a".repeat(64)))
        assertEquals("set-chat-background", ChatBackground.SET)
        assertEquals("background-picture", ChatBackground.PICTURE)
    }
}
