//go:build !windows

package main

import (
	"os"
	"syscall"
)

// lockFile 对已打开的文件取非阻塞独占 flock；抢锁失败立即返回错误，进程退出时锁自动释放。
func lockFile(f *os.File) error {
	return syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
}

// unlockFile 释放 lockFile 取到的锁；句柄随后由调用方关闭。
func unlockFile(f *os.File) {
	_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
}
