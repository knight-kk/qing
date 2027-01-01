package sysops

import (
	"reflect"
	"testing"
)

func TestParseBypassDomains(t *testing.T) {
	got := ParseBypassDomains(" *.local, localhost;\n127.0.0.1  LOCALHOST , 10.0.0.0/8 ; ")
	want := []string{"*.local", "localhost", "127.0.0.1", "10.0.0.0/8"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("ParseBypassDomains() = %#v, want %#v", got, want)
	}
	if empty := ParseBypassDomains("  , ; \n\t "); len(empty) != 0 {
		t.Fatalf("expected empty slice for blank input, got %#v", empty)
	}
}

func TestBuildDarwinBypassDomains(t *testing.T) {
	withLoopback := BuildDarwinBypassDomains(true, []string{"*.internal", "corp.example.com", "*.LOCAL"})
	wantWith := []string{"*.local", "169.254/16", "*.internal", "corp.example.com"}
	if !reflect.DeepEqual(withLoopback, wantWith) {
		t.Fatalf("loopback=true got %#v, want %#v", withLoopback, wantWith)
	}

	withoutLoopback := BuildDarwinBypassDomains(false, []string{"corp.example.com", "localhost"})
	wantWithout := []string{"*.local", "169.254/16", "localhost", "127.0.0.1", "::1", "corp.example.com"}
	if !reflect.DeepEqual(withoutLoopback, wantWithout) {
		t.Fatalf("loopback=false got %#v, want %#v", withoutLoopback, wantWithout)
	}
}

func TestBuildWindowsProxyOverride(t *testing.T) {
	gotLoopback := BuildWindowsProxyOverride(true, []string{"*.internal", "10.0.0.0/8", "<-loopback>"})
	wantLoopback := "<-loopback>;*.internal;10.0.0.0/8"
	if gotLoopback != wantLoopback {
		t.Fatalf("loopback=true got %q, want %q", gotLoopback, wantLoopback)
	}

	gotLocal := BuildWindowsProxyOverride(false, []string{"corp.example.com", "<local>"})
	wantLocal := "<local>;corp.example.com"
	if gotLocal != wantLocal {
		t.Fatalf("loopback=false got %q, want %q", gotLocal, wantLocal)
	}

	if plain := BuildWindowsProxyOverride(true, nil); plain != "<-loopback>" {
		t.Fatalf("plain loopback got %q, want <-loopback>", plain)
	}
}
