package main

import (
	"fmt"
	"os"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

// openPTY 打开一对伪终端：往 ptmx 写就是在键盘上键入。
func openPTY(t *testing.T) (ptmx, tty *os.File) {
	t.Helper()
	ptmx, err := os.OpenFile("/dev/ptmx", os.O_RDWR, 0)
	if err != nil {
		t.Skip("没有伪终端")
	}
	t.Cleanup(func() { ptmx.Close() })
	var unlock, n int32
	ioctl := func(op uintptr, p unsafe.Pointer) {
		if _, _, e := syscall.Syscall(syscall.SYS_IOCTL, ptmx.Fd(), op, uintptr(p)); e != 0 {
			t.Fatal(e)
		}
	}
	ioctl(syscall.TIOCSPTLCK, unsafe.Pointer(&unlock))
	ioctl(syscall.TIOCGPTN, unsafe.Pointer(&n))
	tty = must(os.OpenFile(fmt.Sprintf("/dev/pts/%d", n), os.O_RDWR|syscall.O_NOCTTY, 0))
	t.Cleanup(func() { tty.Close() })
	return ptmx, tty
}

// 真终端里提前键入或粘贴的 y 排在内核队列里，不能算作看过指纹后的确认。
func TestOnboardTerminalIgnoresTypeAhead(t *testing.T) {
	for _, tc := range []struct {
		name   string
		remote bool
	}{{"远程登记", true}, {"本机登记", false}} {
		t.Run(tc.name, func(t *testing.T) {
			ptmx, tty := openPTY(t)
			r := newRig(t)
			newFakeTailnet(t, otherMappings)
			o := r.onboardWith(tty, tc.remote)
			d := newRemoteDevice(r)
			var got chan int
			if tc.remote {
				got = d.submitAsync(r.remote, o.token())
				o.waitFor(t, "第 1/3 次")
				fmt.Fprintf(ptmx, "%s\ny\n", pairCode)
			} else {
				fmt.Fprint(ptmx, "y\ny\n") // 设备还没提交就按了
				time.Sleep(50 * time.Millisecond)
				got = d.submitAsync(r.enroll, o.token())
			}
			o.confirmsOnlyFreshInput(t, r, got, func() { fmt.Fprint(ptmx, "y\n") })
		})
	}
}

// 录配对码时终端不显示键入内容，之后一定恢复。
func TestTerminalEchoOffAndRestored(t *testing.T) {
	_, tty := openPTY(t)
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
