package main

import (
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"time"
)

var (
	nowFunc     = time.Now
	dialTimeout = 3 * time.Second
	dialTCP     = func(addr string) (net.Conn, error) { return net.DialTimeout("tcp4", addr, dialTimeout) }
	runCommand  = func(name string, args ...string) (string, error) {
		b, err := exec.Command(name, args...).Output()
		return string(b), err
	}
)

func main() { os.Exit(runMain(os.Args[1:], os.Stdin, os.Stdout, os.Stderr)) }

func runMain(args []string, in io.Reader, out, errOut io.Writer) int {
	fmt.Fprintln(errOut, "未实现")
	return 1
}
