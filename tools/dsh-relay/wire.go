package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/netip"
	"slices"
)

// 线协议版本与上限。握手为一行 JSON；每条数据流以定长前缀加来源地址开头。
const (
	protoVersion   = 1
	maxHelloBytes  = 1024
	controlALPN    = "dsh-relay/1"
	sshALPN        = "dsh-relay-ssh/1"
	serviceDsh     = byte(0x01)
	serviceDisc    = byte(0x02)
	serviceSSH     = byte(0x03)
	streamAddrIPv4 = byte(4)
	streamAddrIPv6 = byte(16)
)

type serviceDef struct {
	id     byte
	name   string
	port   uint16 // 公网数据口
	target string // 家里本机目标，写死（relay-security/relay-targets-hardcoded）
	limits limits
}

// services 是唯一的服务表。target 不提供任何参数、环境变量或配置覆盖。
var services = []serviceDef{
	{serviceDsh, "dsh", 13080, "127.0.0.1:13081", limits{Total: 192, PerIP: 48, Rate: 20, Burst: 60}},
	{serviceDisc, "discovery", 18791, "127.0.0.1:18792", limits{Total: 48, PerIP: 12, Rate: 5, Burst: 20}},
	{serviceSSH, "ssh", 27422, "127.0.0.1:2222", limits{Total: 8, PerIP: 3, Rate: 0.5, Burst: 5}},
}

func serviceByID(id byte) (serviceDef, bool) {
	i := slices.IndexFunc(services, func(s serviceDef) bool { return s.id == id })
	if i < 0 {
		return serviceDef{}, false
	}
	return services[i], true
}

func serviceNames() []string {
	names := make([]string, len(services))
	for i, s := range services {
		names[i] = s.name
	}
	return names
}

func productionTargets() map[byte]string {
	m := make(map[byte]string, len(services))
	for _, s := range services {
		m[s.id] = s.target
	}
	return m
}

type hello struct {
	Type     string   `json:"type"`
	Version  int      `json:"version"`
	AgentID  string   `json:"agent_id,omitempty"`
	Services []string `json:"services,omitempty"`
}

var (
	errBadHello  = errors.New("注册帧不合法")
	errBadHeader = errors.New("流头不合法")
)

func writeHello(w io.Writer, h hello) error {
	b, err := json.Marshal(h)
	if err != nil {
		return err
	}
	_, err = w.Write(append(b, '\n'))
	return err
}

// readHello 逐字节读到换行为止，不多读：换行之后的字节属于多路复用会话。
func readHello(r io.Reader, wantType string) (hello, error) {
	line := make([]byte, 0, 256)
	var one [1]byte
	for {
		if _, err := io.ReadFull(r, one[:]); err != nil {
			return hello{}, err
		}
		if one[0] == '\n' {
			break
		}
		if len(line) == maxHelloBytes {
			return hello{}, errBadHello
		}
		line = append(line, one[0])
	}
	dec := json.NewDecoder(bytes.NewReader(line))
	dec.DisallowUnknownFields()
	var h hello
	if err := dec.Decode(&h); err != nil {
		return hello{}, errBadHello
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return hello{}, errBadHello
	}
	if h.Type != wantType || h.Version != protoVersion {
		return hello{}, errBadHello
	}
	return h, nil
}

// streamHeader 是每条数据流的开头：版本、服务号、来源地址长度、来源地址、来源端口。
type streamHeader struct {
	service byte
	source  netip.AddrPort
}

func (h streamHeader) encode() []byte {
	addr := h.source.Addr().Unmap()
	raw := addr.AsSlice()
	b := append([]byte{protoVersion, h.service, byte(len(raw))}, raw...)
	return binary.BigEndian.AppendUint16(b, h.source.Port())
}

func readStreamHeader(r io.Reader) (streamHeader, error) {
	var fixed [3]byte
	if _, err := io.ReadFull(r, fixed[:]); err != nil {
		return streamHeader{}, err
	}
	if fixed[0] != protoVersion || (fixed[2] != streamAddrIPv4 && fixed[2] != streamAddrIPv6) {
		return streamHeader{}, errBadHeader
	}
	rest := make([]byte, int(fixed[2])+2)
	if _, err := io.ReadFull(r, rest); err != nil {
		return streamHeader{}, err
	}
	addr, ok := netip.AddrFromSlice(rest[:fixed[2]])
	if !ok || addr.Is4In6() {
		return streamHeader{}, errBadHeader
	}
	port := binary.BigEndian.Uint16(rest[fixed[2]:])
	return streamHeader{service: fixed[1], source: netip.AddrPortFrom(addr, port)}, nil
}

var proxyV2Signature = []byte("\r\n\r\n\x00\r\nQUIT\n")

// proxyV2 生成 PROXY protocol v2 头。来源由公网主机填写，只能用于限流和审计。
func proxyV2(src, dst netip.AddrPort) []byte {
	s, d := src.Addr().Unmap(), dst.Addr().Unmap()
	family := byte(0x11) // TCP over IPv4
	if s.Is6() {
		family = 0x21
		if d.Is4() {
			d = netip.IPv6Loopback()
		}
	}
	body := append(s.AsSlice(), d.AsSlice()...)
	body = binary.BigEndian.AppendUint16(body, src.Port())
	body = binary.BigEndian.AppendUint16(body, dst.Port())
	out := append(bytes.Clone(proxyV2Signature), 0x21, family)
	out = binary.BigEndian.AppendUint16(out, uint16(len(body)))
	return append(out, body...)
}
