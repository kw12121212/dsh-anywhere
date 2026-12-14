//go:build windows

package main

import (
	"os"
	"syscall"
	"unsafe"
)

// Windows 没有 flock；用 kernel32 的 LockFileEx 取非阻塞独占锁，语义与 Unix 侧一致：
// 抢锁失败立即返回错误，句柄关闭或进程退出时锁自动释放。锁住文件首字节（允许锁到 EOF 之外）。
var (
	modKernel32      = syscall.NewLazyDLL("kernel32.dll")
	procLockFileEx   = modKernel32.NewProc("LockFileEx")
	procUnlockFileEx = modKernel32.NewProc("UnlockFileEx")
)

const (
	lockfileFailImmediately = 0x00000001
	lockfileExclusiveLock   = 0x00000002
)

func lockFile(f *os.File) error {
	var overlapped syscall.Overlapped
	r1, _, err := procLockFileEx.Call(
		f.Fd(),
		uintptr(lockfileFailImmediately|lockfileExclusiveLock),
		0,
		1,
		0,
		uintptr(unsafe.Pointer(&overlapped)),
	)
	if r1 == 0 {
		// Proc.Call 的第三返回值是 syscall.Errno（成功时为 Errno(0)），失败时即 GetLastError。
		if errno, ok := err.(syscall.Errno); ok && errno != 0 {
			return errno
		}
		return syscall.EINVAL
	}
	return nil
}

// unlockFile 释放 lockFile 取到的锁；句柄随后由调用方关闭。
func unlockFile(f *os.File) {
	var overlapped syscall.Overlapped
	_, _, _ = procUnlockFileEx.Call(f.Fd(), 0, 1, 0, uintptr(unsafe.Pointer(&overlapped)))
}
