package main

import (
	"fmt"
	"os"
	"syscall"
	"testing"
	"unsafe"
)

// 录配对码时终端不显示键入内容，之后一定恢复。
func TestTerminalEchoOffAndRestored(t *testing.T) {
	ptmx, err := os.OpenFile("/dev/ptmx", os.O_RDWR, 0)
	if err != nil {
		t.Skip("没有伪终端")
	}
	defer ptmx.Close()
	var unlock, n int32
	ioctl := func(op uintptr, p unsafe.Pointer) {
		if _, _, e := syscall.Syscall(syscall.SYS_IOCTL, ptmx.Fd(), op, uintptr(p)); e != 0 {
			t.Fatal(e)
		}
	}
	ioctl(syscall.TIOCSPTLCK, unsafe.Pointer(&unlock))
	ioctl(syscall.TIOCGPTN, unsafe.Pointer(&n))
	tty := must(os.OpenFile(fmt.Sprintf("/dev/pts/%d", n), os.O_RDWR|syscall.O_NOCTTY, 0))
	defer tty.Close()
	e := newTerminalEcho(tty)
	echoing := func() bool {
		var s syscall.Termios
		if !e.ioctl(syscall.TCGETS, &s) {
			t.Fatal("读不到终端设置")
		}
		return s.Lflag&syscall.ECHO != 0
	}
	if !echoing() {
		t.Fatal("夹具终端本应回显")
	}
	e.off()
	e.off()
	if echoing() {
		t.Error("录入时仍在回显")
	}
	e.on()
	if !echoing() {
		t.Error("录入后没有恢复")
	}
	e.off()
	e.close() // 命令中断时
	e.off()   // 迟到的录入
	if !echoing() {
		t.Error("命令结束后没有恢复")
	}
}
