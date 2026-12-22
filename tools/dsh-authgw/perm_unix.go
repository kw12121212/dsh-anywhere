//go:build !windows

package main

import "os"

// tooOpen 判断文件是否对本人以外开放。
func tooOpen(m os.FileMode) bool { return m.Perm()&0o077 != 0 }
