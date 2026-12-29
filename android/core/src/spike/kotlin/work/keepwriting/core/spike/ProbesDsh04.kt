package work.keepwriting.core.spike

import work.keepwriting.core.AttachmentMessages
import work.keepwriting.core.Json

/**
 * DSH 0.4.0-rc.1 直连只读探针组（dsh-040-dsbot-0415-compat）：核对 dsh-anywhere 生产依赖的
 * 会话/附件直连通道、二进制上传、文件读取与 dsh-authgw 登录检查协议在 DSH 0.4 上的应答形态。
 *
 * 全部只读、只用假会话/非法参数取错误形态（spike-write-probes-non-mutating）：
 *  - session/prompt：假会话 + 旧 client-request 信封 → HTTP 200 server-response ok:false errCode=session/not-found；
 *  - session/attachment：假会话 + 非法附件 → errCode=session/attachment-invalid；
 *  - uploadFileBinary：假会话 query → HTTP 200 {ok:false} error.code=session/not-found；
 *  - /api/file：不存在的绝对路径 → 404（不读真实文件字节）；
 *  - /api/__gw-login-check：HEAD（dsh-authgw 登录检查协议，见 tools/dsh-authgw/RUNBOOK.md 与 upstream.go），
 *    带 cookie 404 / 不带 cookie 401。
 * cookie 只经构造参数传入请求头，不回显、不打印 token；每个探针只输出恰好 1 条 PASS/FAIL。
 */
internal class ProbesDsh04(
    private val apiBase: String,
    private val cookieHeader: String,
    private val http: SpikeHttp,
) {
    private val noSession = "spike-audit-no-such-session"
    private val jsonHeaders = listOf("Cookie" to cookieHeader, "Content-Type" to "application/json")

    fun run() {
        sessionPrompt()
        sessionAttachment()
        uploadFileBinary()
        apiFile()
        gwLoginCheck()
    }

    private fun sessionPrompt() {
        val body = AttachmentMessages.clientRequest(
            "spike-dsh040-prompt",
            "session/prompt",
            AttachmentMessages.promptRequest("spike-dsh040-prompt", noSession, emptyList(), "audit"),
        )
        val res = try {
            http.request("POST", "$apiBase/api/session/prompt", jsonHeaders, body.toByteArray(Charsets.UTF_8))
        } catch (e: Exception) {
            fail("api-dsh040-session-prompt", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("61-dsh040-session-prompt", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val type = str(root, "type")
        val result = root?.members?.get("result") as? Json.Value.Object
        val ok = bool(result, "ok")
        val code = str(result?.members?.get("error") as? Json.Value.Object, "code")
        val line = "POST /api/session/prompt → HTTP ${res.status} type=$type result.ok=$ok error.code=$code"
        if (res.status == 200 && type == "server-response" && ok == false && code == "session/not-found") {
            pass("api-dsh040-session-prompt", line)
        } else {
            fail("api-dsh040-session-prompt", "预期 HTTP 200 server-response ok=false errCode=session/not-found：$line")
        }
    }

    private fun sessionAttachment() {
        val attachmentJson = """{"attachmentId":"spike-audit-no-such-attachment","mediaType":"image/png","bytes":1,"width":1,"height":1}"""
        val body = AttachmentMessages.clientRequest(
            "spike-dsh040-attachment",
            "session/attachment",
            AttachmentMessages.attachmentRequest(noSession, attachmentJson),
        )
        val res = try {
            http.request("POST", "$apiBase/api/session/attachment", jsonHeaders, body.toByteArray(Charsets.UTF_8))
        } catch (e: Exception) {
            fail("api-dsh040-session-attachment", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("61-dsh040-session-attachment", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val type = str(root, "type")
        val result = root?.members?.get("result") as? Json.Value.Object
        val ok = bool(result, "ok")
        val code = str(result?.members?.get("error") as? Json.Value.Object, "code")
        val line = "POST /api/session/attachment → HTTP ${res.status} type=$type result.ok=$ok error.code=$code"
        if (res.status == 200 && type == "server-response" && ok == false && code == "session/attachment-invalid") {
            pass("api-dsh040-session-attachment", line)
        } else {
            fail("api-dsh040-session-attachment", "预期 HTTP 200 server-response ok=false errCode=session/attachment-invalid：$line")
        }
    }

    private fun uploadFileBinary() {
        val url = "$apiBase/api/session/uploadFileBinary?sessionId=$noSession&name=spike-audit.txt"
        val res = try {
            http.request(
                "POST",
                url,
                listOf("Cookie" to cookieHeader, "Content-Type" to "application/octet-stream"),
                "audit".toByteArray(Charsets.UTF_8),
            )
        } catch (e: Exception) {
            fail("api-dsh040-upload-file-binary", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("61-dsh040-upload-file-binary", res)
        val root = Json.parse(res.bodyText()) as? Json.Value.Object
        val ok = (root?.members?.get("ok") as? Json.Value.BoolValue)?.value
        val code = str(root?.members?.get("error") as? Json.Value.Object, "code")
        val line = "POST /api/session/uploadFileBinary → HTTP ${res.status} ok=$ok error.code=$code"
        if (res.status == 200 && ok == false && code == "session/not-found") {
            pass("api-dsh040-upload-file-binary", line)
        } else {
            fail("api-dsh040-upload-file-binary", "预期 HTTP 200 ok=false error.code=session/not-found：$line")
        }
    }

    private fun apiFile() {
        // 只探不存在的绝对路径：避免误读真实文件字节
        val url = "$apiBase/api/file?path=/tmp/spike-audit-no-such-file-0415"
        val res = try {
            http.request("GET", url, listOf("Cookie" to cookieHeader))
        } catch (e: Exception) {
            fail("api-dsh040-api-file", "请求异常 ${e.javaClass.simpleName}")
            return
        }
        dumpJson("61-dsh040-api-file", res)
        val line = "GET /api/file?path=/tmp/spike-audit-no-such-file-0415 → HTTP ${res.status}"
        if (res.status == 404) pass("api-dsh040-api-file", line) else fail("api-dsh040-api-file", "预期 HTTP 404：$line")
    }

    private fun gwLoginCheck() {
        // dsh-authgw 的登录检查协议是 HEAD：带会话 cookie 已登录→404，不带 cookie 未登录→401
        val withCookie = try {
            http.request("HEAD", "$apiBase/api/__gw-login-check", listOf("Cookie" to cookieHeader))
        } catch (e: Exception) {
            fail("api-dsh040-gw-login-check", "带 cookie 请求异常 ${e.javaClass.simpleName}")
            return
        }
        val withoutCookie = try {
            http.request("HEAD", "$apiBase/api/__gw-login-check")
        } catch (e: Exception) {
            fail("api-dsh040-gw-login-check", "不带 cookie 请求异常 ${e.javaClass.simpleName}")
            return
        }
        dump("61-dsh040-gw-login-check-head", "HEAD 带 cookie → HTTP ${withCookie.status}\nHEAD 不带 cookie → HTTP ${withoutCookie.status}")
        val line = "HEAD /api/__gw-login-check 带 cookie ${withCookie.status} / 不带 cookie ${withoutCookie.status}"
        if (withCookie.status == 404 && withoutCookie.status == 401) {
            pass("api-dsh040-gw-login-check", line)
        } else {
            fail("api-dsh040-gw-login-check", "预期 带 cookie 404 / 不带 cookie 401：$line")
        }
    }

    private fun str(obj: Json.Value.Object?, key: String): String? =
        (obj?.members?.get(key) as? Json.Value.StringValue)?.value

    private fun bool(obj: Json.Value.Object?, key: String): Boolean? =
        (obj?.members?.get(key) as? Json.Value.BoolValue)?.value
}
