//go:build windows

package main

import "os"

// Windows 的权限不经 FileMode 表达，由用户目录的访问控制保证。
func tooOpen(os.FileMode) bool { return false }
