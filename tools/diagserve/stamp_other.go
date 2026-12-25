//go:build !linux

package main

import "os"

// 服务只部署在 Linux；其他系统上仅用于编译与测试，退回到只看修改时间与长度。
func changeStamp(os.FileInfo) int64 { return 0 }
