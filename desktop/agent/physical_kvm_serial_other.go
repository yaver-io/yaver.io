//go:build !linux

package main

import (
	"errors"
	"io"
)

func openPhysicalKVMSerial(string) (io.ReadWriteCloser, error) {
	return nil, errors.New("the stick cable needs a Linux box such as a Raspberry Pi")
}
