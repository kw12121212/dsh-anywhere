package main

import "regexp"

// 出站脱敏层（design 决策 outbound-redaction）：
// report.md、summary-group.md、feishu-card.json 全部过 RedactText；
// 仅本地 report.json 保留原值供排障。
// 规则对齐 android/core DiagText.sanitize 同源清单，加 ts.net 主机名
// （忽略大小写、容忍尾点）、私有 IP 100.64.0.0/10、邮箱（含 + 与 %40 编码变体）。

var (
	reURL            = regexp.MustCompile(`https?://[^\s"'<>]+`)
	reURLUserPass    = regexp.MustCompile(`(?i)(https?://)([^/@\s:]+):([^@/\s]+)@`)
	reTokenParam     = regexp.MustCompile(`(?i)([?&])token=[^&\s"'<>]*`)
	reJSONSecret     = regexp.MustCompile(`(?i)("(?:passphrase|secret|secretValue|secret_value|password|apiKey|api_key|clientSecret|client_secret|accessToken|access_token|refreshToken|refresh_token|token|authorization|cookie|audioBase64|audio_base64)"\s*:\s*)"(?:[^"\\]|\\.)*"`)
	reSecretSetValue = regexp.MustCompile(`(?i)("secret-set"[\s\S]*?"value"\s*:\s*)"(?:[^"\\]|\\.)*"`)
	reAuthHeader     = regexp.MustCompile(`(?i)\b(Authorization\s*:\s*(?:Bearer|Basic)\s+)[^\s"',;}\]]+`)
	reKVSecret       = regexp.MustCompile(`(?i)\b((?:DSH_SECRET_[A-Z0-9_]+|passphrase|secret|password|api_key|apiKey|clientSecret|client_secret|dsh-auth|audioBase64|audio_base64)\s*[=:]\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s&"',;}\]]+)`)
	reMcpToken       = regexp.MustCompile(`\bdsb_[A-Za-z0-9_-]{8,}`)
	reTokenValue     = regexp.MustCompile(`(?i)\btoken=[^&\s"'<>]*`)
	reEmail40        = regexp.MustCompile(`(?i)\b[A-Za-z0-9._%+-]+%40[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b`)
	reEmail          = regexp.MustCompile(`(?i)\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b`)
	reTsNetHost      = regexp.MustCompile(`(?i)\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.ts\.net\.?`)
	rePrivIP         = regexp.MustCompile(`\b100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])(\.[0-9]{1,5}){2}\b`)
)

// redactURL 对单个 URL 形态片段脱敏：剥 token 查询参数、隐藏 user:pass。
func redactURL(u string) string {
	u = reURLUserPass.ReplaceAllString(u, "$1***:***@")
	u = reTokenParam.ReplaceAllString(u, "${1}token=***")
	return u
}

// RedactText 出站文本统一脱敏：token= 查询参数、URL user:pass@、
// Authorization Bearer/Basic、dsb_ 前缀令牌、DSH_SECRET_ 与 JSON/KV 凭据形态、
// ts.net 主机名（忽略大小写、容忍尾点）、私有 IP 100.64.0.0/10、邮箱（含 + 与 %40 变体）。
func RedactText(s string) string {
	s = reURL.ReplaceAllStringFunc(s, redactURL)
	s = reJSONSecret.ReplaceAllString(s, `$1"***"`)
	s = reSecretSetValue.ReplaceAllString(s, `$1"***"`)
	s = reAuthHeader.ReplaceAllString(s, "$1***")
	s = reKVSecret.ReplaceAllString(s, "$1***")
	s = reMcpToken.ReplaceAllString(s, "dsb_***")
	s = reTokenValue.ReplaceAllString(s, "token=***")
	s = reEmail40.ReplaceAllString(s, "<EMAIL>")
	s = reEmail.ReplaceAllString(s, "<EMAIL>")
	s = reTsNetHost.ReplaceAllString(s, "<HOST>")
	s = rePrivIP.ReplaceAllString(s, "<PRIV-IP>")
	return s
}
