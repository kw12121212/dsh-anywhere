package main

import (
	"os"
	"syscall"
)

// changeStamp 返回系统记录的状态变更时间。内容或属性一变它就变，不能像修改时间那样被指定。
func changeStamp(fi os.FileInfo) int64 {
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		return st.Ctim.Nano()
	}
	return 0
}
