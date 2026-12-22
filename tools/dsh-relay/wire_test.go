package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"net/netip"
	"strings"
	"testing"
)

func TestStreamHeaderRoundTrip(t *testing.T) {
	for _, src := range []string{"203.0.113.7:51234", "[2001:db8::7]:443", "[::ffff:203.0.113.7]:9"} {
		want := netip.MustParseAddrPort(src)
		got, err := readStreamHeader(bytes.NewReader(streamHeader{serviceDisc, want}.encode()))
		if err != nil {
			t.Fatalf("%s: %v", src, err)
		}
		if got.service != serviceDisc || got.source.Addr() != want.Addr().Unmap() || got.source.Port() != want.Port() {
			t.Errorf("%s: 往返后变成 %+v", src, got)
		}
	}
}

func TestStreamHeaderRejectsMalformed(t *testing.T) {
	good := streamHeader{serviceDsh, netip.MustParseAddrPort("203.0.113.7:1")}.encode()
	mutate := func(i int, v byte) []byte { b := bytes.Clone(good); b[i] = v; return b }
	for name, b := range map[string][]byte{
		"版本不对": mutate(0, 2), "地址长度不对": mutate(2, 5), "截断": good[:len(good)-1], "空": nil,
	} {
		if _, err := readStreamHeader(bytes.NewReader(b)); err == nil {
			t.Errorf("%s: 应报错", name)
		}
	}
}

func TestHelloStopsAtNewlineAndRejectsMalformed(t *testing.T) {
	r := strings.NewReader(`{"type":"hello","version":1,"agent_id":"a"}` + "\nREST")
	h, err := readHello(r, "hello")
	if err != nil || h.AgentID != "a" {
		t.Fatalf("h=%+v err=%v", h, err)
	}
	if rest, _ := io.ReadAll(r); string(rest) != "REST" {
		t.Errorf("多读了会话字节，剩余 %q", rest)
	}
	for name, s := range map[string]string{
		"未知字段": `{"type":"hello","version":1,"target":"x"}` + "\n",
		"版本不符": `{"type":"hello","version":2}` + "\n",
		"类型不符": `{"type":"hello_ack","version":1}` + "\n",
		"多个对象": `{"type":"hello","version":1}{}` + "\n",
		"超长":   strings.Repeat(" ", maxHelloBytes+1) + "\n",
		"HTTP": "GET / HTTP/1.1\r\n\r\n",
	} {
		if _, err := readHello(strings.NewReader(s), "hello"); !errors.Is(err, errBadHello) {
			t.Errorf("%s: err=%v", name, err)
		}
	}
}

// parseProxyV2 是测试侧独立写的解析器，不复用生产代码。
func parseProxyV2(t *testing.T, r io.Reader) (src, dst netip.AddrPort) {
	t.Helper()
	head := make([]byte, 16)
	if _, err := io.ReadFull(r, head); err != nil {
		t.Fatalf("读 PROXY 头: %v", err)
	}
	if !bytes.Equal(head[:12], []byte{0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a}) || head[12] != 0x21 {
		t.Fatalf("不是 PROXY v2 头: %x", head)
	}
	body := make([]byte, binary.BigEndian.Uint16(head[14:]))
	if _, err := io.ReadFull(r, body); err != nil {
		t.Fatal(err)
	}
	size := map[byte]int{0x11: 4, 0x21: 16}[head[13]]
	if size == 0 || len(body) != 2*size+4 {
		t.Fatalf("地址族 %x 与长度 %d 不符", head[13], len(body))
	}
	s, _ := netip.AddrFromSlice(body[:size])
	d, _ := netip.AddrFromSlice(body[size : 2*size])
	return netip.AddrPortFrom(s, binary.BigEndian.Uint16(body[2*size:])), netip.AddrPortFrom(d, binary.BigEndian.Uint16(body[2*size+2:]))
}

func TestProxyV2Encoding(t *testing.T) {
	dst := netip.MustParseAddrPort("127.0.0.1:13081")
	for _, s := range []string{"203.0.113.7:51234", "[2001:db8::7]:443"} {
		want := netip.MustParseAddrPort(s)
		src, d := parseProxyV2(t, bytes.NewReader(proxyV2(want, dst)))
		if src != want || d.Port() != 13081 || !d.Addr().IsLoopback() {
			t.Errorf("%s: src=%s dst=%s", s, src, d)
		}
	}
}

func FuzzStreamHeader(f *testing.F) {
	f.Add(streamHeader{serviceDsh, netip.MustParseAddrPort("203.0.113.7:1")}.encode())
	f.Add([]byte{1, 3, 16})
	f.Fuzz(func(t *testing.T, b []byte) {
		h, err := readStreamHeader(bytes.NewReader(b))
		if err != nil {
			return
		}
		if enc := h.encode(); !bytes.Equal(enc, b[:len(enc)]) {
			t.Fatalf("接受了非规范编码 %x -> %x", b, enc)
		}
	})
}

func FuzzHello(f *testing.F) {
	f.Add([]byte(`{"type":"hello","version":1,"agent_id":"a","services":["dsh"]}` + "\n"))
	f.Fuzz(func(t *testing.T, b []byte) {
		h, err := readHello(bytes.NewReader(b), "hello")
		if err == nil && (h.Type != "hello" || h.Version != protoVersion) {
			t.Fatalf("接受了不合法的注册帧 %q", b)
		}
	})
}
