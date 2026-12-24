package main

import (
	"io"
	"os"
	"sync"
	"syscall"
	"unsafe"
)

const tcflsh = 0x540b // TCFLSH；syscall 包在 amd64 上没有这个常量

// terminalEcho 控制终端是否显示键入的内容；输入不是终端时什么都不做。
type terminalEcho struct {
	mu    sync.Mutex
	fd    uintptr
	saved *syscall.Termios // 关闭期间保存的原设置
	done  bool
}

func newTerminalEcho(in io.Reader) *terminalEcho {
	if f, ok := in.(*os.File); ok {
		return &terminalEcho{fd: f.Fd()}
	}
	return &terminalEcho{done: true}
}

func (e *terminalEcho) ioctl(op uintptr, t *syscall.Termios) bool {
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, e.fd, op, uintptr(unsafe.Pointer(t)))
	return errno == 0
}

func (e *terminalEcho) off() {
	e.mu.Lock()
	defer e.mu.Unlock()
	var t syscall.Termios
	if e.done || e.saved != nil || !e.ioctl(syscall.TCGETS, &t) {
		return
	}
	saved := t
	t.Lflag &^= syscall.ECHO
	if e.ioctl(syscall.TCSETS, &t) {
		e.saved = &saved
	}
}

func (e *terminalEcho) on() {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.saved != nil && e.ioctl(syscall.TCSETS, e.saved) {
		e.saved = nil
	}
}

// discardTyped 丢弃已经键入、还没有被读走的内容；清不掉时返回假。输入不是终端时没有可清的。
func (e *terminalEcho) discardTyped() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.done {
		return true
	}
	_, _, errno := syscall.Syscall(syscall.SYS_IOCTL, e.fd, tcflsh, syscall.TCIFLUSH)
	return errno == 0
}

// close 恢复原设置；之后 off 不再起作用，命令退出时不会留下看不见输入的终端。
func (e *terminalEcho) close() {
	e.on()
	e.mu.Lock()
	defer e.mu.Unlock()
	e.done = true
}
