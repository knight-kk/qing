package proxy

import (
	"reflect"
	"testing"
)

func TestNormalizeFolderPath(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
	}{
		{name: "empty", in: "", want: ""},
		{name: "spaces", in: "   ", want: ""},
		{name: "single", in: " API ", want: "API"},
		{name: "nested", in: " /API / v1 // auth/ ", want: "API/v1/auth"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := NormalizeFolderPath(tc.in); got != tc.want {
				t.Fatalf("NormalizeFolderPath(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}

func TestEnsureFolderAncestors(t *testing.T) {
	in := []string{"API/v1/auth", "API", "API/v1/auth", "Mock/pay", "  "}
	want := []string{"API", "API/v1", "API/v1/auth", "Mock", "Mock/pay"}
	got := EnsureFolderAncestors(in)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("EnsureFolderAncestors = %v, want %v", got, want)
	}
}

func TestFolderPathIsSameOrDescendant(t *testing.T) {
	if !FolderPathIsSameOrDescendant("API", "API") {
		t.Fatal("same path should match")
	}
	if !FolderPathIsSameOrDescendant("API/v1/auth", "API/v1") {
		t.Fatal("descendant path should match")
	}
	if FolderPathIsSameOrDescendant("API2/v1", "API") {
		t.Fatal("prefix collision API2 should not match API")
	}
}

func TestRenameFolderPrefix(t *testing.T) {
	if got := RenameFolderPrefix("API/v1/auth", "API/v1", "API/v2"); got != "API/v2/auth" {
		t.Fatalf("got %q, want API/v2/auth", got)
	}
	if got := RenameFolderPrefix("API2/v1", "API", "Core"); got != "API2/v1" {
		t.Fatalf("unrelated folder changed: %q", got)
	}
}

func TestGatewayAppendSubfolders(t *testing.T) {
	s := New("127.0.0.1:0", nil)
	added := s.gatewayAppend([]GatewayEntry{
		{ID: "g1", Name: "block", Folder: "Security/L4/Core", Enabled: true},
	}, []string{"Security/Empty/Sub"}, false)
	if added != 1 {
		t.Fatalf("added = %d, want 1", added)
	}
	cfg := s.GatewayConfig()
	wantFolders := []string{"Security", "Security/L4", "Security/L4/Core", "Security/Empty", "Security/Empty/Sub"}
	if !reflect.DeepEqual(cfg.Folders, wantFolders) {
		t.Fatalf("Folders = %v, want %v", cfg.Folders, wantFolders)
	}
}

func TestNormalizeMutexFolders(t *testing.T) {
	valid := []string{"API", "API/SubA", "API/SubB"}
	in := []string{" API/SubA ", "Missing", "API/SubA", "", "API"}
	want := []string{"API/SubA", "API"}
	if got := NormalizeMutexFolders(in, valid); !reflect.DeepEqual(got, want) {
		t.Fatalf("NormalizeMutexFolders = %v, want %v", got, want)
	}
}

func TestEnforceMutexSlots_DirectAndNestedSubfolder(t *testing.T) {
	type item struct {
		folder  string
		enabled bool
	}
	items := []item{
		{folder: "API/SubA", enabled: true},
		{folder: "API/SubA", enabled: true}, // 同属直属子文件夹 SubA（本身也是互斥组）
		{folder: "API/SubB", enabled: true}, // 同父组 API 的另一个子文件夹，应被关闭
		{folder: "API", enabled: true},      // 同父组 API 的直属规则，应被关闭
		{folder: "Other", enabled: true},    // 无关目录，不受影响
	}
	disabled := EnforceMutexSlots(
		[]string{"API/SubA", "API"},
		len(items),
		func(i int) string { return items[i].folder },
		func(i int) bool { return items[i].enabled },
		func(i int, on bool) { items[i].enabled = on },
	)
	if disabled != 3 {
		t.Fatalf("disabled = %d, want 3", disabled)
	}
	want := []bool{true, false, false, false, true}
	for i, w := range want {
		if items[i].enabled != w {
			t.Fatalf("item[%d] enabled = %v, want %v", i, items[i].enabled, w)
		}
	}
}

func TestEnforceMutexSlots_SubfolderComboStaysEnabled(t *testing.T) {
	type item struct {
		folder  string
		enabled bool
	}
	// API 互斥，SubA 非互斥：SubA 内两条规则构成组合方案，均应保持启用；SubB 应被关闭。
	items := []item{
		{folder: "API/SubA", enabled: true},
		{folder: "API/SubB", enabled: true},
		{folder: "API/SubA", enabled: true},
	}
	disabled := EnforceMutexSlots(
		[]string{"API"},
		len(items),
		func(i int) string { return items[i].folder },
		func(i int) bool { return items[i].enabled },
		func(i int, on bool) { items[i].enabled = on },
	)
	if disabled != 1 {
		t.Fatalf("disabled = %d, want 1", disabled)
	}
	want := []bool{true, false, true}
	for i, w := range want {
		if items[i].enabled != w {
			t.Fatalf("item[%d] enabled = %v, want %v", i, items[i].enabled, w)
		}
	}
}

func TestRewriteAndGatewayMutexEnforcement(t *testing.T) {
	s := New("127.0.0.1:0", nil)
	// 重写：先存两条启用规则，再将目录设为互斥 -> 自动收敛保留第一条
	s.SetRules([]*Rule{
		{ID: "r1", Folder: "MockAPI", Enabled: true, Kind: "response"},
		{ID: "r2", Folder: "MockAPI", Enabled: true, Kind: "response"},
	})
	s.SetRewriteConfig(&RewriteConfig{
		Enabled:      true,
		Folders:      []string{"MockAPI"},
		MutexFolders: []string{"MockAPI", "NonExistent"},
	})
	rwCfg := s.RewriteConfig()
	if !reflect.DeepEqual(rwCfg.MutexFolders, []string{"MockAPI"}) {
		t.Fatalf("RewriteConfig.MutexFolders = %v, want [MockAPI]", rwCfg.MutexFolders)
	}
	rules := s.Rules()
	if !rules[0].Enabled || rules[1].Enabled {
		t.Fatalf("rewrite rules after mutex enforce: r1=%v r2=%v, want true/false", rules[0].Enabled, rules[1].Enabled)
	}

	// 网关：SetGatewayConfig 同步规范化与收敛
	s.SetGatewayConfig(&GatewayConfig{
		Enabled:      true,
		Folders:      []string{"GW", "GW/A", "GW/B"},
		MutexFolders: []string{"GW", "Stale"},
		Entries: []GatewayEntry{
			{ID: "g1", Folder: "GW/A", Enabled: true},
			{ID: "g2", Folder: "GW/A", Enabled: true},
			{ID: "g3", Folder: "GW/B", Enabled: true},
		},
	})
	gwCfg := s.GatewayConfig()
	if !reflect.DeepEqual(gwCfg.MutexFolders, []string{"GW"}) {
		t.Fatalf("GatewayConfig.MutexFolders = %v, want [GW]", gwCfg.MutexFolders)
	}
	if !gwCfg.Entries[0].Enabled || !gwCfg.Entries[1].Enabled || gwCfg.Entries[2].Enabled {
		t.Fatalf("gateway entries after mutex enforce: %v %v %v, want true/true/false",
			gwCfg.Entries[0].Enabled, gwCfg.Entries[1].Enabled, gwCfg.Entries[2].Enabled)
	}
}
