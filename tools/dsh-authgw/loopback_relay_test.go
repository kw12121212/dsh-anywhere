package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"io"
	"net"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// upstreamAt 起一个只接一条连接的上游，连接交给 serve 处理。
func upstreamAt(t *testing.T, serve func(net.Conn)) string {
	t.Helper()
	ln := must(net.Listen("tcp4", "127.0.0.1:0"))
	t.Cleanup(func() { ln.Close() })
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		serve(conn)
	}()
	return ln.Addr().String()
}

// startLoopback 在空闲端口上起中继，并连上一个客户端。
func startLoopback(t *testing.T, upstream string) (l *enrollmentLoopback, listen string, client *net.TCPConn) {
	t.Helper()
	listen = freePort()
	l = must(startEnrollmentLoopback(listen, upstream))
	t.Cleanup(l.Close)
	conn := must(net.Dial("tcp4", listen))
	t.Cleanup(func() { conn.Close() })
	conn.SetDeadline(time.Now().Add(10 * time.Second))
	return l, listen, conn.(*net.TCPConn)
}

func refuses(addr string) bool {
	conn, err := net.DialTimeout("tcp4", addr, time.Second)
	if err == nil {
		conn.Close()
	}
	return err != nil
}

// [req:access-gateway#home-only-enrollment]
func TestEnrollmentLoopbackForwardsAndCloses(t *testing.T) {
	request, response := make([]byte, 300<<10), make([]byte, 300<<10)
	rand.Read(request)
	rand.Read(response)

	t.Run("两个方向的字节原样送达，半关闭也照样传递", func(t *testing.T) {
		got := make(chan []byte, 1)
		_, _, client := startLoopback(t, upstreamAt(t, func(up net.Conn) {
			got <- must(io.ReadAll(up)) // 读到对方写完为止，之后才答复
			up.Write(response)
		}))
		client.Write(request)
		client.CloseWrite()
		if back, err := io.ReadAll(client); err != nil || !bytes.Equal(back, response) {
			t.Errorf("收到 %d 字节，应为 %d: %v", len(back), len(response), err)
		}
		if !bytes.Equal(<-got, request) {
			t.Error("上游收到的内容与发出的不同")
		}
	})

	// 正常完成：上游已经写完，或在收尾开始之后才写完，客户端都要收到完整的答复。
	for name, delay := range map[string]time.Duration{"上游写完并关闭之后立即收尾": 0, "收尾开始之后上游才写完": 40 * time.Millisecond} {
		t.Run(name, func(t *testing.T) {
			closing, written := make(chan struct{}), make(chan struct{})
			l, listen, client := startLoopback(t, upstreamAt(t, func(up net.Conn) {
				io.ReadFull(up, make([]byte, 5))
				up.Write(response[:1000])
				if delay > 0 {
					<-closing
					time.Sleep(delay)
				}
				up.Write(response[1000:])
				up.Close()
				close(written)
			}))
			client.Write([]byte("hello"))
			head := make([]byte, 1000)
			if _, err := io.ReadFull(client, head); err != nil {
				t.Fatal(err)
			}
			body := make(chan []byte, 1)
			go func() {
				rest, _ := io.ReadAll(client)
				client.Close()
				body <- append(head, rest...)
			}()
			if delay == 0 {
				<-written
			}
			done := make(chan time.Duration, 1)
			started := time.Now()
			go func() { close(closing); l.CloseGraceful(500 * time.Millisecond); done <- time.Since(started) }()
			if back := <-body; !bytes.Equal(back, response) {
				t.Errorf("答复被截断：收到 %d 字节，应为 %d", len(back), len(response))
			}
			if took := <-done; took >= time.Second {
				t.Errorf("收尾用了 %v，应在 1 秒之内", took)
			}
			if !refuses(listen) {
				t.Error("收尾之后仍能连接")
			}
		})
	}

	t.Run("收尾时立即拒绝新连接，等满时限就断开剩下的", func(t *testing.T) {
		l, listen, client := startLoopback(t, upstreamAt(t, func(up net.Conn) { io.Copy(up, up) })) // 不会自己结束
		client.Write([]byte("hello"))
		io.ReadFull(client, make([]byte, 5))
		done, started := make(chan struct{}), time.Now()
		go func() { l.CloseGraceful(400 * time.Millisecond); close(done) }()
		for !refuses(listen) {
			if time.Since(started) > 200*time.Millisecond {
				t.Fatal("排空期间仍接受新连接")
			}
		}
		client.SetReadDeadline(time.Now().Add(2 * time.Second))
		if _, err := client.Read(make([]byte, 1)); err == nil || isTimeout(err) {
			t.Errorf("到时限后连接应已断开: %v", err)
		}
		<-done
		if took := time.Since(started); took >= time.Second {
			t.Errorf("用了 %v，应在 1 秒之内", took)
		}
	})

	t.Run("Close 立即断开并停止监听", func(t *testing.T) {
		gone := make(chan struct{})
		l, listen, client := startLoopback(t, upstreamAt(t, func(up net.Conn) { io.Copy(up, up); close(gone) }))
		client.Write([]byte("hello"))
		io.ReadFull(client, make([]byte, 5))
		started := time.Now()
		l.Close()
		l.Close() // 可以重复调用
		if !refuses(listen) {
			t.Error("关闭之后仍能连接")
		}
		client.SetReadDeadline(time.Now().Add(2 * time.Second))
		if _, err := client.Read(make([]byte, 1)); err == nil || isTimeout(err) {
			t.Errorf("已有连接应已断开: %v", err)
		}
		select {
		case <-gone:
		case <-time.After(2 * time.Second):
			t.Error("到上游的连接没有断开")
		}
		if took := time.Since(started); took >= time.Second {
			t.Errorf("用了 %v，应在 1 秒之内", took)
		}
	})
}

func isTimeout(err error) bool {
	e, ok := err.(net.Error)
	return ok && e.Timeout()
}

func TestEnrollmentLoopbackRejectsLoopbackUpstream(t *testing.T) {
	addr := freePort()
	for name, a := range map[string][2]string{
		"转发给自己":   {addr, addr},
		"监听非回环":   {"0.0.0.0:0", addr},
		"监听局域网":   {"192.168.77.1:13082", addr},
		"地址不完整":   {"127.0.0.1", addr},
		"监听主机名":   {"localhost:13082", addr},
		"监听 IPv6": {"[::1]:13082", addr},
	} {
		if l, err := startEnrollmentLoopback(a[0], a[1]); err == nil {
			l.Close()
			t.Errorf("%s应被拒绝", name)
		}
	}
	if !refuses(addr) {
		t.Error("被拒绝之后不应留下监听")
	}
	if listen, upstream := enrollmentLoopbackAddrs("192.168.77.1"); listen != "127.0.0.1:13082" || upstream != "192.168.77.1:13082" {
		t.Errorf("正式地址不对: %s → %s", listen, upstream)
	}
}

// loopbackRig 是登记码带私有局域网地址的网关；中继改在空闲端口监听，上游换成 upstream（空则为真实登记口）。
func loopbackRig(t *testing.T, upstream func(enroll string) string) (r *rig, listen string, hosts *[]string) {
	r = newRigWith(t, func(c *serveConfig) { c.configLine = "dsh1;origin=https://home.example:18791;lan=10.99.0.7:18791" })
	listen, hosts = freePort(), &[]string{}
	real := enrollmentLoopbackAddrs
	enrollmentLoopbackAddrs = func(lanHost string) (string, string) {
		*hosts = append(*hosts, lanHost)
		return listen, upstream(r.enroll)
	}
	t.Cleanup(func() { enrollmentLoopbackAddrs = real })
	return r, listen, hosts
}

func direct(enroll string) string { return enroll }

// [req:access-gateway#home-only-enrollment]
func TestEnrollmentLoopbackOnlyLocalOnboard(t *testing.T) {
	enrollVia := func(r *rig, addr, token string) error {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, _, err := requestEnrollment(ctx, addr, "home.example", token, r.web.pool, func(string) {})
		return err
	}

	t.Run("本机登记经回环完成，答复在路上时也不截断", func(t *testing.T) {
		// 上游到客户端方向晚 100 毫秒：命令收到完成时，答复还没有到中继
		slow := func(enroll string) string {
			return upstreamAt(t, func(client net.Conn) {
				up := must(net.Dial("tcp4", enroll))
				defer up.Close()
				go io.Copy(up, client)
				for b := make([]byte, 32<<10); ; {
					n, err := up.Read(b)
					time.Sleep(100 * time.Millisecond)
					client.Write(b[:n])
					if err != nil {
						return
					}
				}
			})
		}
		r, listen, hosts := loopbackRig(t, slow)
		o := r.onboardWith(strings.NewReader("y\n"), false)
		token := o.token()
		if err := enrollVia(r, listen, token); err != nil {
			t.Errorf("经回环登记没有成功: %v", err)
		}
		if code := o.wait(t); code != exitOK || o.errOut.String() != "" {
			t.Errorf("code=%d %s", code, o.errOut)
		}
		if n := len(r.run.gw.st.list()); n != 1 || len(*hosts) != 1 || (*hosts)[0] != "10.99.0.7" {
			t.Errorf("设备 %d 台，中继目标 %v", n, *hosts)
		}
		if !refuses(listen) {
			t.Error("登记完成之后回环仍能连接")
		}
	})

	t.Run("拒绝或中断之后回环不能连接", func(t *testing.T) {
		r, listen, _ := loopbackRig(t, direct)
		o := r.onboardWith(strings.NewReader("n\n"), false)
		token := o.token()
		if err := enrollVia(r, listen, token); err == nil {
			t.Error("终端拒绝之后不应登记成功")
		}
		if o.wait(t) == exitOK || !refuses(listen) {
			t.Error("拒绝之后应报错退出并关闭回环")
		}

		in, stdin := io.Pipe()
		defer stdin.Close()
		o = r.onboardWith(in, false)
		if refuses(listen) {
			t.Fatal("等待期间回环应能连接")
		}
		must(os.FindProcess(os.Getpid())).Signal(os.Interrupt)
		for end := time.Now().Add(time.Second); !refuses(listen); time.Sleep(5 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal("中断 1 秒之后回环仍能连接")
			}
		}
		if o.wait(t) == exitOK {
			t.Error("中断应报错退出")
		}
	})

	t.Run("远程登记不创建中继", func(t *testing.T) {
		r, listen, hosts := loopbackRig(t, direct)
		newFakeTailnet(t, otherMappings)
		o := r.onboardRemote(true)
		if len(*hosts) != 0 || !refuses(listen) {
			t.Errorf("远程登记期间不应有回环中继: %v", *hosts)
		}
		must(os.FindProcess(os.Getpid())).Signal(os.Interrupt)
		o.wait(t)
	})

	t.Run("端口被占用时只提示，局域网登记照常", func(t *testing.T) {
		r, listen, _ := loopbackRig(t, direct)
		defer must(net.Listen("tcp4", listen)).Close()
		o := r.onboardWith(strings.NewReader("y\n"), false)
		token := o.token()
		if err := enrollVia(r, r.enroll, token); err != nil {
			t.Error(err)
		}
		if code := o.wait(t); code != exitOK || !strings.Contains(o.errOut.String(), "局域网登记不受影响") || strings.Contains(o.errOut.String(), token) {
			t.Errorf("code=%d %s", code, o.errOut)
		}
	})

	t.Run("局域网地址不是私有 IPv4 时不创建，也不提示", func(t *testing.T) {
		var asked atomic.Int32
		real := enrollmentLoopbackAddrs
		enrollmentLoopbackAddrs = func(string) (string, string) { asked.Add(1); return freePort(), freePort() }
		t.Cleanup(func() { enrollmentLoopbackAddrs = real })
		for _, host := range []string{"127.0.0.1", "203.0.113.7", "169.254.1.1", "0.0.0.0", "nas.home", "[fd00::1]"} {
			var errOut bytes.Buffer
			l := cli{err: &errOut}.openLoopback("dsh1;origin=https://home.example:18791;lan=" + host + ":18791;enroll=x")
			if l != nil || asked.Load() != 0 || errOut.Len() != 0 {
				l.Close()
				t.Errorf("%s 不应创建中继: %s", host, errOut.String())
			}
		}
	})
}
