//go:build !linux

package main

import "io"

// 网关与登记命令只在 Linux 上运行；其他平台只保证能编译。
type terminalEcho struct{}

func newTerminalEcho(io.Reader) *terminalEcho { return &terminalEcho{} }
func (*terminalEcho) off()                    {}
func (*terminalEcho) on()                     {}
func (*terminalEcho) discardTyped() bool      { return true }
func (*terminalEcho) close()                  {}
