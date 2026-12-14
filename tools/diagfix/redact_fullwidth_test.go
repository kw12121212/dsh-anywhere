package main

import (
	"strings"
	"testing"
)

// TestReportRedactFullWidthSeparators diagfix-redact-fullwidth-punct 回归锁：
// 全角标点与空白之后的 token 类键值必须脱敏（中文诊断文本里「…失败；token=xxx」是常见形态），
// 且值在全角标点处截止、不吞掉后续文字。newline/Tab 两例改动前即绿，是防回归守卫。
func TestReportRedactFullWidthSeparators(t *testing.T) {
	cases := []struct{ name, in, want string }{
		{"全角分号后 token", "连接失败；token=abc123；请重试", "连接失败；token=***；请重试"},
		{"全角逗号后 token", "参数，token=abc123，结束", "参数，token=***，结束"},
		{"顿号后 token", "a、token=abc123、b", "a、token=***、b"},
		{"中文句号后 token", "第一句。token=abc123。第二句", "第一句。token=***。第二句"},
		{"全角冒号后 token", "凭据：token=abc123", "凭据：token=***"},
		{"全角括号内 token", "（token=abc123）", "（token=***）"},
		{"全角引号内 token", "「token=abc123」", "「token=***」"},
		{"全角分号后 access_token", "；access_token=abc123", "；access_token=***"},
		{"全角分号后 %3D 变体", "；token%3Dabc123", "；token=***"},
		{"全角空格后 token", "全角空格　token=abc123", "全角空格　token=***"},
		{"全角冒号 KV 凭据", "password：abc123", "password：***"},
		{"全角冒号 Authorization", "Authorization：Bearer abc123", "Authorization：Bearer ***"},
		{"值在全角分号处截止", "token=abc123；x=1", "token=***；x=1"},
		{"换行后 token", "line1\ntoken=abc123\nline2", "line1\ntoken=***\nline2"},
		{"Tab 后 token", "a\ttoken=abc123\tb", "a\ttoken=***\tb"},
	}
	for _, c := range cases {
		if got := RedactText(c.in); got != c.want {
			t.Errorf("%s: RedactText(%q) = %q, want %q", c.name, c.in, got, c.want)
		}
	}
	// 不变量：修复不得让 ASCII 形态回归（既有 TestReportRedact 已锁，这里只抽两条最常用的）
	if got := RedactText("see https://x.io/a?token=abc123&b=1"); got != "see https://x.io/a?token=***&b=1" {
		t.Errorf("ASCII 查询参数形态回归: %q", got)
	}
	// 幂等：对已脱敏产物再脱敏不变（出站文本可能过两层 RedactText）
	if got := RedactText(RedactText("说明；token=abc123；后续")); got != "说明；token=***；后续" {
		t.Errorf("二次脱敏应幂等: %q", got)
	}
	// 任何用例的输出都不得残留原值
	for _, c := range cases {
		if strings.Contains(RedactText(c.in), "abc123") {
			t.Errorf("%s: 脱敏后仍含原值 abc123", c.name)
		}
	}
}
