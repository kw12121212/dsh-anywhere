package main

import (
	"regexp"
	"strings"
)

// 出站脱敏层（design 决策 outbound-redaction）：
// report.md、summary-group.md 全文过 RedactText；
// feishu-card.json 必须在构造 cardJSON 时对每个字符串字段先 RedactText，
// 再 json.Marshal——绝不对已序列化的 JSON 做正则替换（转义引号会失效且打坏语法）。
// 仅本地 report.json 保留原值供排障。
// 规则对齐 android/core DiagText.sanitize 同源清单，加 ts.net 主机名
// （忽略大小写、容忍尾点）、私有 IP 100.64.0.0/10、邮箱（含 + 与 %40 编码变体）。

// fwPunct 是中文文本里实际充当分隔符的全角标点显式清单（design 决策 explicit-fw-punct-list）：
// 不用 Unicode 类 \p{P}，免得把 ASCII 连字符等也当前导锚、改变既有 ASCII 形态的匹配边界。
// reTokenKV 的前导锚与值字符类、reKVSecret / reAuthHeader 的值字符类都引用它。
const fwPunct = "；，、。：！？（）「」『』【】《》〈〉“”‘’·…—"

var (
	reURL            = regexp.MustCompile(`https?://[^\s"'<>]+`)
	reURLUserPass    = regexp.MustCompile(`(?i)(https?://)([^/@\s:]+):([^@/\s]+)@`)
	reTokenParam     = regexp.MustCompile(`(?i)([?&])token=[^&\s"'<>]*`)
	reJSONSecret     = regexp.MustCompile(`(?i)("(?:passphrase|secret|secretValue|secret_value|password|apiKey|api_key|clientSecret|client_secret|accessToken|access_token|refreshToken|refresh_token|token|authorization|cookie|audioBase64|audio_base64)"\s*:\s*)"(?:[^"\\]|\\.)*"`)
	reSecretSetValue = regexp.MustCompile(`(?i)("secret-set"[\s\S]*?"value"\s*:\s*)"(?:[^"\\]|\\.)*"`)
	reAuthHeader     = regexp.MustCompile(`(?i)\b(Authorization\s*[:：]\s*(?:Bearer|Basic)\s+)[^\s"',;}\]` + fwPunct + `]+`)
	reKVSecret       = regexp.MustCompile(`(?i)\b((?:DSH_SECRET_[A-Z0-9_]+|passphrase|secret|password|api_key|apiKey|clientSecret|client_secret|dsh-auth|audioBase64|audio_base64)\s*[=:：]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s&"',;}\]` + fwPunct + `]+)`)
	reMcpToken       = regexp.MustCompile(`\bdsb_[A-Za-z0-9_-]{8,}`)
	// token 类键值：token=/access_token=/refresh_token=/id_token= 及 URL 编码 %3D 变体。
	// 前导锚（行首或分隔符，含 = 与 :）避免匹配到已脱敏产物 token=*** 造成套娃；
	// 分隔符同样包括 Unicode 空白（\p{Z}，含全角空格）与全角标点 fwPunct，值也在全角标点处截止。
	reTokenKV   = regexp.MustCompile(`(?i)(^|[?&\s\p{Z}"'<>({[=:` + fwPunct + `])((?:access_token|refresh_token|id_token|token)(?:=|%3D))([^&\s"'<>` + fwPunct + `]*)`)
	reEmail40   = regexp.MustCompile(`(?i)\b[A-Za-z0-9._%+-]+%40[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b`)
	reEmail     = regexp.MustCompile(`(?i)\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b`)
	reTsNetHost = regexp.MustCompile(`(?i)\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.ts\.net\.?`)
	rePrivIP    = regexp.MustCompile(`\b100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])(\.[0-9]{1,5}){2}\b`)
)

// redactTokenKV 把 token 类键值整段替换为 <键名>=***（键名保留小写、%3D 归一为 =）。
func redactTokenKV(m []string) string {
	name := strings.ToLower(m[2])
	name = strings.TrimSuffix(name, "=")
	name = strings.TrimSuffix(name, "%3d")
	return m[1] + name + "=***"
}

// redactURL 对单个 URL 形态片段脱敏：剥 token 查询参数、隐藏 user:pass。
func redactURL(u string) string {
	u = reURLUserPass.ReplaceAllString(u, "$1***:***@")
	u = reTokenParam.ReplaceAllString(u, "${1}token=***")
	return u
}

// RedactText 出站文本统一脱敏：token=/access_token=/%3D 变体、URL user:pass@、
// Authorization Bearer/Basic、dsb_ 前缀令牌、DSH_SECRET_ 与 JSON/KV 凭据形态、
// ts.net 主机名（忽略大小写、容忍尾点）、私有 IP 100.64.0.0/10、邮箱（含 + 与 %40 变体）。
func RedactText(s string) string {
	s = reURL.ReplaceAllStringFunc(s, redactURL)
	s = reJSONSecret.ReplaceAllString(s, `$1"***"`)
	s = reSecretSetValue.ReplaceAllString(s, `$1"***"`)
	s = reAuthHeader.ReplaceAllString(s, "$1***")
	s = reKVSecret.ReplaceAllString(s, "$1***")
	s = reMcpToken.ReplaceAllString(s, "dsb_***")
	s = reTokenKV.ReplaceAllStringFunc(s, func(match string) string {
		parts := reTokenKV.FindStringSubmatch(match)
		if parts == nil {
			return match
		}
		return redactTokenKV(parts)
	})
	s = reEmail40.ReplaceAllString(s, "<EMAIL>")
	s = reEmail.ReplaceAllString(s, "<EMAIL>")
	s = reTsNetHost.ReplaceAllString(s, "<HOST>")
	s = rePrivIP.ReplaceAllString(s, "<PRIV-IP>")
	return s
}
