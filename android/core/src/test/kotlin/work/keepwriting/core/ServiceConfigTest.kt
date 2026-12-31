package work.keepwriting.core

import java.io.File
import java.nio.file.Files
import kotlin.io.path.readText
import kotlin.io.path.writeText
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** 一行配置（home-route-selection/one-line-config），样例读共享向量 testdata/dsh1-config-vectors.json。 */
class ServiceConfigTest {
    private val cases = ((Json.parse(File("..", "..").resolve("testdata/dsh1-config-vectors.json").readText()) as Json.Value.Object)
        .members["cases"] as Json.Value.Array).items.map { (it as Json.Value.Object).members }

    private fun Map<String, Json.Value>.text(k: String) = (this[k] as? Json.Value.StringValue)?.value

    @Test
    fun sharedVectors() {
        assertTrue(cases.size > 40)
        for (c in cases) {
            val name = c.text("name")!!
            val input = c.text("input")!!
            if ((c["valid"] as Json.Value.BoolValue).value) {
                val got = ServiceConfig.parse(input)
                assertEquals(c.text("origin"), got.config.origin, name)
                assertEquals(c.text("lan"), got.config.lan?.toString(), name)
                assertEquals(c.text("relay"), got.config.relay?.toString(), name)
                assertEquals(c.text("enroll"), got.enrollToken, name)
                assertEquals(c.text("enrollhost"), got.enrollHost?.toString(), name)
                assertEquals(c.text("line"), got.config.line, name)
                assertEquals(got.config, ServiceConfig.parse(got.config.line).config, name)
            } else {
                val e = assertFailsWith<ServiceConfig.InvalidException>(name) { ServiceConfig.parse(input) }
                assertEquals(c.text("error"), e.category.name, name)
            }
        }
    }

    @Test
    fun errorsNeverEchoInput() {
        for (input in listOf("dsh1;origin=https://home.example;enroll=SECRETSECRET", "dsh1;SECRETSECRET", "SECRETSECRET", "dsh1;origin=https://home.example;SECRET SECRET=1")) {
            val e = assertFailsWith<ServiceConfig.InvalidException> { ServiceConfig.parse(input) }
            assertFalse("SECRET" in e.toString() + e.field, input)
        }
        assertEquals("token", assertFailsWith<ServiceConfig.InvalidException> { ServiceConfig.parse("dsh1;origin=https://home.example;token=abc") }.field)
        assertFalse("0123456789abcdef" in ServiceConfig.parse("dsh1;origin=https://home.example;enroll=0123456789abcdef0123456789abcdef").toString())
    }

    // [req:home-route-selection#one-line-config]（parse-remote-combined、reject-bad-enrollhost）
    @Test
    fun remoteCodeIsNeverStored() {
        val dir = Files.createTempDirectory("svc")
        val store = ServiceConfigStore(dir)
        try {
            val line = "dsh1;origin=https://home.example:18791;lan=192.168.0.2:18791"
            val token = "0123456789abcdef0123456789abcdef"
            assertEquals(HostPort("home.example", 13083), store.save("$line;enroll=$token;enrollhost=home.example:13083").enrollHost)
            assertEquals(line, assertIs<ServiceConfigStore.Load.Ok>(store.load()).config.line)
            for (bad in listOf("$line;enroll=$token;enrollhost=other.example:13083", "$line;enroll=$token;enrollhost=home.example:13082", "$line;enrollhost=home.example:13083")) {
                assertEquals(ServiceConfig.ErrorCategory.BAD_ENROLL_HOST, assertFailsWith<ServiceConfig.InvalidException> { store.save(bad) }.category)
                assertEquals(line, assertIs<ServiceConfigStore.Load.Ok>(store.load()).config.line, "原有配置不变")
            }
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun saveKeepsOldOnFailureAndNeverStoresToken() {
        val dir = Files.createTempDirectory("svc")
        try {
            val store = ServiceConfigStore(dir)
            assertIs<ServiceConfigStore.Load.Missing>(store.load())
            val saved = store.save("dsh1;origin=https://home.example:18791;lan=192.168.0.2:18791;enroll=0123456789abcdef0123456789abcdef")
            assertEquals("0123456789abcdef0123456789abcdef", saved.enrollToken)
            assertFailsWith<ServiceConfig.InvalidException> { store.save("dsh1;origin=http://home.example") }
            assertEquals("dsh1;origin=https://home.example:18791;lan=192.168.0.2:18791", assertIs<ServiceConfigStore.Load.Ok>(store.load()).config.line)
            Files.list(dir).use { files ->
                val all = files.toList()
                assertEquals(1, all.size, "不应残留临时文件")
                assertFalse("0123456789abcdef" in all[0].readText())
            }
            dir.resolve(ServiceConfigStore.FILE_NAME).writeText("{\"serviceConfig\": 1}")
            assertIs<ServiceConfigStore.Load.Invalid>(store.load())
            store.clear()
            store.clear()
            assertIs<ServiceConfigStore.Load.Missing>(store.load())
            assertNull(ServiceConfig.parse("dsh1;origin=https://home.example").enrollToken)
        } finally {
            dir.toFile().deleteRecursively()
        }
    }
}
