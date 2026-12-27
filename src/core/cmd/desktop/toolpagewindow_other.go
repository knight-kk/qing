//go:build !windows

package main

import "github.com/webview/webview_go"

func openToolPageWindow(mainWin webview.WebView, mainHwnd uintptr, uiURL, id string, dark bool) bool {
	return false
}

func closeToolPageWindowsNow() {}
