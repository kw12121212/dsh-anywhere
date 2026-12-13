package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// 报告类型封闭集合（沿用 pca 枚举，四端客户端零改动）。
const (
	KindCrash       = "crash"
	KindANR         = "anr"
	KindNativeCrash = "native_crash"
	KindSystemKill  = "system_kill"
	KindError       = "error"
	KindUnhandled   = "unhandled"
)

// 平台封闭集合：本服务承接 dsh-anywhere 原生端与 DSH Office，集合外整批 4xx 拒绝。
const (
	PlatformDshAndroid = "dsh_android"
	PlatformDshDesktop = "dsh_desktop"
	PlatformDshOffice  = "dsh_office"
)

// Issue 状态。
const (
	StatusOpen     = "open"
	StatusResolved = "resolved"
)

// TimeLayout 与 pca 实测输出一致（UTC 毫秒 RFC3339）。
const TimeLayout = "2006-01-02T15:04:05.000Z"

// 批量与字段上限（与 pca 现行口径一致）。
const (
	MaxReportsPerBatch = 20
	MaxSubmitBytes     = 1 << 20
	KeepEventsPerIssue = 50

	maxMessageBytes    = 4 << 10
	maxStackBytes      = 64 << 10
	maxBreadcrumbs     = 200
	maxBreadcrumbBytes = 1 << 10
	maxShortBytes      = 256
	maxTitleRunes      = 200
	fingerprintFrames  = 5

	defaultPageSize = 50
	maxPageSize     = 200
)

// InvalidError 表示客户端输入违反契约（映射 HTTP 400）。
type InvalidError struct{ msg string }

func (e *InvalidError) Error() string { return e.msg }

func invalid(format string, args ...any) error {
	return &InvalidError{msg: fmt.Sprintf(format, args...)}
}

// validPlatform 仅接受 dsh_android、dsh_desktop 与 dsh_office（空串与其他平台一律拒绝）。
func validPlatform(p string) bool {
	return p == PlatformDshAndroid || p == PlatformDshDesktop || p == PlatformDshOffice
}

// validKind 仅接受 pca 既有的 6 种报告类型。
func validKind(k string) bool {
	switch k {
	case KindCrash, KindANR, KindNativeCrash, KindSystemKill, KindError, KindUnhandled:
		return true
	}
	return false
}

// validUUID 只接受规范小写 UUID（xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx）。
func validUUID(id string) bool {
	if len(id) != 36 {
		return false
	}
	for i := 0; i < 36; i++ {
		c := id[i]
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if c != '-' {
				return false
			}
			continue
		}
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

// newUUID 用纯标准库 crypto/rand 生成 RFC 4122 v4 小写规范 UUID。
func newUUID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}

// normalizeTimestamp 解析 RFC3339/RFC3339Nano 并规范为 UTC 毫秒 TimeLayout。
func normalizeTimestamp(raw string) (string, error) {
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		return "", err
	}
	return t.UTC().Format(TimeLayout), nil
}

// normalizeReport 校验单份报告的结构与封闭集合，并截断超长字段。
func normalizeReport(r Report) (Report, error) {
	if !validUUID(r.ID) {
		return Report{}, invalid("报告 id 必须是小写规范形式的 UUID")
	}
	if !validKind(r.Kind) {
		return Report{}, invalid("报告 kind %q 不受支持", r.Kind)
	}
	if !validPlatform(r.Platform) {
		return Report{}, invalid("报告 platform %q 不受支持（仅接受 dsh_android、dsh_desktop、dsh_office）", r.Platform)
	}
	occurred, err := normalizeTimestamp(r.OccurredAt)
	if err != nil {
		return Report{}, invalid("报告 occurred_at 不是合法的 RFC3339 时间")
	}
	r.OccurredAt = occurred
	r.AppVersionName = truncateBytes(r.AppVersionName, maxShortBytes)
	r.Device = truncateBytes(r.Device, maxShortBytes)
	r.OSVersion = truncateBytes(r.OSVersion, maxShortBytes)
	r.Thread = truncateBytes(r.Thread, maxShortBytes)
	r.Message = truncateBytes(r.Message, maxMessageBytes)
	r.StackTrace = truncateBytes(r.StackTrace, maxStackBytes)

	crumbs := r.Breadcrumbs
	if len(crumbs) > maxBreadcrumbs {
		crumbs = crumbs[len(crumbs)-maxBreadcrumbs:]
	}
	r.Breadcrumbs = make([]string, len(crumbs))
	for i, c := range crumbs {
		r.Breadcrumbs[i] = truncateBytes(c, maxBreadcrumbBytes)
	}
	return r, nil
}

// truncateBytes 按 UTF-8 边界截断到最多 limit 字节，不产生半个多字节字符。
func truncateBytes(s string, limit int) string {
	if len(s) <= limit {
		return s
	}
	cut := limit
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut]
}

// issueTitle 取消息首行，缺失则取堆栈首行，再缺失取 kind，最多 200 字符。
func issueTitle(r Report) string {
	t := firstLine(r.Message)
	if t == "" {
		t = firstLine(r.StackTrace)
	}
	if t == "" {
		t = r.Kind
	}
	if utf8.RuneCountInString(t) > maxTitleRunes {
		t = string([]rune(t)[:maxTitleRunes])
	}
	return t
}

func firstLine(s string) string {
	for line := range strings.SplitSeq(s, "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

// 以下正则与 pca internal/diagnostics/diagnostics.go 完全一致，保证迁移前后同一崩溃落入同一 issue。
var (
	lineNumberRe = regexp.MustCompile(`:\d+\)`)
	syntheticRe  = regexp.MustCompile(`ExternalSyntheticLambda\d+|\$lambda-\d+|\$\d+|/0x[0-9a-fA-F]+`)
	digitsRe     = regexp.MustCompile(`\d+`)
	positionRe   = regexp.MustCompile(`(?::line \d+|(?::\d+){1,2})(\)?)$`)
	originRe     = regexp.MustCompile(`[a-z][a-z0-9+.-]*://[^/\s)]+`)
	chunkHashRe  = regexp.MustCompile(`-[A-Za-z0-9_-]{8}(\.m?js)`)
	pnpmRe       = regexp.MustCompile(`node_modules/\.pnpm/[^/]+/node_modules/`)
)

// Fingerprint 复刻 pca 现行归组指纹算法（SHA-256 hex），确保迁移前后同一崩溃不裂簇。
func Fingerprint(platform, kind, message, stack string) string {
	var b strings.Builder
	if platform != "" {
		b.WriteString(platform)
		b.WriteByte('\n')
	}
	b.WriteString(kind)
	b.WriteByte('\n')
	frames := stackFrames(platform, stack)
	if len(frames) > 0 {
		head, _, _ := strings.Cut(firstLine(stack), ": ")
		b.WriteString(digitsRe.ReplaceAllString(head, "#"))
		for _, f := range frames {
			b.WriteByte('\n')
			b.WriteString(f)
		}
	} else {
		b.WriteString(digitsRe.ReplaceAllString(firstLine(message), "#"))
	}
	sum := sha256.Sum256([]byte(b.String()))
	return hex.EncodeToString(sum[:])
}

func stackFrames(platform, stack string) []string {
	var all []string
	for line := range strings.SplitSeq(stack, "\n") {
		frame, ok := strings.CutPrefix(strings.TrimSpace(line), "at ")
		if !ok {
			continue
		}
		frame = normalizeFrame(platform, frame)
		if len(all) < fingerprintFrames {
			all = append(all, frame)
		}
	}
	return all
}

func normalizeFrame(platform, frame string) string {
	if platform == PlatformDshAndroid {
		return syntheticRe.ReplaceAllStringFunc(lineNumberRe.ReplaceAllString(frame, ")"), normalizeSynthetic)
	}
	frame = positionRe.ReplaceAllString(frame, "$1")
	frame = originRe.ReplaceAllString(frame, "")
	frame = pnpmRe.ReplaceAllString(frame, "node_modules/")
	return chunkHashRe.ReplaceAllString(frame, "$1")
}

func normalizeSynthetic(token string) string {
	switch {
	case strings.HasPrefix(token, "ExternalSyntheticLambda"):
		return "ExternalSyntheticLambdaN"
	case strings.HasPrefix(token, "$lambda-"):
		return "$lambda-N"
	case strings.HasPrefix(token, "/0x"):
		return ""
	default:
		return "$N"
	}
}
