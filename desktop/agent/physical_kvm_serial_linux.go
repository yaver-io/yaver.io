//go:build linux

package main

import (
	"fmt"
	"io"
	"os"

	"golang.org/x/sys/unix"
)

func openPhysicalKVMSerial(path string) (io.ReadWriteCloser, error) {
	file, err := os.OpenFile(path, os.O_RDWR|unix.O_NOCTTY|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	raw, err := file.SyscallConn()
	if err != nil {
		_ = file.Close()
		return nil, err
	}
	var setErr error
	if err := raw.Control(func(fd uintptr) {
		term, getErr := unix.IoctlGetTermios(int(fd), unix.TCGETS)
		if getErr != nil {
			setErr = getErr
			return
		}
		// Raw 8N1, no flow control, no echo.
		term.Iflag, term.Oflag, term.Lflag = 0, 0, 0
		term.Cflag = unix.CS8 | unix.CREAD | unix.CLOCAL | unix.B460800
		term.Ispeed, term.Ospeed = unix.B460800, unix.B460800
		term.Cc[unix.VMIN], term.Cc[unix.VTIME] = 1, 0
		setErr = unix.IoctlSetTermios(int(fd), unix.TCSETS, term)
	}); err != nil {
		setErr = err
	}
	if setErr != nil {
		_ = file.Close()
		return nil, fmt.Errorf("set up serial port %s: %w", path, setErr)
	}
	return file, nil
}
