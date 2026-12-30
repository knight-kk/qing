//go:build !windows

package main

func setActiveWindowIconPath(icoPath string) {}

func syncAllWindowsIcon(mainHwnd uintptr, exePath, icoPath string) {}

func syncOwnedShortcuts(exePath, icoPath string) {}
